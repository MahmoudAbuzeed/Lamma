import {
  DEFAULT_MATCH,
  editDistance,
  keysFor,
  matchTyped,
  normalize,
} from '../answer-match/normalize';
import type { Locale } from '../i18n';
import { boardContent, shuffled, type Rng } from './boards';

/**
 * «ارسم وخمّن»: one player draws a secret word, the others type what they
 * think it is. Alone, the drawings are doodles people gave to Google's
 * Quick, Draw! set, each chosen by eye. The word never leaves the server
 * before its board is over, except to the player who draws it.
 */
export const DRAW_GAME = 'draw-and-guess' as const;

// ─── Words ──────────────────────────────────────────────────────────

export type WordLevel = 1 | 2 | 3;

export interface DrawWord {
  id: string;
  /** 1 easy to draw, 2 needs an idea, 3 needs a scene. */
  level: WordLevel;
  ar: string;
  en: string;
  /** Other names of it, in both languages. */
  aliases: string[];
  /** The extra set it belongs to (`src/games/sets.ts`); the game's own words have none. */
  set?: string;
}

const allWords = (): DrawWord[] =>
  boardContent<{ words: DrawWord[] }>('draw-words.json', { words: [] }).words;

/** The game's own words, or an extra set's. */
export const drawWords = (set?: string): DrawWord[] =>
  allWords().filter((w) => w.set === set);

export const drawWord = (id: string): DrawWord | undefined =>
  allWords().find((w) => w.id === id);

export const wordIn = (w: Pick<DrawWord, 'ar' | 'en'>, lang: Locale): string =>
  lang === 'en' ? w.en : w.ar;

/** What the guessers may know of it: how many letters each part has. */
export const letterCounts = (word: string): number[] =>
  word
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => [...part].length);

// ─── Guesses ────────────────────────────────────────────────────────

export const GUESS_LENGTH = 40;

const specOf = (w: DrawWord) => ({
  canonical: w.ar,
  aliases: [w.en, ...w.aliases],
});

/**
 * `right` also when the word sits inside a longer text («دي قطة!»), which
 * would give it away to everyone if it were shown. `close` is one or two
 * letters off, and only its player is told.
 */
export function judgeDrawGuess(
  text: string,
  word: DrawWord,
): 'right' | 'close' | 'wrong' {
  const spec = specOf(word);
  if (matchTyped(text, spec, { ...DEFAULT_MATCH, fuzzy: true }).matched)
    return 'right';
  const typed = normalize(text);
  if (!typed) return 'wrong';
  const keys = keysFor(spec);
  const said = typed.split(' ');
  for (const key of keys) {
    const size = key.split(' ').length;
    for (let i = 0; i + size <= said.length; i++)
      if (normalize(said.slice(i, i + size).join(' ')) === key) return 'right';
  }
  const near = (key: string) =>
    key.length >= 4 && editDistance(typed, key, 2) <= (key.length >= 6 ? 2 : 1);
  return keys.some(near) ? 'close' : 'wrong';
}

/** The first to guess takes the most. */
export const guessPoints = (before: number): number => Math.max(1, 3 - before);
/** What the drawing earns its player: a point for each who got it, to a limit. */
export const DRAWER_POINTS_MAX = 3;

// ─── A room's turns ─────────────────────────────────────────────────

/** How hard the words of each lap are: everyone draws the same kind in turn. */
const LAPS: WordLevel[] = [1, 2, 2, 3, 2, 3];

/** Everyone draws the same number of times, at least `target` drawings in all. */
export const drawTurns = (target: number, players: number): number =>
  Math.ceil(target / Math.max(1, players)) * Math.max(1, players);

/**
 * For each turn a word and one to change it for, of the same level. `seen`
 * counts how many of the players have met each word; the least met come first.
 */
export function dealWords(
  turns: number,
  players: number,
  seen: ReadonlyMap<string, number>,
  rng: Rng,
  words = drawWords(),
): Array<[string, string]> {
  const decks = new Map<WordLevel, string[]>();
  for (const level of [1, 2, 3] as const)
    decks.set(
      level,
      shuffled(
        words.filter((w) => w.level === level),
        rng,
      )
        .sort((a, b) => (seen.get(a.id) ?? 0) - (seen.get(b.id) ?? 0))
        .map((w) => w.id),
    );
  const used = new Map<WordLevel, number>();
  const draw = (level: WordLevel): string => {
    const deck = decks.get(level)!;
    const i = used.get(level) ?? 0;
    used.set(level, i + 1);
    return deck[i % deck.length];
  };
  return Array.from({ length: turns }, (_, i) => {
    const level = LAPS[Math.floor(i / Math.max(1, players)) % LAPS.length];
    return [draw(level), draw(level)];
  });
}

// ─── Ink ────────────────────────────────────────────────────────────

/** The sheet is a square of this many steps a side. */
export const INK_SIDE = 1000;
export const INK_COLORS = 8;
export const INK_WIDTHS = 3;
/** Limits of one batch of lines, and of one drawing. */
const BATCH_LINES = 8;
const BATCH_NUMBERS = 600;
export const SHEET_NUMBERS = 24_000;
export const SHEET_OPS = 1500;

/**
 * A piece of a line. The same `id` again goes on with the line, so a long one
 * is sent as it is drawn. Colour 0 is ink; the last one is the rubber, which
 * is the paper's own colour.
 */
export interface InkLine {
  id: number;
  c: number;
  w: number;
  /** x, y, x, y… */
  p: number[];
}

export type InkOp = { lines: InkLine[] } | { undo: true } | { clear: true };

const whole = (v: unknown, max: number): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max;

/** One op as a player sent it, or null when it is not one. */
export function readInk(raw: {
  lines?: unknown;
  undo?: unknown;
  clear?: unknown;
}): InkOp | null {
  if (raw.undo === true) return { undo: true };
  if (raw.clear === true) return { clear: true };
  if (!Array.isArray(raw.lines)) return null;
  if (!raw.lines.length || raw.lines.length > BATCH_LINES) return null;
  const lines: InkLine[] = [];
  let numbers = 0;
  for (const l of raw.lines as Array<Partial<InkLine> | null>) {
    if (!l || !whole(l.id, 9999)) return null;
    if (!whole(l.c, INK_COLORS - 1) || !whole(l.w, INK_WIDTHS - 1)) return null;
    if (!Array.isArray(l.p) || l.p.length < 2 || l.p.length % 2) return null;
    numbers += l.p.length;
    if (numbers > BATCH_NUMBERS) return null;
    if (!l.p.every((v) => whole(v, INK_SIDE))) return null;
    lines.push({ id: l.id, c: l.c, w: l.w, p: l.p });
  }
  return { lines };
}

export const inkSize = (op: InkOp): number =>
  'lines' in op ? op.lines.reduce((n, l) => n + l.p.length, 0) : 0;

/** The drawing as it stands after every op, in the order its lines began. */
export function sheetOf(ops: readonly InkOp[]): InkLine[] {
  let lines: InkLine[] = [];
  for (const op of ops) {
    if ('clear' in op) lines = [];
    else if ('undo' in op) lines = lines.slice(0, -1);
    else
      for (const l of op.lines) {
        const last = lines[lines.length - 1];
        if (last?.id === l.id) last.p.push(...l.p);
        else lines.push({ ...l, p: [...l.p] });
      }
  }
  return lines;
}

const SVG_COLORS = [
  '#1b1b1b',
  '#d8345f',
  '#e8821e',
  '#f2c230',
  '#2c9a4b',
  '#2a6fdb',
  '#8a5a34',
  '#ffffff',
];
const SVG_WIDTHS = [8, 18, 42];

/** The drawing as a picture for a moderator, kept with the report. */
export function sheetSvg(lines: readonly InkLine[]): string {
  const paths = lines.map((l) => {
    const pts = l.p.length === 2 ? [...l.p, ...l.p] : l.p;
    const d: string[] = [];
    for (let i = 0; i < pts.length; i += 2)
      d.push(`${i ? 'L' : 'M'}${pts[i]} ${pts[i + 1]}`);
    return `<path d="${d.join('')}" stroke="${SVG_COLORS[l.c]}" stroke-width="${SVG_WIDTHS[l.w]}"/>`;
  });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${INK_SIDE} ${INK_SIDE}">` +
    `<rect width="${INK_SIDE}" height="${INK_SIDE}" fill="#ffffff"/>` +
    `<g fill="none" stroke-linecap="round" stroke-linejoin="round">${paths.join('')}</g></svg>`
  );
}

// ─── Alone ──────────────────────────────────────────────────────────

export interface Doodle {
  id: string;
  /** The `DrawWord` it is of. */
  word: string;
  /** The drawing's id in the Quick, Draw! set. */
  source: string;
  /** One list a line: x, y, x, y… in a square of 255. */
  lines: number[][];
}

export const doodles = (): Doodle[] =>
  boardContent<{ doodles: Doodle[] }>('doodles.json', { doodles: [] }).doodles;

/** The licence asks for the name, so it is under every doodle. */
export const DOODLE_CREDIT = 'Quick, Draw! by Google, CC BY 4.0';
export const DOODLE_SIDE = 255;
export const DOODLES_A_GAME = 10;
/** How long one doodle waits for its name. */
export const DOODLE_MS = 25_000;

/** Ten doodles of ten words, the easy ones first, the least met before the rest. */
export function dealDoodles(
  seen: ReadonlyMap<string, number>,
  rng: Rng,
  n = DOODLES_A_GAME,
): Doodle[] {
  const level = new Map(drawWords().map((w) => [w.id, w.level]));
  const picked = new Map<string, Doodle>();
  for (const d of shuffled(doodles(), rng).sort(
    (a, b) => (seen.get(a.id) ?? 0) - (seen.get(b.id) ?? 0),
  )) {
    if (!picked.has(d.word)) picked.set(d.word, d);
    if (picked.size === n) break;
  }
  return [...picked.values()].sort(
    (a, b) => level.get(a.word)! - level.get(b.word)!,
  );
}

/** A right name is worth 40, and up to 60 more the sooner it comes. */
export const doodlePoints = (ms: number): number =>
  40 + Math.round(60 * (1 - Math.min(1, Math.max(0, ms) / DOODLE_MS)));
