import { makeFlags, makePrisma, makeRealtime } from '../../../test/kit/mocks';
import type { MatchContext } from '../match.types';
import { eveningKey, type Evening } from './evening';
import { EveningEngine } from './evening.engine';

const ROOM = 'r1';
const HOST = 'u1';

/** Two games on, two players in the room, and a `start` that hands out m1, m2, … */
function make(flags: Record<string, boolean> = {}) {
  const kv = new Map<string, string>();
  const redis = {
    defineCommand: jest.fn(),
    get: jest.fn((k: string) => Promise.resolve(kv.get(k) ?? null)),
    set: jest.fn((k: string, v: string) => {
      kv.set(k, v);
      return Promise.resolve('OK');
    }),
    del: jest.fn((k: string) => Promise.resolve(kv.delete(k) ? 1 : 0)),
    eveningCas: jest.fn((k: string, was: string, next: string) => {
      if (kv.get(k) !== was) return Promise.resolve(0);
      kv.set(k, next);
      return Promise.resolve(1);
    }),
  };
  const connected = new Set([HOST, 'u2']);
  const prisma = makePrisma();
  prisma.roomMember.findMany.mockResolvedValue([
    { userId: HOST },
    { userId: 'u2' },
  ]);
  prisma.room.findUnique.mockResolvedValue({
    status: 'OPEN',
    hostUserId: HOST,
  });
  const rooms = {
    assertHost: jest.fn().mockResolvedValue(undefined),
    currentMatchId: jest.fn().mockResolvedValue(null),
    connectedSet: jest.fn(() => Promise.resolve(connected)),
    migrateHost: jest.fn().mockResolvedValue('u2'),
  };
  const realtime = makeRealtime();
  let n = 0;
  const start = jest.fn(() => Promise.resolve({ matchId: `m${++n}` }));
  const schedule = jest.fn().mockResolvedValue(undefined);
  const engine = new EveningEngine({
    prisma: prisma as never,
    redis: redis as never,
    flags: makeFlags({
      room_evening: true,
      game_quick_eye: true,
      game_memory_pairs: true,
      ...flags,
    }) as never,
    realtime: realtime as never,
    rooms: rooms as never,
    rng: () => 0.5,
    start,
    schedule,
  });
  const night = () => JSON.parse(kv.get(eveningKey(ROOM))!) as Evening;
  const over = (matchId: string, scores: Record<string, number>) =>
    engine.finished(
      { meta: { id: matchId, roomId: ROOM } } as MatchContext,
      Object.entries(scores).map(([userId, score]) => ({
        userId,
        name: userId,
        avatarUrl: null,
        score,
      })),
    );
  const abort = (matchId: string, by?: string) =>
    engine.aborted({ meta: { id: matchId, roomId: ROOM } } as MatchContext, by);
  const due = () =>
    engine.due({ roomId: ROOM, eveningId: night().id, idx: night().idx });
  return {
    engine,
    kv,
    connected,
    prisma,
    rooms,
    realtime,
    start,
    schedule,
    night,
    over,
    abort,
    due,
  };
}

describe('the night, run', () => {
  it('starts the short version of its first game and remembers its match', async () => {
    const k = make();
    expect(await k.engine.begin(HOST, ROOM)).toEqual({ matchId: 'm1' });
    expect(k.night()).toMatchObject({
      state: 'playing',
      idx: 0,
      table: [],
      nextAt: null,
    });
    expect(k.night().games.map((g) => g.matchId)).toEqual([
      'm1',
      null,
      null,
      null,
    ]);
    expect(k.start).toHaveBeenCalledWith(HOST, ROOM, {
      modeId: k.night().games[0].key,
      length: 'SHORT',
      // Whatever set the room last played stays out of the night.
      set: null,
    });
    expect(k.realtime.toRoom).toHaveBeenCalledWith(
      ROOM,
      'room:evening',
      expect.objectContaining({ roomId: ROOM, serverNow: expect.any(Number) }),
    );
  });

  it.each([
    ['its switch is off', { room_evening: false }, 'EVENING_OFF'],
    ['one game is on', { game_memory_pairs: false }, 'EVENING_OFF'],
  ])('does not start while %s', async (_why, flags, code) => {
    const k = make(flags);
    await expect(k.engine.begin(HOST, ROOM)).rejects.toMatchObject({
      response: { code },
    });
    expect(k.kv.size).toBe(0);
  });

  it('needs the host, two players here, and no match running', async () => {
    const k = make();
    k.rooms.assertHost.mockRejectedValueOnce(new Error('not host'));
    await expect(k.engine.begin('u2', ROOM)).rejects.toThrow('not host');
    k.rooms.currentMatchId.mockResolvedValueOnce('m9');
    await expect(k.engine.begin(HOST, ROOM)).rejects.toMatchObject({
      response: { code: 'MATCH_RUNNING' },
    });
    k.connected.delete('u2');
    await expect(k.engine.begin(HOST, ROOM)).rejects.toMatchObject({
      response: { code: 'BOARD_PLAYERS' },
    });
    expect(k.start).not.toHaveBeenCalled();
  });

  it('leaves no night behind when its first game does not start', async () => {
    const k = make();
    k.start.mockRejectedValueOnce(new Error('no board'));
    await expect(k.engine.begin(HOST, ROOM)).rejects.toThrow('no board');
    expect(await k.engine.view(ROOM)).toBeNull();
  });

  it('puts a finished game in the table and calls the next one', async () => {
    const k = make();
    await k.engine.begin(HOST, ROOM);
    expect(await k.over('m1', { u1: 900, u2: 40 })).toBe(true);
    expect(k.night()).toMatchObject({
      state: 'between',
      idx: 1,
      table: [
        { userId: 'u1', points: 5, wins: 1, place: 1 },
        { userId: 'u2', points: 3, wins: 0, place: 2 },
      ],
    });
    expect(k.schedule).toHaveBeenCalledWith(
      { roomId: ROOM, eveningId: k.night().id, idx: 1 },
      20_000,
    );
    await k.due();
    expect(k.night()).toMatchObject({ state: 'playing', idx: 1 });
    expect(k.night().games[1].matchId).toBe('m2');
  });

  it('a match that is not its own, or told twice, changes nothing', async () => {
    const k = make();
    expect(await k.over('m1', { u1: 1 })).toBe(false);
    await k.engine.begin(HOST, ROOM);
    expect(await k.over('m7', { u1: 1 })).toBe(false);
    await k.over('m1', { u1: 2, u2: 1 });
    expect(await k.over('m1', { u1: 2, u2: 1 })).toBe(false);
    expect(k.night().table[0].points).toBe(5);
  });

  it("the timer and the host's button start one game, not two", async () => {
    const k = make();
    await k.engine.begin(HOST, ROOM);
    await k.over('m1', { u1: 2, u2: 1 });
    const job = { roomId: ROOM, eveningId: k.night().id, idx: 1 };
    await Promise.allSettled([
      k.engine.due(job),
      k.engine.next(HOST, ROOM),
      k.engine.due(job),
    ]);
    expect(k.start).toHaveBeenCalledTimes(2);
    // The timer of a game that has already started is late for it.
    await k.engine.due(job);
    expect(k.start).toHaveBeenCalledTimes(2);
  });

  it('waits when players have gone, and goes on when the host says so', async () => {
    const k = make();
    await k.engine.begin(HOST, ROOM);
    await k.over('m1', { u1: 2, u2: 1 });
    k.connected.delete('u2');
    await k.due();
    expect(k.night()).toMatchObject({
      state: 'waiting',
      waiting: 'not_enough_players',
      nextAt: null,
    });
    k.connected.add('u2');
    expect(await k.engine.next(HOST, ROOM)).toEqual({ matchId: 'm2' });
    expect(k.night()).toMatchObject({ state: 'playing', waiting: null });
  });

  it('waits when a game does not start, and the host can try it again', async () => {
    const k = make();
    await k.engine.begin(HOST, ROOM);
    await k.over('m1', { u1: 2, u2: 1 });
    k.start.mockRejectedValueOnce(new Error('no photos'));
    await k.due();
    expect(k.night()).toMatchObject({
      state: 'waiting',
      waiting: 'start_failed',
      idx: 1,
    });
    await k.engine.next(HOST, ROOM);
    expect(k.night().state).toBe('playing');
  });

  it('hands the night to whoever is here when its host has gone', async () => {
    const k = make();
    await k.engine.begin(HOST, ROOM);
    await k.over('m1', { u1: 2, u2: 1 });
    k.connected.delete(HOST);
    k.connected.add('u3');
    k.prisma.roomMember.findMany.mockResolvedValue([
      { userId: 'u2' },
      { userId: 'u3' },
    ]);
    await k.due();
    expect(k.rooms.migrateHost).toHaveBeenCalledWith(ROOM, {
      connectedOnly: true,
    });
    expect(k.start).toHaveBeenLastCalledWith('u2', ROOM, expect.anything());
  });

  it('a game its host stopped gives nobody points, and the next comes sooner', async () => {
    const k = make();
    await k.engine.begin(HOST, ROOM);
    await k.abort('m1', HOST);
    expect(k.night()).toMatchObject({ state: 'between', idx: 1, table: [] });
    expect(k.night().games[0].places).toEqual([]);
    expect(k.schedule).toHaveBeenCalledWith(expect.anything(), 8_000);
  });

  it('a room everyone left has no night', async () => {
    const k = make();
    await k.engine.begin(HOST, ROOM);
    await k.abort('m1');
    expect(await k.engine.view(ROOM)).toBeNull();
  });

  it('ends after the fourth game, and starts nothing more', async () => {
    const k = make();
    await k.engine.begin(HOST, ROOM);
    for (let i = 1; i <= 4; i++) {
      await k.over(`m${i}`, { u1: i, u2: 10 });
      if (i < 4) await k.engine.next(HOST, ROOM);
    }
    expect(k.night()).toMatchObject({
      state: 'done',
      idx: 4,
      nextAt: null,
      table: [
        { userId: 'u2', points: 20, wins: 4 },
        { userId: 'u1', points: 12 },
      ],
    });
    expect(k.schedule).toHaveBeenCalledTimes(3);
    await expect(k.engine.next(HOST, ROOM)).rejects.toMatchObject({
      response: { code: 'EVENING_OVER' },
    });
  });

  it('stopped early keeps its table, and the game being played still counts', async () => {
    const k = make();
    await k.engine.begin(HOST, ROOM);
    await k.over('m1', { u1: 2, u2: 1 });
    await k.engine.next(HOST, ROOM);
    await k.engine.stop(HOST, ROOM);
    expect(k.night().state).toBe('done');
    await k.over('m2', { u1: 2, u2: 1 });
    expect(k.night()).toMatchObject({ state: 'done', idx: 4 });
    expect(k.night().table[0].points).toBe(10);
    expect(k.schedule).toHaveBeenCalledTimes(1);
  });

  it('stopped before anyone scored leaves nothing', async () => {
    const k = make();
    await k.engine.begin(HOST, ROOM);
    await k.engine.stop(HOST, ROOM);
    expect(await k.engine.view(ROOM)).toBeNull();
    expect(k.realtime.toRoom).toHaveBeenLastCalledWith(
      ROOM,
      'room:evening',
      expect.objectContaining({ evening: null }),
    );
  });
});
