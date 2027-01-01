import { boardContent, shuffled, type Rng } from './boards';

/**
 * «كروت الذاكرة»: a picture and the riddle it answers are a pair. What is on a
 * closed card never leaves the server.
 */
export const MEMORY_SOLO_PAIRS = 8;

export interface MemoryPair {
  id: string;
  art: string;
  name: string;
  clue: string;
}

/** A card turned over: the picture of a pair, or its riddle. */
export type CardFace =
  | { kind: 'picture'; art: string; name: string }
  | { kind: 'clue'; text: string };

export interface MemoryCard {
  pair: string;
  kind: CardFace['kind'];
}

export interface MemoryTable {
  cards: MemoryCard[];
  /** The pairs found, and by whom. */
  taken: Record<string, string>;
  /** The cards open in the turn being played. */
  open: number[];
}

export const memoryPairs = (): MemoryPair[] =>
  boardContent<{ pairs: MemoryPair[] }>('memory-pairs.json', { pairs: [] })
    .pairs;

export const pairById = (id: string): MemoryPair | undefined =>
  memoryPairs().find((p) => p.id === id);

export function dealMemory(pairs: number, rng: Rng): MemoryTable {
  const chosen = shuffled(memoryPairs(), rng).slice(0, pairs);
  return {
    cards: shuffled(
      chosen.flatMap((p): MemoryCard[] => [
        { pair: p.id, kind: 'picture' },
        { pair: p.id, kind: 'clue' },
      ]),
      rng,
    ),
    taken: {},
    open: [],
  };
}

export function faceOf(card: MemoryCard): CardFace {
  const p = pairById(card.pair);
  return card.kind === 'picture'
    ? { kind: 'picture', art: p?.art ?? '', name: p?.name ?? '' }
    : { kind: 'clue', text: p?.clue ?? '' };
}

/** Whether `card` can be turned over now. */
export function canOpen(t: MemoryTable, card: unknown): card is number {
  return (
    Number.isInteger(card) &&
    (card as number) >= 0 &&
    (card as number) < t.cards.length &&
    t.open.length < 2 &&
    !t.open.includes(card as number) &&
    !(t.cards[card as number].pair in t.taken)
  );
}

/** Turns `card` over for `userId`; the second of a turn says whether the two are a pair. */
export function openCard(
  t: MemoryTable,
  card: number,
  userId: string,
): { table: MemoryTable; pair: boolean | null } {
  const open = [...t.open, card];
  if (open.length < 2) return { table: { ...t, open }, pair: null };
  const [a, b] = open.map((i) => t.cards[i].pair);
  return {
    table: {
      ...t,
      open,
      ...(a === b && { taken: { ...t.taken, [a]: userId } }),
    },
    pair: a === b,
  };
}

export const allTaken = (t: MemoryTable): boolean =>
  Object.keys(t.taken).length * 2 === t.cards.length;

/** The table as anyone may see it: what is open or found, and nothing else. */
export function tableView(t: MemoryTable) {
  return {
    cards: t.cards.map((card, i) => {
      const takenBy = t.taken[card.pair] ?? null;
      return {
        face: takenBy !== null || t.open.includes(i) ? faceOf(card) : null,
        takenBy,
      };
    }),
    open: t.open,
  };
}

/** A table cleared alone: every turn past the fewest possible costs, and so does time. */
export const memoryPoints = (
  pairs: number,
  turns: number,
  ms: number,
): number =>
  Math.max(
    100,
    1000 - 40 * Math.max(0, turns - pairs) - 2 * Math.round(ms / 1000),
  );
