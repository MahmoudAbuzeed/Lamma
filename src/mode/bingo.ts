import { createHash } from 'crypto';

export interface BingoCard {
  size: number;
  /** Pool option ids, row-major. */
  cells: string[];
}

export const BINGO_MIN_SIZE = 2;

/**
 * The card never exceeds what the pool can fill: a 5x5 needs 25 pool
 * options. Returns 0 when the pool cannot fill even the smallest card.
 */
export function bingoSize(poolCount: number, wanted: number): number {
  const fits = Math.floor(Math.sqrt(poolCount));
  if (fits < BINGO_MIN_SIZE) return 0;
  return Math.min(wanted, fits);
}

const rank = (seed: string, salt: string, id: string) =>
  createHash('sha256').update(`${seed}|${salt}|${id}`).digest('hex');

/**
 * Deterministic card: the same seed always yields the same card, so the
 * server can rebuild a solo player's card from the seed it handed out.
 * Answers are preferred over decoys so most asked items land on the card.
 */
export function buildCard(
  seed: string,
  size: number,
  answerIds: string[],
  poolIds: string[],
): BingoCard {
  const answers = [...new Set(answerIds)].filter((id) => poolIds.includes(id));
  const decoys = poolIds.filter((id) => !answers.includes(id));
  const bySeed = (salt: string) => (a: string, b: string) =>
    rank(seed, salt, a).localeCompare(rank(seed, salt, b));
  const chosen = [
    ...answers.sort(bySeed('pick')),
    ...decoys.sort(bySeed('pick')),
  ].slice(0, size * size);
  return { size, cells: chosen.sort(bySeed('place')) };
}

/** Completed rows, columns and the two diagonals. */
export function countLines(card: BingoCard, marked: Set<string>): number {
  const { size, cells } = card;
  const at = (r: number, c: number) => marked.has(cells[r * size + c]);
  let lines = 0;
  for (let r = 0; r < size; r++) {
    let ok = true;
    for (let c = 0; c < size && ok; c++) ok = at(r, c);
    if (ok) lines++;
  }
  for (let c = 0; c < size; c++) {
    let ok = true;
    for (let r = 0; r < size && ok; r++) ok = at(r, c);
    if (ok) lines++;
  }
  let d1 = true;
  let d2 = true;
  for (let i = 0; i < size; i++) {
    d1 = d1 && at(i, i);
    d2 = d2 && at(i, size - 1 - i);
  }
  return lines + (d1 ? 1 : 0) + (d2 ? 1 : 0);
}

/** A full line is worth one base point per cell on top of the item points. */
export function lineBonus(size: number, basePoints: number): number {
  return basePoints * size;
}
