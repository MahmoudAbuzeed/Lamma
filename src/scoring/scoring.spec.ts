import { mergeRules } from '../mode/mode-rules';
import {
  closenessFromDistance,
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
