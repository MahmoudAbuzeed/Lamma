import type { Difficulty } from '@prisma/client';
import type { ModeRules, ScoringConfig } from '../mode/mode-rules';

export interface ItemScoreInput {
  isCorrect: boolean;
  /** 0..1 for distance inputs (1 = within tolerance). Undefined for discrete inputs. */
  closeness?: number;
  latencyMs: number;
  /** Per-item time budget; undefined when the mode has a whole-quiz timer. */
  timeLimitMs?: number;
  difficulty: Difficulty;
  /** Correct-answer streak BEFORE this item. */
  streak: number;
  /** Wager placed for this item (wager modes). */
  wager?: number;
  /** Party: the finale question, where a wrong answer costs its bet. */
  finale?: boolean;
}

export interface ItemScoreResult {
  points: number;
  speedMult: number;
  streakMult: number;
  streakAfter: number;
}

export function speedMultiplier(
  latencyMs: number,
  timeLimitMs: number | undefined,
  cfg: ScoringConfig,
): number {
  if (!timeLimitMs || timeLimitMs <= 0) return 1;
  const t = Math.min(Math.max(latencyMs, 0), timeLimitMs);
  const frac = 1 - t / timeLimitMs;
  return (
    cfg.speed.minFraction +
    (1 - cfg.speed.minFraction) * Math.pow(frac, cfg.speed.exponent)
  );
}

export function streakMultiplier(streak: number, cfg: ScoringConfig): number {
  if (streak < cfg.streak.startAt) return 0;
  return Math.min(
    (streak - cfg.streak.startAt + 1) * cfg.streak.perStep,
    cfg.streak.cap,
  );
}

/** Full points inside the tolerance, linear decay to zero at 3x the tolerance. */
export function closenessFromDistance(
  distance: number,
  tolerance: number,
): number {
  if (tolerance <= 0) return distance === 0 ? 1 : 0;
  if (distance <= tolerance) return 1;
  const limit = tolerance * 3;
  if (distance >= limit) return 0;
  return 1 - (distance - tolerance) / (limit - tolerance);
}

/** A pin this near is on the spot: a thumb on a globe is no finer. */
export const MAP_ON_THE_SPOT_KM = 25;

/**
 * How near a dropped pin is, 0..1. It falls all the way to `reachKm`, fastest
 * near the place, so of two pins the nearer one always earns more.
 */
export function closenessFromPin(km: number, reachKm: number): number {
  if (km <= MAP_ON_THE_SPOT_KM) return 1;
  if (km >= reachKm) return 0;
  return ((reachKm - km) / (reachKm - MAP_ON_THE_SPOT_KM)) ** 2;
}

/**
 * Jeopardy-style bet: never above the current score, but always at least
 * `min`, so a player at (or below) zero can still climb back.
 */
export function clampWager(
  points: number,
  cfg: ModeRules['wager'],
  score: number,
): number {
  const hi = Math.min(cfg.max, Math.max(score, cfg.min));
  return Math.min(Math.max(Math.round(points), cfg.min), hi);
}

/**
 * Party: a correct answer earns its stake. A wrong one costs nothing on a
 * main item (the value is spent all the same) and its bet on the finale.
 */
export function partyPoints(
  isCorrect: boolean,
  stake: number,
  finale = false,
): number {
  const s = Math.max(0, Math.round(stake));
  if (isCorrect) return s;
  return finale ? -s || 0 : 0;
}

export function scoreItem(
  input: ItemScoreInput,
  rules: ModeRules,
): ItemScoreResult {
  const cfg = rules.scoring;
  if (rules.party.enabled) {
    // The engine validates the stake (a confidence pick or the finale bet);
    // streaks never count, so the standings tie-break stays stable after a
    // host override.
    return {
      points: partyPoints(input.isCorrect, input.wager ?? 0, input.finale),
      speedMult: 1,
      streakMult: 0,
      streakAfter: 0,
    };
  }
  if (rules.wager.enabled) {
    const wager = Math.min(
      Math.max(input.wager ?? 0, rules.wager.min),
      rules.wager.max,
    );
    return input.isCorrect
      ? {
          points: wager,
          speedMult: 1,
          streakMult: 0,
          streakAfter: input.streak + 1,
        }
      : { points: -wager, speedMult: 1, streakMult: 0, streakAfter: 0 };
  }
  if (!input.isCorrect) {
    return {
      points: cfg.wrongPenalty,
      speedMult: 0,
      streakMult: 0,
      streakAfter: 0,
    };
  }
  const speedMult = speedMultiplier(input.latencyMs, input.timeLimitMs, cfg);
  const streakMult = streakMultiplier(input.streak, cfg);
  const closeness = input.closeness ?? 1;
  const base = cfg.basePoints * (cfg.difficultyMult[input.difficulty] ?? 1);
  const points = Math.round(base * speedMult * (1 + streakMult) * closeness);
  return { points, speedMult, streakMult, streakAfter: input.streak + 1 };
}

/** Maximum points reachable on an item (instant, full streak bonus, exact). */
export function maxItemPoints(
  difficulty: Difficulty,
  rules: ModeRules,
): number {
  const cfg = rules.scoring;
  if (rules.party.enabled) return 0;
  if (rules.wager.enabled) return rules.wager.max;
  return Math.round(
    cfg.basePoints *
      (cfg.difficultyMult[difficulty] ?? 1) *
      (1 + cfg.streak.cap),
  );
}

export interface PlayScoreItem {
  itemId: string;
  isCorrect: boolean;
  closeness?: number;
  latencyMs: number;
  difficulty: Difficulty;
  wager?: number;
  extra?: boolean;
}

export interface PlayScore {
  score: number;
  maxScore: number;
  correct: number;
  total: number;
  bestStreak: number;
  perItem: Array<{
    itemId: string;
    points: number;
    isCorrect: boolean;
    streak: number;
  }>;
}

/** Scores a whole play in item order, carrying the streak across items. */
export function scorePlay(
  items: PlayScoreItem[],
  rules: ModeRules,
  perItemTimeMs?: number,
): PlayScore {
  let streak = 0;
  let bestStreak = 0;
  let score = 0;
  let maxScore = 0;
  let correct = 0;
  let total = 0;
  const perItem: PlayScore['perItem'] = [];
  for (const it of items) {
    const r = scoreItem(
      {
        isCorrect: it.isCorrect,
        closeness: it.closeness,
        latencyMs: it.latencyMs,
        timeLimitMs: perItemTimeMs,
        difficulty: it.difficulty,
        streak,
        wager: rules.wager.enabled
          ? clampWager(it.wager ?? 0, rules.wager, score)
          : it.wager,
      },
      rules,
    );
    streak = r.streakAfter;
    bestStreak = Math.max(bestStreak, streak);
    score += r.points;
    if (!it.extra) {
      total += 1;
      maxScore += maxItemPoints(it.difficulty, rules);
      if (it.isCorrect) correct += 1;
    }
    perItem.push({
      itemId: it.itemId,
      points: r.points,
      isCorrect: it.isCorrect,
      streak,
    });
  }
  return {
    score: Math.max(
      score,
      rules.wager.enabled || rules.party.enabled ? -Infinity : 0,
    ),
    maxScore,
    correct,
    total,
    bestStreak,
    perItem,
  };
}
