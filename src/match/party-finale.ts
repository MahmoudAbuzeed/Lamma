import type { Difficulty } from '@prisma/client';
import type { Item } from '../quiz/quiz-document';
import type { FinaleCandidate, FinaleDifficulty, Phase } from './match.types';

/** Expert items play as hard ones: the vote only offers three levels. */
export function bucketOf(d: Difficulty): FinaleDifficulty {
  return d === 'EXPERT' ? 'HARD' : d;
}

/** Smallest confidence value in 1..n not yet spent; 0 when none is left. */
export function lowestUnused(used: number[], n: number): number {
  const taken = new Set(used);
  for (let v = 1; v <= n; v++) if (!taken.has(v)) return v;
  return 0;
}

/** Values still available after `current` is spent (which may be 0 for none). */
export function remainingPicks(
  used: number[],
  current: number,
  n: number,
): number[] {
  const taken = new Set([...used, current]);
  const out: number[] = [];
  for (let v = 1; v <= n; v++) if (!taken.has(v)) out.push(v);
  return out;
}

/** Majority wins; a tie that includes MEDIUM settles there, EASY/HARD settles on HARD. */
export function resolveDifficulty(
  tally: Record<FinaleDifficulty, number>,
): FinaleDifficulty {
  const top = Math.max(tally.EASY, tally.MEDIUM, tally.HARD);
  if (top <= 0) return 'MEDIUM';
  const tied = (['EASY', 'MEDIUM', 'HARD'] as const).filter(
    (d) => tally[d] === top,
  );
  if (tied.length === 1) return tied[0];
  if (tied.includes('MEDIUM')) return 'MEDIUM';
  return 'HARD';
}

const NEAREST: Record<FinaleDifficulty, FinaleDifficulty[]> = {
  EASY: ['EASY', 'MEDIUM', 'HARD'],
  MEDIUM: ['MEDIUM', 'HARD', 'EASY'],
  HARD: ['HARD', 'MEDIUM', 'EASY'],
};

export function nearestDifficulty(
  wanted: FinaleDifficulty,
  available: FinaleDifficulty[],
): FinaleDifficulty | null {
  return NEAREST[wanted].find((d) => available.includes(d)) ?? null;
}

export interface FinaleSource {
  quizId: string;
  versionId: string;
  quizDifficulty: Difficulty;
  categoryId: string | null;
  items: Item[];
  /** Item ids already played in this match. */
  skip?: ReadonlySet<string>;
}

/**
 * One candidate per difficulty from the given published quizzes. The finale
 * question opens without a preload window, so items without media are
 * preferred; the main quiz's own category is preferred over others.
 */
export function buildFinaleCandidates(
  sources: FinaleSource[],
  mainCategoryId: string | null | undefined,
  rng: () => number = Math.random,
): Partial<Record<FinaleDifficulty, FinaleCandidate>> {
  const pools: Record<
    FinaleDifficulty,
    Array<{ rank: number; cand: FinaleCandidate }>
  > = { EASY: [], MEDIUM: [], HARD: [] };
  for (const src of sources) {
    const sameCategory =
      !!mainCategoryId && src.categoryId === mainCategoryId ? 0 : 1;
    src.items.forEach((item, itemIdx) => {
      if (item.extra || src.skip?.has(item.id)) return;
      const hasMedia = !!(item.prompt?.mediaId || item.mediaId);
      pools[bucketOf(item.difficulty ?? src.quizDifficulty)].push({
        rank: sameCategory * 2 + (hasMedia ? 1 : 0),
        cand: { quizId: src.quizId, versionId: src.versionId, itemIdx },
      });
    });
  }
  const out: Partial<Record<FinaleDifficulty, FinaleCandidate>> = {};
  for (const d of ['EASY', 'MEDIUM', 'HARD'] as const) {
    const pool = pools[d];
    if (!pool.length) continue;
    const best = Math.min(...pool.map((p) => p.rank));
    const tier = pool.filter((p) => p.rank === best);
    out[d] = tier[Math.floor(rng() * tier.length)].cand;
  }
  return out;
}

export type ResumeTarget =
  | 'ROUND_INTRO'
  | 'LOCKED'
  | 'REVEAL'
  | 'LEADERBOARD'
  | 'FINALE_VOTE'
  | 'FINALE_QUESTION'
  | 'FINALE_REVEAL';

/**
 * Where a paused match resumes; only party matches ever reach the finale
 * targets. The table flow holds LOCKED, REVEAL and LEADERBOARD for the host,
 * so a pause there resumes in place instead of asking the question again.
 */
export function resumeTarget(
  pausedPhase: Phase | undefined,
  itemIdx: number,
  itemCount: number,
  table = false,
): ResumeTarget {
  if (pausedPhase === 'FINALE_VOTE' || pausedPhase === 'FINALE_WAGER')
    return 'FINALE_VOTE';
  if (table && pausedPhase === 'LOCKED') return 'LOCKED';
  if (itemIdx >= itemCount && itemCount > 0) {
    if (pausedPhase === 'REVEAL') return 'FINALE_REVEAL';
    return 'FINALE_QUESTION';
  }
  if (table && (pausedPhase === 'REVEAL' || pausedPhase === 'LEADERBOARD'))
    return pausedPhase;
  return 'ROUND_INTRO';
}
