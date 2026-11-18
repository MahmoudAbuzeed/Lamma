import { MatchState } from './match-state';
import type { MatchContext, StoredAnswer } from './match.types';
import { DEFAULT_RULES } from '../mode/mode-rules';
import { makeMatchRedis, mcqDoc, player } from '../../test/kit/engine';

const TTL = 6 * 3600;

function ctxOf(): MatchContext {
  const doc = mcqDoc(2);
  return {
    meta: {
      id: 'm1',
      roomId: 'r1',
      quizId: 'q1',
      quizVersion: 3,
      modeId: 'mode-1',
      kind: 'ROOM',
      lang: 'en',
      difficulty: 'MEDIUM' as const,
      hostUserId: 'u1',
      itemCount: 2,
      phase: 'LOBBY',
      phaseSeq: 0,
      phaseStartedAt: 1000,
      phaseEndsAt: 2000,
      itemIdx: -1,
      roundIdx: 0,
      pausedAt: 0,
    },
    rules: DEFAULT_RULES,
    doc,
    itemOrder: ['i2', 'i1'],
  };
}

const answer = (id: string): StoredAnswer => ({
  answerId: id,
  payload: { optionId: 'x' },
  serverMs: 900,
  isCorrect: true,
  closeness: 1,
  points: 100,
  streakAfter: 1,
});

function setup() {
  const redis = makeMatchRedis();
  const state = new MatchState(redis as any);
  return { redis, c: redis.client, state };
}

describe('MatchState', () => {
  it('registers the matchTransition Lua command with one key', () => {
    const { c } = setup();
    expect(c.defineCommand).toHaveBeenCalledWith(
      'matchTransition',
      expect.objectContaining({ numberOfKeys: 1 }),
    );
    const lua = c.defineCommand.mock.calls[0][1].lua as string;
    expect(lua).toContain("HGET', KEYS[1], 'phaseSeq'");
    expect(lua).toContain(`EXPIRE', KEYS[1], ${TTL}`);
  });

  it.each([
    ['m1', '', 'match:m1'],
    ['m1', 'ctx', 'match:m1:ctx'],
    ['m1', 'answers:3', 'match:m1:answers:3'],
  ])('key(%s, %s) = %s', (id, suffix, key) => {
    expect(setup().state.key(id, suffix)).toBe(key);
  });

  it('create writes meta, context, players and the event seq with TTLs', async () => {
    const { c, state, redis } = setup();
    const ctx = ctxOf();
    await state.create(ctx, [player('u1'), player('u2', { isBot: true })]);
    expect(c.multi).toHaveBeenCalledTimes(1);
    const meta = await c.hgetall('match:m1');
    expect(meta).toMatchObject({
      id: 'm1',
      quizVersion: '3',
      phase: 'LOBBY',
      phaseSeq: '0',
      itemIdx: '-1',
      itemCount: '2',
      pausedAt: '0',
    });
    expect(c.set).toHaveBeenCalledWith(
      'match:m1:ctx',
      expect.any(String),
      'EX',
      TTL,
    );
    expect(c.set).toHaveBeenCalledWith('match:m1:seq', '0', 'EX', TTL);
    expect(c.expire).toHaveBeenCalledWith('match:m1:players', TTL);
    expect(JSON.parse(redis.store.kv.get('match:m1:ctx')!)).toEqual({
      rules: ctx.rules,
      doc: ctx.doc,
      itemOrder: ['i2', 'i1'],
    });
    expect((await state.players('m1')).map((p) => p.userId).sort()).toEqual([
      'u1',
      'u2',
    ]);
  });

  it('meta and context parse numbers back and return null when missing', async () => {
    const { state } = setup();
    expect(await state.meta('m1')).toBeNull();
    expect(await state.context('m1')).toBeNull();
    const ctx = ctxOf();
    await state.create(ctx, []);
    expect(await state.meta('m1')).toEqual(ctx.meta);
    const loaded = await state.context('m1');
    expect(loaded).toEqual({ ...ctx, meta: ctx.meta, finale: null });
  });

  it('context is null when the ctx blob expired', async () => {
    const { state, redis } = setup();
    await state.create(ctxOf(), []);
    redis.store.kv.delete('match:m1:ctx');
    expect(await state.context('m1')).toBeNull();
  });

  it('transition passes every argument as a string to the Lua command', async () => {
    const { c, state } = setup();
    await state.create(ctxOf(), []);
    await expect(
      state.transition('m1', 0, 'STARTING', 1111, 4111, -1, 0),
    ).resolves.toBe(1);
    expect(c.matchTransition).toHaveBeenCalledWith(
      'match:m1',
      '0',
      'STARTING',
      '1111',
      '4111',
      '-1',
      '0',
    );
  });

  it('transition returns 0 for a stale seq', async () => {
    const { state } = setup();
    await state.create(ctxOf(), []);
    await state.transition('m1', 0, 'STARTING', 1, 2, -1, 0);
    await expect(
      state.transition('m1', 0, 'ROUND_INTRO', 1, 2, 0, 0),
    ).resolves.toBe(0);
  });

  it('setHost, setPaused and nextSeq', async () => {
    const { c, state } = setup();
    await state.create(ctxOf(), []);
    await state.setHost('m1', 'u7');
    await state.setPaused('m1', 12345);
    expect(c.hset).toHaveBeenCalledWith('match:m1', 'hostUserId', 'u7');
    expect(c.hset).toHaveBeenCalledWith(
      'match:m1',
      'pausedAt',
      '12345',
      'pausedPhase',
      '',
    );
    expect(await state.nextSeq('m1')).toBe(1);
    expect(await state.nextSeq('m1')).toBe(2);
    expect(c.incr).toHaveBeenCalledWith('match:m1:seq');
  });

  it('player, savePlayer and updatePlayer round-trip JSON', async () => {
    const { c, state } = setup();
    expect(await state.player('m1', 'u1')).toBeNull();
    expect(await state.updatePlayer('m1', 'u1', { score: 1 })).toBeNull();
    await state.savePlayer('m1', player('u1'));
    expect(c.hset).toHaveBeenCalledWith(
      'match:m1:players',
      'u1',
      expect.any(String),
    );
    const next = await state.updatePlayer('m1', 'u1', { score: 50, streak: 2 });
    expect(next).toMatchObject({ userId: 'u1', score: 50, streak: 2 });
    expect(await state.player('m1', 'u1')).toEqual(next);
  });

  it('putAnswer uses HSETNX on the per-item hash and reports the first answer on a dup', async () => {
    const { c, state } = setup();
    await expect(state.putAnswer('m1', 2, 'u1', answer('a1'))).resolves.toEqual(
      {
        stored: true,
        existing: answer('a1'),
      },
    );
    expect(c.hsetnx).toHaveBeenCalledWith(
      'match:m1:answers:2',
      'u1',
      JSON.stringify(answer('a1')),
    );
    expect(c.expire).toHaveBeenCalledWith('match:m1:answers:2', TTL);
    await expect(state.putAnswer('m1', 2, 'u1', answer('a2'))).resolves.toEqual(
      {
        stored: false,
        existing: answer('a1'),
      },
    );
    expect(await state.answers('m1', 2)).toEqual({ u1: answer('a1') });
    expect(await state.answers('m1', 3)).toEqual({});
  });

  it('claimBuzz is SET NX with the TTL and returns the holder', async () => {
    const { c, state } = setup();
    expect(await state.claimBuzz('m1', 0, 'u1')).toBe('u1');
    expect(c.set).toHaveBeenCalledWith(
      'match:m1:buzz:0',
      'u1',
      'EX',
      TTL,
      'NX',
    );
    expect(await state.claimBuzz('m1', 0, 'u2')).toBe('u1');
    expect(await state.buzzWinner('m1', 0)).toBe('u1');
    await state.releaseBuzz('m1', 0);
    expect(c.del).toHaveBeenCalledWith('match:m1:buzz:0');
    expect(await state.buzzWinner('m1', 0)).toBeNull();
    expect(await state.claimBuzz('m1', 0, 'u2')).toBe('u2');
  });

  it('markReady counts distinct users per item', async () => {
    const { c, state } = setup();
    expect(await state.markReady('m1', 1, 'u1')).toBe(1);
    expect(await state.markReady('m1', 1, 'u1')).toBe(1);
    expect(await state.markReady('m1', 1, 'u2')).toBe(2);
    expect(c.sadd).toHaveBeenCalledWith('match:m1:ready:1', 'u1');
    expect(c.expire).toHaveBeenCalledWith('match:m1:ready:1', TTL);
  });

  it('registers the matchAnswerCas Lua command with one key', () => {
    const { c } = setup();
    const call = c.defineCommand.mock.calls.find(
      (x: unknown[]) => x[0] === 'matchAnswerCas',
    );
    expect(call[1]).toMatchObject({ numberOfKeys: 1 });
    expect(call[1].lua).toContain("HGET', KEYS[1], ARGV[1]");
    expect(call[1].lua).toContain("HSET', KEYS[1], ARGV[1], ARGV[3]");
  });

  it('casAnswer swaps the stored answer only when it still reads as expected', async () => {
    const { c, state } = setup();
    await state.putAnswer('m1', 0, 'u1', answer('a'));
    const raw = (await state.answerRaw('m1', 0, 'u1'))!;
    expect(JSON.parse(raw)).toEqual(answer('a'));
    const next = JSON.stringify({
      ...answer('a'),
      isCorrect: false,
      points: -100,
    });
    expect(await state.casAnswer('m1', 0, 'u1', raw, next)).toBe(true);
    expect(c.matchAnswerCas).toHaveBeenCalledWith(
      'match:m1:answers:0',
      'u1',
      raw,
      next,
    );
    expect(await state.casAnswer('m1', 0, 'u1', raw, 'again')).toBe(false);
    expect((await state.answers('m1', 0)).u1.points).toBe(-100);
    expect(await state.answerRaw('m1', 0, 'nobody')).toBeNull();
  });

  it('stores the finale with the context, records votes and bets, and clears the round', async () => {
    const { state } = setup();
    const ctx = ctxOf();
    const finale = {
      candidates: { EASY: { quizId: 'q9', versionId: 'v9', itemIdx: 1 } },
      difficulty: null,
      tally: null,
      item: null,
      doc: null,
    };
    await state.create({ ...ctx, finale }, []);
    expect((await state.context('m1'))?.finale).toEqual(finale);
    await state.setFinale('m1', { ...finale, difficulty: 'EASY' });
    expect((await state.context('m1'))?.finale?.difficulty).toBe('EASY');

    expect(await state.vote('m1', 'u1', 'HARD')).toEqual({
      tally: { EASY: 0, MEDIUM: 0, HARD: 1 },
      voted: 1,
    });
    expect(await state.vote('m1', 'u1', 'EASY')).toEqual({
      tally: { EASY: 1, MEDIUM: 0, HARD: 0 },
      voted: 1,
    });
    await state.vote('m1', 'u2', 'EASY');
    expect(await state.votes('m1')).toEqual({ u1: 'EASY', u2: 'EASY' });
    expect(await state.markWagered('m1', 'u1')).toBe(1);
    expect(await state.markWagered('m1', 'u1')).toBe(1);
    expect(await state.markWagered('m1', 'u2')).toBe(2);
    await state.clearFinaleRound('m1');
    expect(await state.votes('m1')).toEqual({});
    expect(await state.markWagered('m1', 'u3')).toBe(1);
  });

  it('setPaused remembers the phase and meta reads it back', async () => {
    const { state } = setup();
    await state.create(ctxOf(), []);
    expect((await state.meta('m1'))?.pausedPhase).toBeUndefined();
    await state.setPaused('m1', 5, 'FINALE_VOTE');
    expect(await state.meta('m1')).toMatchObject({
      pausedAt: 5,
      pausedPhase: 'FINALE_VOTE',
    });
  });

  it('destroy deletes every key of the match', async () => {
    const { c, state } = setup();
    await state.destroy('m1');
    expect(c.del).not.toHaveBeenCalled();
    await state.create(ctxOf(), [player('u1')]);
    await state.destroy('m1');
    expect(c.keys).toHaveBeenCalledWith('match:m1*');
    expect(c.del.mock.calls[0].sort()).toEqual(
      ['match:m1', 'match:m1:ctx', 'match:m1:players', 'match:m1:seq'].sort(),
    );
  });
});
