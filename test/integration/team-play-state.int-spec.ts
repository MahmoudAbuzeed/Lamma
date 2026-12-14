import { randomUUID } from 'crypto';
import { RedisService } from '../../src/redis/redis.service';
import { MatchState } from '../../src/match/match-state';
import { TeamPlayState } from '../../src/match/team-play/team-play-state';
import type { TeamAnswer } from '../../src/match/team-play/team-play.types';

const config = {
  get: (k: string, fallback?: unknown) => process.env[k] ?? fallback,
};

let redis: RedisService;
let state: TeamPlayState;
const extra: RedisService[] = [];

/** A TeamPlayState on its own connection, so commands really race on the server. */
function stateOnOwnConnection(): TeamPlayState {
  const r = new RedisService(config as any);
  extra.push(r);
  // MatchState defines the compare-and-set script `seat` calls.
  new MatchState(r);
  return new TeamPlayState(r.client);
}

const answer = (by: string, patch: Partial<TeamAnswer> = {}): TeamAnswer => ({
  answerId: `lock-${by}`,
  payload: { optionId: by },
  serverMs: 1200,
  isCorrect: true,
  closeness: 1,
  points: 100,
  streakAfter: 1,
  by,
  auto: false,
  ...patch,
});

const sides = (captains: Array<string | null> = ['u1', 'u3']) =>
  ([0, 1] as const).map((team) => ({
    team,
    name: team === 0 ? 'النسور' : null,
    captainId: captains[team],
  }));

beforeAll(() => {
  redis = new RedisService(config as any);
  new MatchState(redis);
  state = new TeamPlayState(redis.client);
});

afterAll(async () => {
  await Promise.all(
    [redis, ...extra].map((r) => r.onModuleDestroy().catch(() => undefined)),
  );
});

describe('TeamPlayState on real Redis', () => {
  it('keeps the two sides, their names, captains and totals, with a TTL', async () => {
    const id = randomUUID();
    await state.init(id, { order: ['u1', 'u2', 'u3'], teams: sides() });
    expect(await state.order(id)).toEqual(['u1', 'u2', 'u3']);
    expect(await state.teams(id)).toEqual([
      {
        team: 0,
        name: 'النسور',
        captainId: 'u1',
        score: 0,
        streak: 0,
        bestStreak: 0,
        correct: 0,
        answered: 0,
        ms: 0,
      },
      {
        team: 1,
        name: null,
        captainId: 'u3',
        score: 0,
        streak: 0,
        bestStreak: 0,
        correct: 0,
        answered: 0,
        ms: 0,
      },
    ]);
    expect(await redis.client.ttl(`match:${id}:teams`)).toBeGreaterThan(0);
    expect(await state.captainOf(id, 1)).toBe('u3');
    await state.setCaptain(id, 1, 'u4');
    expect(await state.captainOf(id, 1)).toBe('u4');
    // A side that was started without a captain has none, not an empty one.
    const bare = randomUUID();
    await state.init(bare, { order: [], teams: sides([null, null]) });
    expect(await state.captainOf(bare, 0)).toBe(null);
    expect(await state.order(randomUUID())).toEqual([]);
  });

  it('one answer per side and question: the first stored wins a race', async () => {
    const id = randomUUID();
    const racers = Array.from({ length: 6 }, stateOnOwnConnection);
    const results = await Promise.all(
      racers.map((s, i) => s.putAnswer(id, 2, 0, answer(`u${i}`))),
    );
    const winners = results.filter((r) => r.stored);
    expect(winners).toHaveLength(1);
    for (const r of results) expect(r.existing).toEqual(winners[0].existing);
    // The other side and the next question are their own.
    await expect(
      state.putAnswer(id, 2, 1, answer('u9')),
    ).resolves.toMatchObject({ stored: true });
    await expect(
      state.putAnswer(id, 3, 0, answer('u9')),
    ).resolves.toMatchObject({ stored: true });
    expect(await state.answers(id, 2)).toEqual({
      0: winners[0].existing,
      1: answer('u9'),
    });
    expect(await redis.client.ttl(`match:${id}:tanswers:2`)).toBeGreaterThan(0);
    expect(await state.answers(id, 7)).toEqual({});
  });

  it('adds each answer to the side’s totals and keeps its best streak', async () => {
    const id = randomUUID();
    await state.init(id, { order: ['u1', 'u3'], teams: sides() });
    const right = (streakAfter: number, ms: number) => ({
      points: 100.4,
      streakAfter,
      isCorrect: true,
      ms,
    });
    await state.applyAnswer(id, 0, right(1, 1000));
    await state.applyAnswer(id, 0, right(2, 2000.6));
    await state.applyAnswer(id, 0, {
      points: 0,
      streakAfter: 0,
      isCorrect: false,
      ms: 9000,
    });
    await state.applyAnswer(id, 0, right(1, 500));
    await state.applyAnswer(id, 1, right(1, 700));
    await state.resetStreak(id, 1);
    // A change of captain in between leaves the totals alone.
    await state.setCaptain(id, 0, 'u2');
    const [red, blue] = await state.teams(id);
    expect(red).toMatchObject({
      captainId: 'u2',
      score: 300,
      streak: 1,
      bestStreak: 2,
      correct: 3,
      answered: 4,
      // Only the time of the right answers is counted.
      ms: 3501,
    });
    expect(blue).toMatchObject({
      score: 100,
      streak: 0,
      bestStreak: 1,
      correct: 1,
      answered: 1,
    });
  });

  it('a proposal is replaced by a later one and can be taken back', async () => {
    const id = randomUUID();
    await state.suggest(id, 0, 'u1', { payload: { text: 'القاهرة' }, ms: 800 });
    await state.suggest(id, 0, 'u2', { payload: { optionId: 'a' }, ms: 900 });
    await state.suggest(id, 0, 'u2', { payload: { optionId: 'b' }, ms: 1500 });
    expect(await state.suggestions(id, 0)).toEqual({
      u1: { payload: { text: 'القاهرة' }, ms: 800 },
      u2: { payload: { optionId: 'b' }, ms: 1500 },
    });
    expect(await redis.client.ttl(`match:${id}:sug:0`)).toBeGreaterThan(0);
    await state.dropSuggestion(id, 0, 'u1');
    await state.dropSuggestion(id, 0, 'nobody');
    expect(Object.keys(await state.suggestions(id, 0))).toEqual(['u2']);
    expect(await state.suggestions(id, 1)).toEqual({});
  });

  it('players who come in at the same moment each get a seat, once', async () => {
    const id = randomUUID();
    await state.init(id, { order: ['u1', 'u2'], teams: sides() });
    const racers = Array.from({ length: 3 }, stateOnOwnConnection);
    await Promise.all(racers.map((s, i) => s.seat(id, `late${i}`)));
    await state.seat(id, 'late0');
    const order = await state.order(id);
    expect(order.slice(0, 2)).toEqual(['u1', 'u2']);
    expect([...order.slice(2)].sort()).toEqual(['late0', 'late1', 'late2']);
    // A match whose sides were lost still seats a player.
    const lost = randomUUID();
    await state.seat(lost, 'u1');
    expect(await state.order(lost)).toEqual(['u1']);
  });
});
