import { OFFICIAL_MODES, mergeRules } from '../mode/mode-rules';
import {
  clampWager,
  closenessFromDistance,
  closenessFromPin,
  maxItemPoints,
  partyPoints,
  scoreItem,
  scorePlay,
  speedMultiplier,
  streakMultiplier,
} from './scoring';

const rules = mergeRules({});

describe('scoring', () => {
  it('speed multiplier is linear by default and floors at minFraction', () => {
    expect(speedMultiplier(0, 10_000, rules.scoring)).toBeCloseTo(1);
    expect(speedMultiplier(5_000, 10_000, rules.scoring)).toBeCloseTo(0.75);
    expect(speedMultiplier(10_000, 10_000, rules.scoring)).toBeCloseTo(0.5);
    expect(speedMultiplier(99_000, 10_000, rules.scoring)).toBeCloseTo(0.5);
    expect(speedMultiplier(3_000, undefined, rules.scoring)).toBe(1);
  });

  it('streak multiplier starts at 3 and caps', () => {
    expect(streakMultiplier(2, rules.scoring)).toBe(0);
    expect(streakMultiplier(3, rules.scoring)).toBeCloseTo(0.1);
    expect(streakMultiplier(7, rules.scoring)).toBeCloseTo(0.5);
    expect(streakMultiplier(50, rules.scoring)).toBeCloseTo(0.5);
  });

  it('scores a medium item answered instantly', () => {
    const r = scoreItem(
      {
        isCorrect: true,
        latencyMs: 0,
        timeLimitMs: 10_000,
        difficulty: 'MEDIUM',
        streak: 0,
      },
      rules,
    );
    expect(r.points).toBe(1250);
    expect(r.streakAfter).toBe(1);
  });

  it('wrong answers reset the streak and apply the penalty', () => {
    const r = scoreItem(
      { isCorrect: false, latencyMs: 0, difficulty: 'HARD', streak: 5 },
      mergeRules({ scoring: { wrongPenalty: -100 } }),
    );
    expect(r.points).toBe(-100);
    expect(r.streakAfter).toBe(0);
  });

  it('wager modes pay or cost the wager', () => {
    const w = mergeRules({
      timer: { kind: 'perItem', seconds: 20 },
      wager: { enabled: true, min: 0, max: 500 },
    });
    expect(
      scoreItem(
        {
          isCorrect: true,
          latencyMs: 0,
          difficulty: 'EASY',
          streak: 0,
          wager: 900,
        },
        w,
      ).points,
    ).toBe(500);
    expect(
      scoreItem(
        {
          isCorrect: false,
          latencyMs: 0,
          difficulty: 'EASY',
          streak: 0,
          wager: 300,
        },
        w,
      ).points,
    ).toBe(-300);
  });

  it('closeness decays linearly to zero at three times the tolerance', () => {
    expect(closenessFromDistance(0, 5)).toBe(1);
    expect(closenessFromDistance(5, 5)).toBe(1);
    expect(closenessFromDistance(10, 5)).toBeCloseTo(0.5);
    expect(closenessFromDistance(15, 5)).toBe(0);
    expect(closenessFromDistance(1, 0)).toBe(0);
  });

  it('a pin earns more the nearer it is, down to zero at the reach', () => {
    expect(closenessFromPin(0, 3000)).toBe(1);
    expect(closenessFromPin(25, 3000)).toBe(1);
    expect(closenessFromPin(3000, 3000)).toBe(0);
    expect(closenessFromPin(20_000, 3000)).toBe(0);
    expect(closenessFromPin(500, 3000)).toBeCloseTo(0.706, 3);
    for (let km = 25; km < 3000; km += 25)
      expect(closenessFromPin(km + 25, 3000)).toBeLessThan(
        closenessFromPin(km, 3000),
      );
  });

  it('scores a whole play with streak carry and extras excluded from totals', () => {
    const play = scorePlay(
      [
        { itemId: 'a', isCorrect: true, latencyMs: 0, difficulty: 'EASY' },
        { itemId: 'b', isCorrect: true, latencyMs: 0, difficulty: 'EASY' },
        { itemId: 'c', isCorrect: true, latencyMs: 0, difficulty: 'EASY' },
        { itemId: 'd', isCorrect: false, latencyMs: 0, difficulty: 'EASY' },
        {
          itemId: 'e',
          isCorrect: true,
          latencyMs: 0,
          difficulty: 'EASY',
          extra: true,
        },
      ],
      rules,
    );
    expect(play.total).toBe(4);
    expect(play.correct).toBe(3);
    expect(play.bestStreak).toBe(3);
    // The streak bonus uses the streak BEFORE the item: c is answered at streak 2,
    // below startAt (3), so no bonus yet. 1000 + 1000 + 1000 + 0 + 1000 (extra).
    expect(play.score).toBe(4000);
    expect(play.maxScore).toBe(4 * 1500);
  });
});

describe('scoring edge cases', () => {
  const base = {
    isCorrect: true,
    latencyMs: 0,
    difficulty: 'EASY' as const,
    streak: 0,
  };

  it('speed multiplier honours the exponent and clamps bad inputs', () => {
    const fast = mergeRules({
      scoring: { speed: { minFraction: 0.2, exponent: 2 } },
    });
    expect(speedMultiplier(5_000, 10_000, fast.scoring)).toBeCloseTo(0.4);
    expect(speedMultiplier(-500, 10_000, rules.scoring)).toBeCloseTo(1);
    expect(speedMultiplier(1_000, 0, rules.scoring)).toBe(1);
    expect(speedMultiplier(1_000, -5, rules.scoring)).toBe(1);
  });

  it('streak multiplier follows a custom start and step', () => {
    const cfg = mergeRules({
      scoring: { streak: { startAt: 1, perStep: 0.25, cap: 0.6 } },
    }).scoring;
    expect(streakMultiplier(0, cfg)).toBe(0);
    expect(streakMultiplier(1, cfg)).toBeCloseTo(0.25);
    expect(streakMultiplier(2, cfg)).toBeCloseTo(0.5);
    expect(streakMultiplier(3, cfg)).toBeCloseTo(0.6);
  });

  it('closeness is exact-only for a zero or negative tolerance', () => {
    expect(closenessFromDistance(0, 0)).toBe(1);
    expect(closenessFromDistance(0, -1)).toBe(1);
    expect(closenessFromDistance(0.001, -1)).toBe(0);
    expect(closenessFromDistance(100, 5)).toBe(0);
  });

  it('applies difficulty, speed, streak and closeness together', () => {
    const r = scoreItem(
      {
        ...base,
        difficulty: 'EXPERT',
        latencyMs: 5_000,
        timeLimitMs: 10_000,
        streak: 4,
        closeness: 0.5,
      },
      rules,
    );
    // 1000 * 2 * 0.75 * (1 + 0.2) * 0.5
    expect(r.points).toBe(900);
    expect(r.speedMult).toBeCloseTo(0.75);
    expect(r.streakMult).toBeCloseTo(0.2);
    expect(r.streakAfter).toBe(5);
  });

  it('falls back to a 1x multiplier for an unknown difficulty', () => {
    const r = scoreItem(
      { ...base, difficulty: 'LEGENDARY' as unknown as 'EASY' },
      rules,
    );
    expect(r.points).toBe(1000);
  });

  it('wrong answers score the default zero penalty with no multipliers', () => {
    expect(scoreItem({ ...base, isCorrect: false, streak: 9 }, rules)).toEqual({
      points: 0,
      speedMult: 0,
      streakMult: 0,
      streakAfter: 0,
    });
  });

  const item = (id: string, isCorrect: boolean, wager?: number) => ({
    itemId: id,
    isCorrect,
    latencyMs: 0,
    difficulty: 'EASY' as const,
    ...(wager !== undefined && { wager }),
  });

  describe('wager mode', () => {
    const w = mergeRules({
      timer: { kind: 'perItem', seconds: 20 },
      wager: { enabled: true, min: 100, max: 500 },
    });
    it('clamps the wager up to the minimum and treats a missing one as 0', () => {
      expect(scoreItem({ ...base, wager: 10 }, w).points).toBe(100);
      expect(scoreItem({ ...base }, w).points).toBe(100);
      expect(scoreItem({ ...base, isCorrect: false }, w).points).toBe(-100);
    });
    it('ignores speed, streak and closeness and carries the streak', () => {
      const r = scoreItem(
        { ...base, wager: 300, streak: 7, latencyMs: 19_000, closeness: 0.1 },
        w,
      );
      expect(r).toEqual({
        points: 300,
        speedMult: 1,
        streakMult: 0,
        streakAfter: 8,
      });
    });
    it('maxItemPoints is the wager max', () => {
      expect(maxItemPoints('EXPERT', w)).toBe(500);
    });
    it('scorePlay lets a wager total go negative', () => {
      const play = scorePlay(
        [
          {
            itemId: 'a',
            isCorrect: false,
            latencyMs: 0,
            difficulty: 'EASY',
            wager: 400,
          },
          {
            itemId: 'b',
            isCorrect: false,
            latencyMs: 0,
            difficulty: 'EASY',
            wager: 100,
          },
        ],
        w,
      );
      expect(play.perItem.map((p) => p.points)).toEqual([-100, -100]);
      expect(play.score).toBe(-200);
      expect(play.maxScore).toBe(1000);
    });

    it('scorePlay caps each wager at the running score, floored at the minimum', () => {
      const play = scorePlay(
        [
          item('a', true, 900),
          item('b', true, 900),
          item('c', true, 900),
          item('d', false, 900),
          item('e', true, 50),
        ],
        w,
      );
      expect(play.perItem.map((p) => p.points)).toEqual([
        100, 100, 200, -400, 100,
      ]);
      expect(play.score).toBe(100);
    });
  });

  describe('clampWager', () => {
    const cfg = { enabled: true, min: 10, max: 500 };
    it.each([
      [1000, 300, 300],
      [5, 300, 10],
      [123.6, 300, 124],
      [400, 900, 400],
      [9999, 900, 500],
      [100, 0, 10],
      [100, -250, 10],
      [0, 0, 10],
    ])('wager %d with score %d clamps to %d', (points, score, expected) => {
      expect(clampWager(points, cfg, score)).toBe(expected);
    });
  });

  describe('the official wager-party mode', () => {
    const official = OFFICIAL_MODES.find((m) => m.slug === 'wager-party')!;
    const party = mergeRules(official.rules);

    it('can always bet a positive floor, even from zero', () => {
      expect(party.wager.min).toBeGreaterThan(0);
      expect(clampWager(500, party.wager, 0)).toBe(party.wager.min);
    });

    it('scores above zero from a zero start, with or without a stated wager', () => {
      for (const wager of [300, undefined]) {
        const play = scorePlay(
          [item('a', true, wager), item('b', true, wager)],
          party,
          20_000,
        );
        expect(play.score).toBeGreaterThan(0);
      }
    });
  });

  describe('party mode', () => {
    const party = mergeRules({
      timer: { kind: 'perItem', seconds: 30 },
      party: { enabled: true },
    });
    const input = (isCorrect: boolean, wager?: number, finale?: boolean) => ({
      isCorrect,
      latencyMs: 100,
      timeLimitMs: 30_000,
      difficulty: 'HARD' as const,
      streak: 4,
      wager,
      finale,
    });

    it('pays the stake on a main item and charges nothing for a miss, ignoring speed, difficulty and streak', () => {
      expect(scoreItem(input(true, 7), party)).toEqual({
        points: 7,
        speedMult: 1,
        streakMult: 0,
        streakAfter: 0,
      });
      expect(scoreItem(input(false, 7), party)).toEqual({
        points: 0,
        speedMult: 1,
        streakMult: 0,
        streakAfter: 0,
      });
      expect(Object.is(scoreItem(input(false, 7), party).points, 0)).toBe(true);
    });

    it('the finale pays or charges its bet', () => {
      expect(scoreItem(input(true, 9, true), party).points).toBe(9);
      expect(scoreItem(input(false, 9, true), party).points).toBe(-9);
      expect(Object.is(scoreItem(input(false, 0, true), party).points, 0)).toBe(
        true,
      );
    });

    it('partyPoints is the same rule', () => {
      expect(partyPoints(true, 4)).toBe(4);
      expect(partyPoints(false, 4)).toBe(0);
      expect(partyPoints(true, 4, true)).toBe(4);
      expect(partyPoints(false, 4, true)).toBe(-4);
      expect(partyPoints(false, -3, true)).toBe(0);
    });

    it('scores 0 without a stake and never clamps to the wager range', () => {
      expect(scoreItem(input(true), party).points).toBe(0);
      expect(scoreItem(input(false), party).points).toBe(0);
      expect(scoreItem(input(true, 99_999), party).points).toBe(99_999);
      expect(scoreItem(input(true, 2.4), party).points).toBe(2);
      expect(maxItemPoints('HARD', party)).toBe(0);
    });

    it('scorePlay charges nothing for a missed party item', () => {
      const r = scorePlay(
        [
          {
            itemId: 'a',
            isCorrect: false,
            latencyMs: 1,
            difficulty: 'EASY',
            wager: 3,
          },
          {
            itemId: 'b',
            isCorrect: true,
            latencyMs: 1,
            difficulty: 'EASY',
            wager: 1,
          },
        ],
        party,
      );
      expect(r.score).toBe(1);
      expect(r.maxScore).toBe(0);
      expect(r.bestStreak).toBe(0);
    });
  });

  it('maxItemPoints includes the full streak bonus', () => {
    expect(maxItemPoints('EASY', rules)).toBe(1500);
    expect(maxItemPoints('HARD', rules)).toBe(2250);
    expect(maxItemPoints('EXPERT', rules)).toBe(3000);
  });

  it('scorePlay floors a non-wager total at zero', () => {
    const harsh = mergeRules({ scoring: { wrongPenalty: -500 } });
    const play = scorePlay(
      [
        { itemId: 'a', isCorrect: true, latencyMs: 0, difficulty: 'EASY' },
        { itemId: 'b', isCorrect: false, latencyMs: 0, difficulty: 'EASY' },
        { itemId: 'c', isCorrect: false, latencyMs: 0, difficulty: 'EASY' },
      ],
      harsh,
    );
    expect(play.perItem.map((p) => p.points)).toEqual([1000, -500, -500]);
    expect(play.score).toBe(0);
  });

  it('scorePlay applies the per-item time and reports the running streak', () => {
    const play = scorePlay(
      [
        { itemId: 'a', isCorrect: true, latencyMs: 5_000, difficulty: 'EASY' },
        { itemId: 'b', isCorrect: true, latencyMs: 10_000, difficulty: 'EASY' },
        { itemId: 'c', isCorrect: false, latencyMs: 0, difficulty: 'EASY' },
        { itemId: 'd', isCorrect: true, latencyMs: 0, difficulty: 'EASY' },
      ],
      rules,
      10_000,
    );
    expect(play.perItem).toEqual([
      { itemId: 'a', points: 750, isCorrect: true, streak: 1 },
      { itemId: 'b', points: 500, isCorrect: true, streak: 2 },
      { itemId: 'c', points: 0, isCorrect: false, streak: 0 },
      { itemId: 'd', points: 1000, isCorrect: true, streak: 1 },
    ]);
    expect(play.score).toBe(2250);
    expect(play.bestStreak).toBe(2);
  });

  it('scorePlay of nothing is all zeros', () => {
    expect(scorePlay([], rules)).toEqual({
      score: 0,
      maxScore: 0,
      correct: 0,
      total: 0,
      bestStreak: 0,
      perItem: [],
    });
  });
});
