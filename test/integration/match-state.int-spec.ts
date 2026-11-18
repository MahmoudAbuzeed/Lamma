import { randomUUID } from 'crypto';
import { RedisService } from '../../src/redis/redis.service';
import { MatchState } from '../../src/match/match-state';
import type { MatchContext, StoredAnswer } from '../../src/match/match.types';
import { DEFAULT_RULES } from '../../src/mode/mode-rules';
import { PAUSE_ABORT_MS } from '../../src/match/match.types';
import { makeEngine, mcqDoc, phaseOf, player } from '../kit/engine';

const TTL = 6 * 3600;
const config = {
  get: (k: string, fallback?: unknown) => process.env[k] ?? fallback,
};

let redis: RedisService;
let state: MatchState;
const extra: RedisService[] = [];

function ctxOf(id: string, phaseSeq = 0): MatchContext {
  return {
    meta: {
      id,
      roomId: `room-${id}`,
      quizId: 'quiz-1',
      quizVersion: 1,
      modeId: 'mode-1',
      kind: 'ROOM',
      lang: 'en',
      difficulty: 'MEDIUM' as const,
      hostUserId: 'u1',
      itemCount: 3,
      phase: 'QUESTION',
      phaseSeq,
      phaseStartedAt: 1,
      phaseEndsAt: 2,
      itemIdx: 0,
      roundIdx: 0,
      pausedAt: 0,
    },
    rules: DEFAULT_RULES,
    doc: mcqDoc(3),
    itemOrder: ['i1', 'i2', 'i3'],
  };
}

const stored = (answerId: string): StoredAnswer => ({
  answerId,
  payload: { optionId: answerId },
  serverMs: 100,
  isCorrect: true,
  closeness: 1,
  points: 10,
  streakAfter: 1,
});

/** A MatchState on its own connection, so commands really race on the server. */
function stateOnOwnConnection(): MatchState {
  const r = new RedisService(config as any);
  extra.push(r);
  return new MatchState(r);
}

beforeAll(() => {
  redis = new RedisService(config as any);
  state = new MatchState(redis);
});

afterAll(async () => {
  await Promise.all(
    [redis, ...extra].map((r) => r.onModuleDestroy().catch(() => undefined)),
  );
});

describe('matchTransition (Lua compare-and-set on phaseSeq)', () => {
  it('advances on the expected seq and writes the phase fields with a TTL', async () => {
    const id = randomUUID();
    await state.create(ctxOf(id, 4), []);
    await expect(
      state.transition(id, 4, 'LOCKED', 1000, 1250, 2, 1),
    ).resolves.toBe(5);
    const h = await redis.client.hgetall(state.key(id));
    expect(h).toMatchObject({
      phase: 'LOCKED',
      phaseSeq: '5',
      phaseStartedAt: '1000',
      phaseEndsAt: '1250',
      itemIdx: '2',
      roundIdx: '1',
    });
    const ttl = await redis.client.ttl(state.key(id));
    expect(ttl).toBeGreaterThan(TTL - 10);
    expect(ttl).toBeLessThanOrEqual(TTL);
  });

  it('rejects a stale or future seq and leaves the hash untouched', async () => {
    const id = randomUUID();
    await state.create(ctxOf(id, 4), []);
    await state.transition(id, 4, 'LOCKED', 1, 2, 0, 0);
    const before = await redis.client.hgetall(state.key(id));
    await expect(state.transition(id, 4, 'REVEAL', 3, 4, 0, 0)).resolves.toBe(
      0,
    );
    await expect(state.transition(id, 9, 'REVEAL', 3, 4, 0, 0)).resolves.toBe(
      0,
    );
    expect(await redis.client.hgetall(state.key(id))).toEqual(before);
    await expect(state.transition(id, 5, 'REVEAL', 3, 4, 0, 0)).resolves.toBe(
      6,
    );
  });

  it('returns 0 for a match that does not exist and creates nothing', async () => {
    const id = randomUUID();
    await expect(
      state.transition(id, 0, 'STARTING', 1, 2, -1, 0),
    ).resolves.toBe(0);
    expect(await redis.client.exists(state.key(id))).toBe(0);
  });

  it('N concurrent transitions from the same seq yield exactly one winner', async () => {
    const id = randomUUID();
    await state.create(ctxOf(id, 7), []);
    const racers = Array.from({ length: 8 }, () => stateOnOwnConnection());
    const results = await Promise.all(
      racers.flatMap((s, i) =>
        Array.from({ length: 5 }, (_, j) =>
          s.transition(id, 7, 'LOCKED', i * 10 + j, 0, 0, 0),
        ),
      ),
    );
    expect(results.filter((r) => r === 8)).toHaveLength(1);
    expect(results.filter((r) => r === 0)).toHaveLength(results.length - 1);
    expect((await state.meta(id))!.phaseSeq).toBe(8);
  });
});

describe('putAnswer', () => {
  it('first write wins and later writes see the stored answer', async () => {
    const id = randomUUID();
    await expect(state.putAnswer(id, 0, 'u1', stored('a1'))).resolves.toEqual({
      stored: true,
      existing: stored('a1'),
    });
    await expect(state.putAnswer(id, 0, 'u1', stored('a2'))).resolves.toEqual({
      stored: false,
      existing: stored('a1'),
    });
    await expect(
      state.putAnswer(id, 1, 'u1', stored('b1')),
    ).resolves.toMatchObject({
      stored: true,
    });
    expect(await state.answers(id, 0)).toEqual({ u1: stored('a1') });
    expect(await redis.client.ttl(state.key(id, 'answers:0'))).toBeGreaterThan(
      0,
    );
  });

  it('concurrent answers from one player store exactly one', async () => {
    const id = randomUUID();
    const racers = Array.from({ length: 6 }, () => stateOnOwnConnection());
    const results = await Promise.all(
      racers.map((s, i) => s.putAnswer(id, 2, 'u1', stored(`a${i}`))),
    );
    const winners = results.filter((r) => r.stored);
    expect(winners).toHaveLength(1);
    for (const r of results) expect(r.existing).toEqual(winners[0].existing);
    expect((await state.answers(id, 2)).u1).toEqual(winners[0].existing);
  });
});

describe('claimBuzz', () => {
  it('SET NX: one holder, everyone sees the same winner, release reopens it', async () => {
    const id = randomUUID();
    const racers = Array.from({ length: 6 }, () => stateOnOwnConnection());
    const winners = await Promise.all(
      racers.map((s, i) => s.claimBuzz(id, 0, `u${i}`)),
    );
    expect(new Set(winners).size).toBe(1);
    expect(await state.buzzWinner(id, 0)).toBe(winners[0]);
    const ttl = await redis.client.ttl(state.key(id, 'buzz:0'));
    expect(ttl).toBeGreaterThan(TTL - 10);
    await expect(state.claimBuzz(id, 0, 'late')).resolves.toBe(winners[0]);
    await state.releaseBuzz(id, 0);
    await expect(state.claimBuzz(id, 0, 'late')).resolves.toBe('late');
    await expect(state.claimBuzz(id, 1, 'other')).resolves.toBe('other');
  });
});

describe('MatchState party helpers on real Redis', () => {
  it('casAnswer swaps an answer exactly once under concurrent flips', async () => {
    const id = randomUUID();
    await state.create(ctxOf(id), [player('u1')]);
    await state.putAnswer(id, 0, 'u1', stored('a'));
    const raw = (await state.answerRaw(id, 0, 'u1'))!;
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        stateOnOwnConnection().casAnswer(
          id,
          0,
          'u1',
          raw,
          JSON.stringify({ ...stored('a'), points: 100 + i }),
        ),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    const after = (await state.answers(id, 0)).u1;
    expect(after.points).toBeGreaterThanOrEqual(100);
    expect(await state.casAnswer(id, 0, 'u1', raw, 'stale')).toBe(false);
    expect((await state.answers(id, 0)).u1).toEqual(after);
    expect(await state.casAnswer(id, 0, 'ghost', raw, 'x')).toBe(false);
  });

  it('keeps the finale, votes, bets and the paused phase', async () => {
    const id = randomUUID();
    const finale = {
      candidates: { HARD: { quizId: 'q', versionId: 'v', itemIdx: 2 } },
      difficulty: null,
      tally: null,
      item: null,
      doc: null,
    };
    await state.create({ ...ctxOf(id), finale }, [player('u1')]);
    expect((await state.context(id))?.finale).toEqual(finale);
    expect(await state.vote(id, 'u1', 'EASY')).toEqual({
      tally: { EASY: 1, MEDIUM: 0, HARD: 0 },
      voted: 1,
    });
    expect(await state.vote(id, 'u1', 'HARD')).toEqual({
      tally: { EASY: 0, MEDIUM: 0, HARD: 1 },
      voted: 1,
    });
    expect(await state.markWagered(id, 'u1')).toBe(1);
    expect(await state.markWagered(id, 'u1')).toBe(1);
    await state.clearFinaleRound(id);
    expect(await state.votes(id)).toEqual({});
    await state.setPaused(id, 7, 'FINALE_WAGER');
    expect(await state.meta(id)).toMatchObject({
      pausedAt: 7,
      pausedPhase: 'FINALE_WAGER',
    });
    await state.setPaused(id, 8);
    expect((await state.meta(id))?.pausedPhase).toBeUndefined();
    const keys = await redis.client.keys(`match:${id}*`);
    expect(keys).toEqual(expect.arrayContaining([`match:${id}:finale`]));
    await state.destroy(id);
    expect(await redis.client.keys(`match:${id}*`)).toEqual([]);
  });
});

describe('MatchEngine on real Redis', () => {
  function engineOnRealRedis() {
    return makeEngine({ redis: redis as any });
  }

  async function seed(
    k: ReturnType<typeof engineOnRealRedis>,
    phase: 'QUESTION' | 'PAUSED',
    players = [player('u1'), player('u2')],
  ) {
    const id = randomUUID();
    const ctx = ctxOf(id, 5);
    ctx.meta.phase = phase;
    ctx.meta.hostUserId = 'host-elsewhere';
    await k.state.create(ctx, players);
    return id;
  }

  it('a double advance (two workers, same job) enters the next phase once', async () => {
    const k = engineOnRealRedis();
    const id = await seed(k, 'QUESTION');
    await Promise.all([k.engine.advance(id, 5), k.engine.advance(id, 5)]);
    expect(await phaseOf(k, id)).toMatchObject({ phase: 'LOCKED', seq: 6 });
    expect(k.queue.add).toHaveBeenCalledTimes(1);
    expect(k.realtime.events('match:phase')).toHaveLength(1);
  });

  it('a pause that nobody returns from aborts when its timer fires', async () => {
    const k = engineOnRealRedis();
    const id = await seed(k, 'QUESTION', [
      player('u1'),
      player('bot', { isBot: true }),
    ]);
    await k.engine.onDisconnect(id, 'u1');
    expect(await phaseOf(k, id)).toMatchObject({ phase: 'PAUSED', seq: 6 });
    const [, name, data, opts] = k.queue.add.mock.calls[0];
    expect(opts).toMatchObject({ delay: PAUSE_ABORT_MS, jobId: `${id}-6` });
    await k.queue.run('match-phase', { name, data });
    expect(await phaseOf(k, id)).toMatchObject({ phase: 'ABORTED', seq: 7 });
    expect(k.prisma.match.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'ABORTED' }),
      }),
    );
  });

  it('a reconnect during the pause makes the pause timer a no-op', async () => {
    const k = engineOnRealRedis();
    const id = await seed(k, 'QUESTION', [player('u1')]);
    await k.engine.onDisconnect(id, 'u1');
    const [, name, data] = k.queue.add.mock.calls[0];
    await k.engine.onReconnect(id, 'u1');
    expect(await phaseOf(k, id)).toMatchObject({
      phase: 'ROUND_INTRO',
      seq: 7,
    });
    await k.queue.run('match-phase', { name, data });
    expect(await phaseOf(k, id)).toMatchObject({
      phase: 'ROUND_INTRO',
      seq: 7,
    });
    expect(k.prisma.match.update).not.toHaveBeenCalled();
  });
});
