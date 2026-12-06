import type { Difficulty } from '@prisma/client';
import { levelOfContent, type DifficultyLevel } from '../mode/difficulty';
import { itemDifficulty, type QuizDocument } from './quiz-document';

/**
 * A question bank ("topic") is a quiz with `drawCount` set: its document is a
 * pool, and a play is one round of `drawCount` questions drawn from it. This
 * file is the draw and its bookkeeping, with no I/O.
 */

/** Every bank carries this tag; the app lists topics by it. */
export const TOPIC_TAG = 'topic';
/** How often one player may be dealt one question. */
export const BANK_MAX_VIEWS = 3;
/** With fewer questions left than this there is no round: the bank is finished. */
export const BANK_MIN_ROUND = 3;

export interface BankItem {
  id: string;
  level: DifficultyLevel;
}

/** Item id → rounds it was dealt in, 1..BANK_MAX_VIEWS. */
export type SeenMap = Record<string, number>;

export interface BankProgress {
  /** Questions in the pool. */
  total: number;
  /** Questions the player was dealt at least once. */
  seen: number;
  /** Rounds still to deal, the one they hold now included. */
  roundsLeft: number;
  finished: boolean;
}

const LEVELS: readonly DifficultyLevel[] = ['EASY', 'MEDIUM', 'HARD'];

export function bankPool(doc: QuizDocument, fallback: Difficulty): BankItem[] {
  return (doc.items ?? [])
    .filter((i) => !i.extra)
    .map((i) => ({
      id: i.id,
      level: levelOfContent(itemDifficulty(i, fallback)),
    }));
}

/** A stored `seen` column, whatever it holds, as a clean map. */
export function asSeenMap(value: unknown): SeenMap {
  const out: SeenMap = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [id, n] of Object.entries(value as Record<string, unknown>))
    if (Number.isInteger(n) && (n as number) > 0)
      out[id] = Math.min(n as number, BANK_MAX_VIEWS);
  return out;
}

/** A round's split by level: a fifth hard, the rest shared by easy and medium. */
export function levelQuota(count: number): Record<DifficultyLevel, number> {
  const n = Math.max(0, Math.floor(count));
  const hard = Math.floor(n * 0.2);
  const easy = Math.ceil((n - hard) / 2);
  return { EASY: easy, MEDIUM: n - hard - easy, HARD: hard };
}

function shuffled<T>(list: T[], rng: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * One round: `count` ids, easy first. Questions never dealt come before any
 * dealt once, and those before any dealt twice, so a player goes through the
 * whole pool before a question returns; the level split is kept inside that
 * order, and a level that runs dry is filled from the others. With
 * `opts.level` the round is of that level only (`oneLevel`). Empty when
 * fewer than a round's minimum are left under the view limit.
 */
export function drawFromBank(
  pool: BankItem[],
  seen: SeenMap,
  count: number,
  rng: () => number = Math.random,
  opts: { level?: DifficultyLevel } = {},
): string[] {
  const n = Math.max(1, Math.floor(count));
  const tiers: BankItem[][] = Array.from({ length: BANK_MAX_VIEWS }, () => []);
  for (const item of pool) {
    const views = seen[item.id] ?? 0;
    if (views < BANK_MAX_VIEWS) tiers[Math.max(0, views)].push(item);
  }
  const available = tiers.reduce((sum, t) => sum + t.length, 0);
  if (available < Math.min(BANK_MIN_ROUND, n)) return [];
  if (opts.level)
    return easyFirst(
      oneLevel(tiers, Math.min(n, available), opts.level, rng),
      rng,
    );

  const left = levelQuota(Math.min(n, available));
  const picked: BankItem[] = [];
  for (const tier of tiers) {
    const need = Math.min(n, available) - picked.length;
    if (need <= 0) break;
    if (tier.length <= need) {
      for (const item of tier) left[item.level] = left[item.level] - 1;
      picked.push(...tier);
      continue;
    }
    // An earlier tier may have overdrawn a level; what is still owed is cut
    // down to the seats left, largest share first.
    for (const l of LEVELS) left[l] = Math.max(0, left[l]);
    let owed = LEVELS.reduce((sum, l) => sum + left[l], 0);
    while (owed > need) {
      const top = LEVELS.reduce((a, b) => (left[b] > left[a] ? b : a));
      left[top] -= 1;
      owed -= 1;
    }
    const mixed = shuffled(tier, rng);
    const taken = new Set<string>();
    for (const l of LEVELS)
      for (const item of mixed) {
        if (left[l] <= 0) break;
        if (item.level !== l) continue;
        taken.add(item.id);
        left[l] -= 1;
      }
    for (const item of mixed) {
      if (taken.size >= need) break;
      taken.add(item.id);
    }
    picked.push(...mixed.filter((i) => taken.has(i.id)));
  }
  return easyFirst(picked, rng);
}

/** The levels a round of one level is filled from, nearest first. */
export const LEVEL_FALLBACK: Readonly<
  Record<DifficultyLevel, readonly DifficultyLevel[]>
> = {
  EASY: ['EASY', 'MEDIUM', 'HARD'],
  MEDIUM: ['MEDIUM', 'EASY', 'HARD'],
  HARD: ['HARD', 'MEDIUM', 'EASY'],
};

/**
 * A round of one level. A question never dealt comes before one dealt once
 * whatever its level, so when the level runs out of fresh questions the
 * round is filled from the nearest level before any question returns.
 */
function oneLevel(
  tiers: BankItem[][],
  need: number,
  level: DifficultyLevel,
  rng: () => number,
): BankItem[] {
  const picked: BankItem[] = [];
  for (const tier of tiers) {
    const mixed = shuffled(tier, rng);
    for (const l of LEVEL_FALLBACK[level])
      for (const item of mixed) {
        if (picked.length >= need) return picked;
        if (item.level === l) picked.push(item);
      }
  }
  return picked;
}

function easyFirst(picked: BankItem[], rng: () => number): string[] {
  const rank = (i: BankItem) => LEVELS.indexOf(i.level);
  return shuffled(picked, rng)
    .sort((a, b) => rank(a) - rank(b))
    .map((i) => i.id);
}

/** The players of one match, as one reader: each question at the most any of them saw it. */
export function mergeSeen(maps: SeenMap[]): SeenMap {
  const out: SeenMap = {};
  for (const map of maps)
    for (const [id, n] of Object.entries(map))
      out[id] = Math.max(out[id] ?? 0, n);
  return out;
}

/**
 * The map a live match draws with: what was seen still orders the draw, but
 * no question is past the limit, so a room never finds a bank empty.
 */
export function liveSeen(seen: SeenMap): SeenMap {
  const out: SeenMap = {};
  for (const [id, n] of Object.entries(seen))
    out[id] = Math.min(n, BANK_MAX_VIEWS - 1);
  return out;
}

/** The document a player of this round receives: its questions only, in play order. */
export function roundDocument(
  doc: QuizDocument,
  itemIds: string[],
): QuizDocument {
  const byId = new Map(doc.items.map((i) => [i.id, i]));
  const items = itemIds.flatMap((id) => byId.get(id) ?? []);
  if (!doc.media) return { ...doc, items };
  const used = new Set(
    items.flatMap((i) => [
      i.prompt?.mediaId,
      i.mediaId,
      ...(i.input?.options ?? []).map((o) => o.mediaId),
    ]),
  );
  return { ...doc, items, media: doc.media.filter((m) => used.has(m.id)) };
}

/** Answer keys for this round only: the rest of the pool stays on the server. */
export function roundKeys(
  keys: unknown,
  itemIds: string[],
): { salt: string; items: Record<string, string[]> } | null {
  const k = keys as { salt?: string; items?: Record<string, string[]> } | null;
  if (!k?.salt) return null;
  const items: Record<string, string[]> = {};
  for (const id of itemIds) if (k.items?.[id]) items[id] = k.items[id];
  return { salt: k.salt, items };
}

/** The map after a round with these ids was submitted. */
export function markSeen(seen: SeenMap, ids: Iterable<string>): SeenMap {
  const out = { ...seen };
  for (const id of ids) out[id] = Math.min(BANK_MAX_VIEWS, (out[id] ?? 0) + 1);
  return out;
}

/** The map without the questions a newer version of the pool dropped. */
export function pruneSeen(seen: SeenMap, poolIds: Iterable<string>): SeenMap {
  const out: SeenMap = {};
  for (const id of poolIds) if (seen[id]) out[id] = seen[id];
  return out;
}

/**
 * Where a player stands in a pool of `total` questions. The rounds left are
 * counted by dealing them the way `drawFromBank` does, so the number reaches 0
 * exactly when a draw comes back empty.
 */
export function bankProgress(
  total: number,
  seen: SeenMap,
  count: number,
): BankProgress {
  const n = Math.max(1, Math.floor(count));
  // byViews[v]: questions dealt v times so far.
  const byViews: number[] = new Array<number>(BANK_MAX_VIEWS + 1).fill(0);
  for (const views of Object.values(seen))
    byViews[Math.min(BANK_MAX_VIEWS, Math.max(1, views))] += 1;
  const dealt = byViews.reduce((sum, c) => sum + c, 0);
  byViews[0] = Math.max(0, total - dealt);

  const open = byViews.slice(0, BANK_MAX_VIEWS);
  let roundsLeft = 0;
  for (;;) {
    const available = open.reduce((sum, c) => sum + c, 0);
    if (available < Math.min(BANK_MIN_ROUND, n)) break;
    let take = Math.min(n, available);
    const moved = open.map((c) => {
      const t = Math.min(c, take);
      take -= t;
      return t;
    });
    moved.forEach((t, v) => {
      open[v] -= t;
      if (v + 1 < BANK_MAX_VIEWS) open[v + 1] += t;
    });
    roundsLeft += 1;
  }
  return {
    total: Math.max(total, dealt),
    seen: dealt,
    roundsLeft,
    finished: roundsLeft === 0,
  };
}

export type RoundMatch =
  | { kind: 'open'; drawId: string; itemIds: string[] }
  | { kind: 'prev'; itemIds: string[] }
  | { kind: 'none'; itemIds: string[] };

export interface RoundState {
  drawId: string | null;
  drawVersion: number | null;
  drawItemIds: string[];
  prevVersion: number | null;
  prevItemIds: string[];
}

/**
 * Which round a submitted play answers. The app names no round, so it is
 * told by content: the round the player holds, else the one they held before
 * (a play sent twice), else none the server dealt.
 */
export function matchRound(
  state: RoundState | null,
  version: number,
  answeredIds: string[],
): RoundMatch {
  const within = (ids: string[]) => {
    const set = new Set(ids);
    return answeredIds.every((id) => set.has(id));
  };
  if (
    state?.drawId &&
    state.drawVersion === version &&
    state.drawItemIds.length &&
    within(state.drawItemIds)
  )
    return {
      kind: 'open',
      drawId: state.drawId,
      itemIds: state.drawItemIds,
    };
  if (
    state &&
    state.prevVersion === version &&
    state.prevItemIds.length &&
    within(state.prevItemIds)
  )
    return { kind: 'prev', itemIds: state.prevItemIds };
  return { kind: 'none', itemIds: [...new Set(answeredIds)] };
}
