/**
 * What coins buy: decorations, and nothing else. One changes how a player or
 * their room is drawn and never what they may do or how they score, each has a
 * price that is shown, and none is drawn by lot. Coins are earned by missions
 * and cannot be bought.
 *
 * The app draws each one itself, by its key: a new key here needs its drawing
 * there first, and an app that has none leaves it out of the shop.
 */
export const DECOR_KINDS = ['frame', 'table', 'celebration'] as const;
export type DecorKind = (typeof DECOR_KINDS)[number];

export interface DecorDef {
  key: string;
  /**
   * `frame`: around the player's picture. `table`: what a room they host is
   * laid on. `celebration`: what everyone sees when they win a game.
   */
  kind: DecorKind;
  price: number;
}

export const DECOR: readonly DecorDef[] = [
  { key: 'frame-beads', kind: 'frame', price: 60 },
  { key: 'frame-jasmine', kind: 'frame', price: 90 },
  { key: 'frame-stars', kind: 'frame', price: 120 },
  { key: 'frame-lantern', kind: 'frame', price: 180 },
  { key: 'frame-gold', kind: 'frame', price: 300 },
  { key: 'table-gingham', kind: 'table', price: 120 },
  { key: 'table-copper', kind: 'table', price: 180 },
  { key: 'table-rooftop', kind: 'table', price: 240 },
  { key: 'table-khayamiya', kind: 'table', price: 360 },
  { key: 'win-balloons', kind: 'celebration', price: 80 },
  { key: 'win-petals', kind: 'celebration', price: 120 },
  { key: 'win-fireworks', kind: 'celebration', price: 200 },
  { key: 'win-lanterns', kind: 'celebration', price: 260 },
];

export const decorByKey = (key: string): DecorDef | undefined =>
  DECOR.find((l) => l.key === key);

/** What a player has on, by kind. */
export type Wearing = Record<DecorKind, string | null>;

/** The columns of `User` that hold what is on. */
export const DECOR_COLUMNS = {
  frame: 'decorFrame',
  table: 'decorTable',
  celebration: 'decorCelebration',
} as const satisfies Record<DecorKind, string>;

export const DECOR_SELECT = {
  decorFrame: true,
  decorTable: true,
  decorCelebration: true,
} as const;

export const NOTHING_WORN: Wearing = {
  frame: null,
  table: null,
  celebration: null,
};

/** Fail-closed: the shop and every decoration on screen wait for it. */
export const DECOR_FLAG = 'coins_store';

/** One taken off the list stays in the row and is worn by nobody. */
export function wearingOf(user: {
  decorFrame: string | null;
  decorTable: string | null;
  decorCelebration: string | null;
}): Wearing {
  const on = (kind: DecorKind) => {
    const item = decorByKey(user[DECOR_COLUMNS[kind]] ?? '');
    return item?.kind === kind ? item.key : null;
  };
  return {
    frame: on('frame'),
    table: on('table'),
    celebration: on('celebration'),
  };
}
