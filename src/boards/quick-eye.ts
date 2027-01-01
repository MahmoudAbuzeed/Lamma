import { boardContent, shuffled, type Rng } from './boards';

/**
 * «العين السريعة»: two cards of eight pictures that share exactly one. The
 * deck is the projective plane of order 7: 57 cards over 57 pictures, and any
 * two of them have one picture in common.
 */
const ORDER = 7;
export const CARD_SIZE = ORDER + 1;
export const DECK_SIZE = ORDER * ORDER + ORDER + 1;

/** What a wrong tap costs. */
export const EYE_FREEZE_MS = 2000;
/** A player alone: how long a game is, and how many pairs it is dealt. */
export const EYE_SOLO_MS = 60_000;
export const EYE_SOLO_DEALS = 90;
/** No eye finds the picture and no thumb reaches it faster than this. */
const FASTEST_TAP_MS = 250;

export interface EyeSymbol {
  art: string;
  name: string;
}

export interface EyeDeal {
  cards: [string[], string[]];
  shared: string;
}

export const eyeSymbols = (): EyeSymbol[] =>
  boardContent<{ sets: Array<{ id: string; symbols: EyeSymbol[] }> }>(
    'quick-eye.json',
    { sets: [] },
  ).sets[0]?.symbols ?? [];

/** The 57 cards, as indexes into the pictures. */
export function eyeDeck(): number[][] {
  const line = Array.from({ length: ORDER }, (_, k) => k);
  return [
    [0, ...line.map((k) => k + 1)],
    ...line.map((j) => [0, ...line.map((k) => CARD_SIZE + ORDER * j + k)]),
    ...line.flatMap((i) =>
      line.map((j) => [
        i + 1,
        ...line.map((k) => CARD_SIZE + ORDER * k + ((i * k + j) % ORDER)),
      ]),
    ),
  ];
}

const DECK = eyeDeck();

/** Two cards; `last` is the picture of the deal before, which does not come twice. */
export function dealEye(rng: Rng, last?: string): EyeDeal {
  const symbols = eyeSymbols();
  for (;;) {
    const a = Math.floor(rng() * DECK.length);
    const b = (a + 1 + Math.floor(rng() * (DECK.length - 1))) % DECK.length;
    const shared = symbols[DECK[a].find((s) => DECK[b].includes(s))!].art;
    if (shared === last && rng() > 0.001) continue;
    const card = (i: number) =>
      shuffled(DECK[i], rng).map((s) => symbols[s].art);
    return { cards: [card(a), card(b)], shared };
  }
}

export function dealEyeRun(rng: Rng, n = EYE_SOLO_DEALS): EyeDeal[] {
  const deals: EyeDeal[] = [];
  for (let i = 0; i < n; i++) deals.push(dealEye(rng, deals[i - 1]?.shared));
  return deals;
}

/** A tap of a player alone: the picture, and when, in ms from the start. */
export interface EyeTap {
  symbol: string;
  at: number;
}

/**
 * A minute played alone. The taps come in one list at the end, so a tap in the
 * freeze after a wrong one, out of order, or faster than a person is not counted.
 */
export function scoreEyeRun(
  deals: Pick<EyeDeal, 'cards' | 'shared'>[],
  taps: EyeTap[],
): { score: number; misses: number } {
  let score = 0;
  let misses = 0;
  let ready = FASTEST_TAP_MS;
  for (const tap of taps) {
    const deal = deals[score];
    if (!deal || tap.at > EYE_SOLO_MS) break;
    if (tap.at < ready) continue;
    if (tap.symbol === deal.shared) {
      score += 1;
      ready = tap.at + FASTEST_TAP_MS;
    } else if (deal.cards.some((c) => c.includes(tap.symbol))) {
      misses += 1;
      ready = tap.at + EYE_FREEZE_MS;
    }
  }
  return { score, misses };
}
