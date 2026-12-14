import { randomUUID } from 'crypto';
import { RedisService } from '../../src/redis/redis.service';
import { MatchState } from '../../src/match/match-state';
import { AflamState } from '../../src/match/aflam/aflam-state';
import type { AflamTurn } from '../../src/match/aflam/aflam.types';
import { makeEngine, phaseOf } from '../kit/engine';

const config = {
  get: (k: string, fallback?: unknown) => process.env[k] ?? fallback,
};

let redis: RedisService;
const extra: RedisService[] = [];

/** An AflamState on its own connection, so commands really race on the server. */
function stateOnOwnConnection(): AflamState {
  const r = new RedisService(config as any);
  extra.push(r);
  // MatchState defines the compare-and-set script AflamState calls.
  new MatchState(r);
  return new AflamState(r.client);
}

const turn = (patch: Partial<AflamTurn> = {}): AflamTurn => ({
  turnIdx: 0,
  epoch: 1,
  team: 0,
  actorUserId: 'u1',
  suggested: ['af001', 'af002'],
  offered: ['af001', 'af002'],
  reshuffles: 0,
  pick: null,
  outcome: null,
  guessedBy: null,
  ms: 0,
  ...patch,
});

beforeAll(() => {
  redis = new RedisService(config as any);
  new MatchState(redis);
});

afterAll(async () => {
  await Promise.all(
    [redis, ...extra].map((r) => r.onModuleDestroy().catch(() => undefined)),
  );
});

describe('AflamState on real Redis', () => {
  it('callers racing to open a turn all get the one record that was stored', async () => {
    const id = randomUUID();
    const states = Array.from({ length: 6 }, stateOnOwnConnection);
    const opened = await Promise.all(
      states.map((s, i) =>
        s.openTurn(id, turn({ actorUserId: `u${i}`, suggested: [`af${i}`] })),
      ),
    );
    const stored = await states[0].turn(id, 0);
    for (const o of opened) expect(o).toEqual(stored);
  });

  it('a turn played again after a pause replaces its record; a caller behind does not', async () => {
    const id = randomUUID();
    const state = stateOnOwnConnection();
    await state.openTurn(id, turn({ reshuffles: 3 }));
    const again = await state.openTurn(
      id,
      turn({ epoch: 7, actorUserId: 'u2' }),
    );
    expect(again).toMatchObject({ epoch: 7, actorUserId: 'u2', reshuffles: 0 });
    expect(await state.openTurn(id, turn({ epoch: 3 }))).toEqual(again);
    expect(await state.turn(id, 0)).toEqual(again);
  });

  it('of several picks sent at once exactly one is kept', async () => {
    const id = randomUUID();
    const states = Array.from({ length: 8 }, stateOnOwnConnection);
    await states[0].openTurn(id, turn());
    const raw = (await states[0].turnRaw(id, 0))!;
    const wins = await Promise.all(
      states.map((s, i) =>
        s.casTurn(id, raw, turn({ pick: { title: `t${i}` } as never })),
      ),
    );
    expect(wins.filter(Boolean)).toHaveLength(1);
    const kept = (await states[0].turn(id, 0))!.pick!.title;
    expect(kept).toBe(`t${wins.indexOf(true)}`);
  });

  it('seats every newcomer who arrives at once', async () => {
    const id = randomUUID();
    const states = Array.from({ length: 3 }, stateOnOwnConnection);
    await states[0].init(id, { first: 1, order: ['a'] });
    await Promise.all(states.map((s, i) => s.seat(id, `n${i}`)));
    const { first, order } = await states[0].info(id);
    expect(first).toBe(1);
    expect(order[0]).toBe('a');
    expect(order.slice(1).sort()).toEqual(['n0', 'n1', 'n2']);
  });

  it('keeps a room’s played titles for a day and the match keys for six hours', async () => {
    const id = randomUUID();
    const state = stateOnOwnConnection();
    await state.markUsed(id, 'af001');
    const usedTtl = await redis.client.ttl(`room:${id}:aflam:used`);
    expect(usedTtl).toBeGreaterThan(24 * 3600 - 10);
    await state.init(id, { first: 0, order: [] });
    await redis.client.expire(`match:${id}:aflam`, 60);
    await state.touch(id);
    expect(await redis.client.ttl(`match:${id}:aflam`)).toBeGreaterThan(
      6 * 3600 - 10,
    );
  });
});

describe('AflamEngine on real Redis', () => {
  const FOUR = ['u1', 'u2', 'u3', 'u4'];

  async function startedMatch() {
    const k = makeEngine({ redis: redis as any, flags: { aflam: true } });
    const id = randomUUID();
    const roomId = `room-${id}`;
    k.modes.mode.rules = {
      team: { enabled: true, size: 4 },
      aflam: { enabled: true },
    };
    k.modes.mode.slug = 'aflam';
    k.rooms.assertHost.mockResolvedValue({
      id: roomId,
      settings: { videoEnabled: true },
    });
    k.rooms.connectedSet.mockResolvedValue(new Set(FOUR));
    k.rooms.teamsOf.mockResolvedValue({ u1: 0, u2: 0, u3: 1, u4: 1 });
    k.prisma.roomMember.findMany.mockResolvedValue(
      FOUR.map((userId) => ({
        userId,
        user: { id: userId, name: userId, avatarUrl: null },
      })),
    );
    k.prisma.match.create.mockResolvedValue({ id });
    k.engine.rng = () => 0;
    await k.engine.start('u1', roomId, { modeId: 'aflam' });
    const tick = async () => k.engine.advance(id, (await phaseOf(k, id)).seq!);
    const phases = (phase: string) =>
      k.realtime
        .events('match:phase')
        .filter((e) => (e.payload as any).phase === phase);
    return { k, id, roomId, tick, phases };
  }

  const offered = (k: ReturnType<typeof makeEngine>) =>
    (
      k.realtime
        .events('match:aflam_suggestions')
        .find((e) => e.to === 'user:u3')!.payload as any
    ).titles as Array<{ id: string; title: string }>;

  it('two picks at once put one title on stage', async () => {
    const { k, id, tick, phases } = await startedMatch();
    await tick();
    const [a, b] = offered(k);
    const results = await Promise.all([
      k.engine.aflam.pick(id, 'u3', { turnIdx: 0, titleId: a.id }),
      k.engine.aflam.pick(id, 'u4', { turnIdx: 0, titleId: b.id }),
    ]);
    expect(results.filter((r) => r.status === 'picked')).toHaveLength(1);
    expect(phases('AFLAM_ACT')).toHaveLength(1);
    const titles = new Set(
      k.realtime
        .events('match:aflam_secret')
        .map((e) => (e.payload as any).title),
    );
    expect(titles.size).toBe(1);
    expect(await phaseOf(k, id)).toMatchObject({ phase: 'AFLAM_ACT' });
  });

  it('a typed guess, the actor’s tap and the timer at once end the turn once, for one point at most', async () => {
    const { k, id, tick, phases } = await startedMatch();
    await tick();
    await k.engine.aflam.pick(id, 'u3', {
      turnIdx: 0,
      titleId: offered(k)[0].id,
    });
    const title = offered(k)[0].title;
    const { seq } = await phaseOf(k, id);
    await Promise.all([
      k.engine.aflam.guess(id, 'u2', { turnIdx: 0, text: title }),
      k.engine.aflam.correct(id, 'u1', { turnIdx: 0, userId: 'u2' }),
      k.engine.advance(id, seq!),
      k.engine.aflam.guess(id, 'u2', { turnIdx: 0, text: title }),
      k.engine.aflam.pass(id, 'u1', { turnIdx: 0 }),
    ]);
    const results = phases('AFLAM_RESULT');
    expect(results).toHaveLength(1);
    const scored = (results[0].payload as any).aflam.outcome === 'guessed';
    const actor = await k.state.player(id, 'u1');
    expect(actor).toMatchObject({ score: scored ? 1 : 0, answered: 1 });
    expect(k.prisma.aflamTurn.upsert).toHaveBeenCalledTimes(1);
    expect(k.rooms.unsilence).toHaveBeenCalledTimes(1);
    expect((await phaseOf(k, id)).seq).toBe(seq! + 1);
  });

  it('two timers for the same result open the next turn once', async () => {
    const { k, id, tick, phases } = await startedMatch();
    await tick();
    await tick();
    await tick();
    const { seq } = await phaseOf(k, id);
    await Promise.all([k.engine.advance(id, seq!), k.engine.advance(id, seq!)]);
    expect(phases('AFLAM_PICK')).toHaveLength(2);
    expect(await phaseOf(k, id)).toMatchObject({
      phase: 'AFLAM_PICK',
      itemIdx: 1,
    });
    const offers = k.realtime
      .events('match:aflam_suggestions')
      .filter((e) => (e.payload as any).turnIdx === 1);
    // One offer, to each of the two players of the side that names the title.
    expect(offers.map((e) => e.to).sort()).toEqual(['user:u1', 'user:u2']);
  });
});
