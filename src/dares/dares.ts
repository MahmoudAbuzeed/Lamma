import { randomInt } from 'crypto';

/**
 * «ابعت تحدّي»: the round a player just finished, kept for a day behind a short
 * link. Whoever opens the link gets the same round, and both scores show.
 */
export const DARES_FLAG = 'score_dares';
export const DARE_MS = 24 * 3_600_000;
/** A game opened just before the end may still be sent after it. */
export const DARE_GRACE_MS = 3_600_000;
/** A dare is listed for this long after it was made, then deleted. */
export const DARE_KEPT_MS = 7 * 24 * 3_600_000;
export const DARES_A_DAY = 40;
/** The darer hears of this many answers; a link in a big group says no more after them. */
export const DARE_PUSHES = 10;

// No 0/O, 1/I/L: a code is read out loud as often as it is tapped.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const DARE_CODE = /^[A-HJ-KM-NP-Z2-9]{8}$/;

export const newDareCode = (pick: (max: number) => number = randomInt) =>
  Array.from({ length: 8 }, () => ALPHABET[pick(ALPHABET.length)]).join('');

export type DareOutcome = 'beaten' | 'kept' | 'tied';

/** What the answer did to the score it was dared with. */
export const outcomeOf = (theirs: number, mine: number): DareOutcome =>
  theirs > mine ? 'beaten' : theirs < mine ? 'kept' : 'tied';

/**
 * The questions of a finished round, so they can be asked again. `dealt` is
 * the last round the server dealt this player; a round it did not deal counts
 * only when every question of it was answered. Null when it cannot be known.
 */
export function roundOfPlay(
  answered: string[],
  total: number,
  dealt: string[] | null,
): string[] | null {
  if (dealt?.length) {
    const set = new Set(dealt);
    if (answered.every((id) => set.has(id))) return dealt;
  }
  return answered.length && answered.length === total ? answered : null;
}
