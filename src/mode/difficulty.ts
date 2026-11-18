import type { Difficulty } from '@prisma/client';
import { mergeRules, type ModeRules } from './mode-rules';

/** The player-chosen level of a play or match: an overlay on the mode's rules. */
export type DifficultyLevel = 'EASY' | 'MEDIUM' | 'HARD';
/** What a client may ask for; RANDOM is drawn once per play or match. */
export type DifficultyChoice = DifficultyLevel | 'RANDOM';

export const DIFFICULTY_LEVELS: readonly DifficultyLevel[] = [
  'EASY',
  'MEDIUM',
  'HARD',
];
export const DIFFICULTY_CHOICES: readonly DifficultyChoice[] = [
  ...DIFFICULTY_LEVELS,
  'RANDOM',
];

export function isDifficultyLevel(v: unknown): v is DifficultyLevel {
  return DIFFICULTY_LEVELS.includes(v as DifficultyLevel);
}

export function isDifficultyChoice(v: unknown): v is DifficultyChoice {
  return DIFFICULTY_CHOICES.includes(v as DifficultyChoice);
}

/** Content tags map onto the three levels: expert content plays as hard. */
export function levelOfContent(d: Difficulty): DifficultyLevel {
  return d === 'EXPERT' ? 'HARD' : d;
}

/** Content tags a level prefers when the server picks the quiz. */
export function contentDifficultiesFor(level: DifficultyLevel): Difficulty[] {
  return level === 'HARD' ? ['HARD', 'EXPERT'] : [level];
}

/** A missing choice is MEDIUM (today's rules); RANDOM draws uniformly. */
export function resolveDifficultyChoice(
  choice: DifficultyChoice | null | undefined,
  rng: () => number = Math.random,
): DifficultyLevel {
  if (!choice) return 'MEDIUM';
  if (choice !== 'RANDOM') return choice;
  const i = Math.min(
    DIFFICULTY_LEVELS.length - 1,
    Math.max(0, Math.floor(rng() * DIFFICULTY_LEVELS.length)),
  );
  return DIFFICULTY_LEVELS[i];
}

const MAX_SECONDS = 3600;
const MIN_ITEM_SECONDS = 3;
const MIN_QUIZ_SECONDS = 30;
const MAX_BASE_POINTS = 100_000;
const MIN_EXPONENT = 0.25;
const MAX_EXPONENT = 4;
const MAX_LIVES = 10;

/**
 * Timer scaling shared with the quiz document's own `timeLimitSec`:
 * EASY ×1.5 (at most an hour), HARD ×0.7 (never under 3 s per item or 30 s
 * per quiz). Mirrored by the mobile app; see contracts/difficulty.md.
 */
export function scaleSeconds(
  seconds: number,
  level: DifficultyLevel,
  kind: 'quiz' | 'perItem' = 'quiz',
): number {
  if (level === 'EASY') return Math.min(MAX_SECONDS, Math.round(seconds * 1.5));
  if (level === 'HARD')
    return Math.max(
      kind === 'perItem' ? MIN_ITEM_SECONDS : MIN_QUIZ_SECONDS,
      Math.round(seconds * 0.7),
    );
  return seconds;
}

/**
 * The effective rules of a mode played at a level. Pure, not idempotent
 * (HARD twice compounds), so it is applied exactly once: when a solo play is
 * scored, when a match starts, and in the app when a play loads. MEDIUM is an
 * equal copy; every `enabled` flag, the wager/buzzer/team/bingo/party blocks,
 * `difficultyMult` and the streak settings are untouched, so the result
 * always passes the schema and the combination rules.
 */
export function applyDifficulty(
  rules: ModeRules,
  level: DifficultyLevel,
): ModeRules {
  const out = mergeRules(rules);
  if (level === 'MEDIUM') return out;
  const base = rules.scoring.basePoints;
  if (out.timer.kind !== 'none')
    out.timer.seconds = scaleSeconds(out.timer.seconds, level, out.timer.kind);
  if (level === 'EASY') {
    if (out.minefield.enabled)
      out.minefield.lives = Math.min(MAX_LIVES, out.minefield.lives + 2);
    out.scoring.basePoints = Math.max(1, Math.round(base * 0.8));
    out.scoring.wrongPenalty = 0;
    out.scoring.speed.exponent = Math.max(
      MIN_EXPONENT,
      out.scoring.speed.exponent * 0.5,
    );
    return out;
  }
  if (out.minefield.enabled) out.minefield.lives = 1;
  out.hints = 'never';
  out.scoring.basePoints = Math.min(MAX_BASE_POINTS, Math.round(base * 1.3));
  out.scoring.wrongPenalty =
    Math.min(out.scoring.wrongPenalty, -Math.round(base * 0.25)) || 0;
  out.scoring.speed.exponent = Math.min(
    MAX_EXPONENT,
    out.scoring.speed.exponent * 1.5,
  );
  return out;
}
