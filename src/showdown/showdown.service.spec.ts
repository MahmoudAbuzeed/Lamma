import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ShowdownService } from './showdown.service';
import {
  makeFlags,
  makePrisma,
  makeQueue,
  makeRealtime,
  makeRedis,
} from '../../test/kit/mocks';

const KEY_AR_ANY = 'showdown:q:ar:any';

/** In-memory stand-in for the pairing script: same return codes as the Lua. */
function emulatePairScript(redis: ReturnType<typeof makeRedis>) {
  redis.client.eval = jest.fn(
    (_lua: string, _n: number, key: string, me: string, opp: string) => {
      const z = redis.store.zsets.get(key);
      if (!z?.has(me)) return Promise.resolve(0);
      if (!z.has(opp)) return Promise.resolve(-1);
      z.delete(me);
      z.delete(opp);
      return Promise.resolve(1);
    },
  );
}

function setup(flags: Record<string, boolean> = {}) {
  const prisma = makePrisma();
  const redis = makeRedis();
  redis.client.zrem = jest.fn((key: string, ...members: string[]) => {
    const z = redis.store.zsets.get(key);
    return Promise.resolve(members.filter((m) => z?.delete(m)).length);
  });
  emulatePairScript(redis);
  const queue = makeQueue();
  const realtime = makeRealtime();
  realtime.isOnline.mockResolvedValue(true);
  const rooms = { markConnected: jest.fn().mockResolvedValue(undefined) };
  const engine = {
    start: jest.fn((_host: string, roomId: string) =>
      Promise.resolve({ matchId: `match-${roomId}` }),
    ),
  };
  let roomN = 0;
  prisma.room.create.mockImplementation(() =>
    Promise.resolve({ id: `room-${++roomN}`, code: `SDAB${roomN}` }),
  );
  prisma.user.findMany.mockImplementation(({ where }: any) =>
    Promise.resolve(
      (where.id.in as string[]).map((id) => ({
        id,
        name: `name-${id}`,
        username: id,
        avatarUrl: null,
        xp: 10,
        locale: 'en',
      })),
    ),
  );
  prisma.$queryRaw.mockResolvedValue([{ id: 'quiz-random' }]);
  const svc = new ShowdownService(
    prisma as any,
    redis as any,
    makeFlags(flags) as any,
    queue as any,
    realtime as any,
    rooms as any,
    engine as any,
  );
  const queued = (key = KEY_AR_ANY) => [
    ...(redis.store.zsets.get(key)?.keys() ?? []),
  ];
  const botJobs = () =>
    queue.add.mock.calls.filter((c) => c[0] === 'showdown' && c[1] === 'bot');
  const runBot = (userId: string) => {
    const call = botJobs().find((c) => (c[2] as any).userId === userId);
    if (!call) throw new Error(`no bot job for ${userId}`);
    return queue.run('showdown', { name: 'bot', data: call[2] });
  };
  return {
    svc,
    prisma,
    redis,
    queue,
    realtime,
    rooms,
    engine,
    queued,
    botJobs,
    runBot,
  };
}

const codeOf = (code: string) => ({
  response: expect.objectContaining({ code }),
});

describe('ShowdownService.enqueue', () => {
  it('refuses when the showdown flag is off', async () => {
    const k = setup({ showdown: false });
    const p = k.svc.enqueue('u1', {});
    await expect(p).rejects.toBeInstanceOf(ForbiddenException);
    await expect(p).rejects.toMatchObject(codeOf('SHOWDOWN_OFF'));
  });

  it.each([
    ['missing', null],
    [
      'not public',
      { status: 'DRAFT', format: 'MULTIPLE_CHOICE', itemCount: 5 },
    ],
    ['an unsupported format', { status: 'LAB', format: 'GRID', itemCount: 5 }],
    [
      'premium',
      {
        status: 'LAB',
        format: 'MULTIPLE_CHOICE',
        itemCount: 5,
        isPremium: true,
      },
    ],
  ])('refuses a requested quiz that is %s', async (_l, quiz) => {
    const k = setup();
    k.prisma.quiz.findUnique.mockResolvedValue(quiz);
    const p = k.svc.enqueue('u1', { quizId: 'q1' });
    await expect(p).rejects.toBeInstanceOf(NotFoundException);
    await expect(p).rejects.toMatchObject(codeOf('SHOWDOWN_QUIZ_UNAVAILABLE'));
    expect(k.queued()).toEqual([]);
  });

  it('queues the first player and schedules the bot fallback', async () => {
    const k = setup();
    await expect(k.svc.enqueue('u1', { lang: 'ar' })).resolves.toEqual({
      queued: true,
    });
    expect(k.queued()).toEqual(['u1']);
    expect(k.redis.client.set).toHaveBeenCalledWith(
      'showdown:waiting:u1',
      KEY_AR_ANY,
      'EX',
      120,
    );
    const [job] = k.botJobs();
    expect(job[2]).toEqual({ userId: 'u1', key: KEY_AR_ANY });
    expect(job[3]).toMatchObject({ delay: 10_000, attempts: 1 });
    expect((job[3] as { jobId: string }).jobId).toMatch(
      /^showdown-bot-u1-\d+$/,
    );
    expect(k.engine.start).not.toHaveBeenCalled();
  });

  it('pairs the second player with the first and starts a SHOWDOWN', async () => {
    const k = setup();
    await k.svc.enqueue('u1', { lang: 'ar' });
    const res = await k.svc.enqueue('u2', { lang: 'ar' });
    expect(res).toEqual({
      queued: true,
      matched: { roomId: 'room-1', matchId: 'match-room-1' },
    });
    expect(k.queued()).toEqual([]);
    expect(k.redis.client.del).toHaveBeenCalledWith(
      'showdown:waiting:u2',
      'showdown:waiting:u1',
    );
    expect(k.prisma.room.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          hostUserId: 'u1',
          visibility: 'PRIVATE',
          lang: 'ar',
          members: {
            create: [
              { userId: 'u1', role: 'HOST' },
              { userId: 'u2', role: 'PLAYER' },
            ],
          },
        }),
      }),
    );
    expect(k.rooms.markConnected).toHaveBeenCalledWith('room-1', 'u1', true);
    expect(k.rooms.markConnected).toHaveBeenCalledWith('room-1', 'u2', true);
    expect(k.engine.start).toHaveBeenCalledWith('u1', 'room-1', {
      quizId: 'quiz-random',
      modeId: 'showdown',
      kind: 'SHOWDOWN',
      startingMs: 8000,
      botCount: 0,
    });
    const matched = k.realtime.events('showdown:matched');
    expect(matched.map((e) => e.to).sort()).toEqual(['user:u1', 'user:u2']);
    const toU1 = matched.find((e) => e.to === 'user:u1')!.payload as any;
    expect(toU1).toMatchObject({
      roomId: 'room-1',
      code: 'SDAB1',
      quizId: 'quiz-random',
      isBot: false,
      opponent: { id: 'u2', name: 'name-u2' },
    });
    // Only the first player's bot job exists, and it is now a no-op.
    expect(k.botJobs()).toHaveLength(1);
    await k.runBot('u1');
    expect(k.engine.start).toHaveBeenCalledTimes(1);
  });

  it('keeps separate queues per language and per quiz', async () => {
    const k = setup();
    k.prisma.quiz.findUnique.mockResolvedValue({
      status: 'LAB',
      format: 'MULTIPLE_CHOICE',
      itemCount: 5,
    });
    await k.svc.enqueue('u1', { lang: 'ar' });
    await k.svc.enqueue('u2', { lang: 'en' });
    await k.svc.enqueue('u3', { lang: 'ar', quizId: 'q1' });
    expect(k.engine.start).not.toHaveBeenCalled();
    expect(k.queued(KEY_AR_ANY)).toEqual(['u1']);
    expect(k.queued('showdown:q:en:any')).toEqual(['u2']);
    expect(k.queued('showdown:q:ar:q1')).toEqual(['u3']);
    await k.svc.enqueue('u4', { lang: 'ar', quizId: 'q1' });
    expect(k.engine.start).toHaveBeenCalledWith(
      'u3',
      'room-1',
      expect.objectContaining({ quizId: 'q1' }),
    );
    expect(k.prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('re-queueing moves the player instead of duplicating them', async () => {
    const k = setup();
    await k.svc.enqueue('u1', { lang: 'ar' });
    await k.svc.enqueue('u1', { lang: 'en' });
    expect(k.queued(KEY_AR_ANY)).toEqual([]);
    expect(k.queued('showdown:q:en:any')).toEqual(['u1']);
    await k.svc.enqueue('u1', { lang: 'en' });
    expect(k.engine.start).not.toHaveBeenCalled();
  });

  it('the loser of a race for the same opponent stays queued and gets a bot', async () => {
    const k = setup();
    await k.svc.enqueue('a', { lang: 'ar' });
    const [b, c] = await Promise.all([
      k.svc.enqueue('b', { lang: 'ar' }),
      k.svc.enqueue('c', { lang: 'ar' }),
    ]);
    const winners = [b, c].filter((r) => r.matched);
    expect(winners).toHaveLength(1);
    expect(k.engine.start).toHaveBeenCalledTimes(1);
    const loser = b.matched ? 'c' : 'b';
    expect(k.queued()).toEqual([loser]);

    await k.runBot(loser);
    expect(k.engine.start).toHaveBeenCalledTimes(2);
    expect(k.engine.start).toHaveBeenLastCalledWith(
      loser,
      'room-2',
      expect.objectContaining({ kind: 'SHOWDOWN', botCount: 1 }),
    );
    expect(k.queued()).toEqual([]);
  });

  it('the loser of a race is paired with the next player instead', async () => {
    const k = setup();
    await k.svc.enqueue('a', { lang: 'ar' });
    const zrange = k.redis.client.zrange;
    // c read the queue before b took a.
    zrange.mockImplementationOnce(() => Promise.resolve(['a', 'b']));
    await k.svc.enqueue('b', { lang: 'ar' });
    zrange.mockImplementationOnce(() => Promise.resolve(['a', 'c']));
    const c = await k.svc.enqueue('c', { lang: 'ar' });
    expect(c.matched).toBeUndefined();
    expect(k.queued()).toEqual(['c']);
    const d = await k.svc.enqueue('d', { lang: 'ar' });
    expect(d.matched).toBeDefined();
    expect(k.engine.start).toHaveBeenLastCalledWith(
      'c',
      expect.any(String),
      expect.objectContaining({ botCount: 0 }),
    );
  });

  it('does not schedule a bot when another player already paired with us', async () => {
    const k = setup();
    await k.svc.enqueue('a', { lang: 'ar' });
    k.redis.client.zrange.mockImplementationOnce(async () => {
      // Someone pairs with b between its zadd and its own pairing attempt.
      k.redis.store.zsets.get(KEY_AR_ANY)!.delete('b');
      return ['a', 'b'];
    });
    const res = await k.svc.enqueue('b', { lang: 'ar' });
    expect(res).toEqual({ queued: true });
    expect(k.queued()).toEqual(['a']);
    expect(k.botJobs().map((j) => (j[2] as any).userId)).toEqual(['a']);
  });
});

describe('ShowdownService.cancel', () => {
  it('removes a queued player and reports it', async () => {
    const k = setup();
    await k.svc.enqueue('u1', { lang: 'ar' });
    await expect(k.svc.cancel('u1')).resolves.toEqual({ cancelled: true });
    expect(k.queued()).toEqual([]);
    expect(k.redis.store.kv.has('showdown:waiting:u1')).toBe(false);
    await expect(k.svc.cancel('u1')).resolves.toEqual({ cancelled: false });
  });

  it('a cancelled player is never paired and their bot job does nothing', async () => {
    const k = setup();
    await k.svc.enqueue('u1', { lang: 'ar' });
    await k.svc.cancel('u1');
    await k.runBot('u1');
    await k.svc.enqueue('u2', { lang: 'ar' });
    expect(k.engine.start).not.toHaveBeenCalled();
  });
});

describe('ShowdownService bot fallback', () => {
  it('starts a bot match for a player still waiting and online', async () => {
    const k = setup();
    await k.svc.enqueue('u1', { lang: 'ar' });
    await k.runBot('u1');
    expect(k.queued()).toEqual([]);
    expect(k.redis.store.kv.has('showdown:waiting:u1')).toBe(false);
    expect(k.engine.start).toHaveBeenCalledWith('u1', 'room-1', {
      quizId: 'quiz-random',
      modeId: 'showdown',
      kind: 'SHOWDOWN',
      startingMs: 8000,
      botCount: 1,
    });
    const room = k.prisma.room.create.mock.calls[0][0].data;
    expect(room.members.create).toEqual([{ userId: 'u1', role: 'HOST' }]);
    const ev = k.realtime.events('showdown:matched')[0];
    expect(ev.to).toBe('user:u1');
    expect(ev.payload).toMatchObject({
      isBot: true,
      opponent: { id: 'bot', username: 'host_bot', avatarUrl: null, xp: 0 },
    });
  });

  it('keeps the requested quiz for the bot match', async () => {
    const k = setup();
    k.prisma.quiz.findUnique.mockResolvedValue({
      status: 'LAB',
      format: 'MAP',
      itemCount: 5,
    });
    await k.svc.enqueue('u1', { lang: 'en', quizId: 'q-map' });
    await k.runBot('u1');
    expect(k.engine.start).toHaveBeenCalledWith(
      'u1',
      'room-1',
      expect.objectContaining({ quizId: 'q-map', botCount: 1 }),
    );
  });

  it('drops a player who went offline instead of starting a match', async () => {
    const k = setup();
    await k.svc.enqueue('u1', { lang: 'ar' });
    k.realtime.isOnline.mockResolvedValue(false);
    await k.runBot('u1');
    expect(k.engine.start).not.toHaveBeenCalled();
    expect(k.queued()).toEqual([]);
    expect(k.redis.store.kv.has('showdown:waiting:u1')).toBe(false);
  });

  it('fails with SHOWDOWN_NO_QUIZZES when nothing is playable', async () => {
    const k = setup();
    k.prisma.$queryRaw.mockResolvedValue([]);
    await k.svc.enqueue('u1', { lang: 'ar' });
    await expect(k.runBot('u1')).rejects.toMatchObject(
      codeOf('SHOWDOWN_NO_QUIZZES'),
    );
  });
});
