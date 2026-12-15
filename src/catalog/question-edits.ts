import { createHash } from 'crypto';
import type { Item, QuizDocument } from '../quiz/quiz-document';
import type { CatalogEntry, PolicyKept } from './catalog';

/**
 * Admins' changes to catalogue questions (`CatalogQuestionEdit` rows): a
 * question taken out, written anew, or put here from another quiz. The files
 * under content/catalog stay as they are; the seed and the admin pages apply
 * these over them, so a change outlives every deploy. No I/O here.
 */

/** One change, as a row stores it. */
export interface QuestionEdit {
  itemId: string;
  removed: boolean;
  /** A question the files do not have: the row carries all of it. */
  added?: boolean;
  /** The question as the admin wrote it, its pictures named by asset id (`toStoredItem`). */
  item?: unknown;
  /** Content-rule signs on this question the admin read and let stand (`code:term`). */
  policyKept?: string[];
}

/** A `CatalogQuestionEdit` row as the functions here read it. */
export const editOfRow = (row: {
  itemId: string;
  removed: boolean;
  added: boolean;
  item: unknown;
  policyKept: string[];
}): QuestionEdit => ({
  itemId: row.itemId,
  removed: row.removed,
  added: row.added,
  item: row.item,
  policyKept: row.policyKept,
});

export interface EditedEntry {
  entry: CatalogEntry;
  /**
   * Changes that found nothing to change: the question left the files, or its
   * picture did; or an added question whose id the files have since taken.
   */
  stale: string[];
}

type MediaRef = NonNullable<QuizDocument['media']>[number];

/**
 * The id a document gives a picture that came with an added question. The
 * files' own are `p1`, `p2`…; this one follows from the asset, so the same
 * rows always build the same document.
 */
export const addedMediaId = (assetId: string) =>
  `x${createHash('sha1').update(assetId).digest('hex').slice(0, 10)}`;

/**
 * Ids for questions added now, none of them in [taken]. They sort as they
 * were made, so an added question keeps its place after those added before
 * it, whatever order the rows are read in.
 */
export function newQuestionIds(
  count: number,
  taken: ReadonlySet<string>,
  now: number = Date.now(),
  random: () => string = () =>
    Math.floor(Math.random() * 0x10000)
      .toString(16)
      .padStart(4, '0'),
): string[] {
  const stamp = now.toString(36).padStart(9, '0');
  const used = new Set(taken);
  const out: string[] = [];
  while (out.length < count) {
    const id = `a${stamp}${out.length.toString(36).padStart(2, '0')}${random()}`;
    if (used.has(id)) continue;
    used.add(id);
    out.push(id);
  }
  return out;
}

/** Why a question is kept that a reader of the files never saw. */
export const ADMIN_KEPT_WHY = 'let stand by an admin in the admin pages';

/** Every `mediaId` in [value], in the order met. */
export function mediaIdsOf(value: unknown): string[] {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object')
      for (const [k, child] of Object.entries(v))
        if (k === 'mediaId' && typeof child === 'string') out.push(child);
        else walk(child);
  };
  walk(value);
  return out;
}

/** [value] with every `mediaId` renamed by [rename]; null when one has no new name. */
function renameMediaIds(
  value: unknown,
  rename: (id: string) => string | undefined,
): unknown {
  let missing = false;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v).map(([k, child]) => {
          if (k !== 'mediaId' || typeof child !== 'string')
            return [k, walk(child)];
          const renamed = rename(child);
          if (renamed === undefined) missing = true;
          return [k, renamed ?? child];
        }),
      );
    return v;
  };
  const out = walk(value);
  return missing ? null : out;
}

/**
 * The question as a row keeps it. Inside a quiz a picture is named `p1`,
 * `p2`… by its place in media.json, which moves when pictures are added; the
 * row names it by its asset id, which does not.
 */
export function toStoredItem(item: Item, doc: QuizDocument): unknown {
  const assetOf = new Map((doc.media ?? []).map((m) => [m.id, m.assetId]));
  return renameMediaIds(item, (id) => assetOf.get(id) ?? id);
}

/** The question a row keeps, with its pictures named as [doc] names them; null when one is gone. */
export function fromStoredItem(
  stored: unknown,
  doc: QuizDocument,
): Item | null {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored))
    return null;
  const idOf = new Map((doc.media ?? []).map((m) => [m.assetId, m.id]));
  return renameMediaIds(stored, (assetId) => idOf.get(assetId)) as Item | null;
}

/**
 * [entry] with [edits] applied: a removed question leaves the pool (and the
 * pictures only it showed leave `media`), an edited one takes its new form
 * under the same id and in the same place, and an added one follows the
 * files' questions, in the order of its id, its pictures joining `doc.media`
 * by their asset. A change whose question is not in the files is left out
 * and named in `stale`.
 */
export function applyQuestionEdits(
  entry: CatalogEntry,
  edits: readonly QuestionEdit[],
): EditedEntry {
  if (!edits.length) return { entry, stale: [] };
  const byId = new Map(edits.filter((e) => !e.added).map((e) => [e.itemId, e]));
  const found = new Set<string>();
  const stale: string[] = [];
  const dropped = new Set<string>();
  const items: Item[] = [];
  for (const item of entry.doc.items) {
    const edit = byId.get(item.id);
    if (!edit) {
      items.push(item);
      continue;
    }
    found.add(item.id);
    if (edit.removed) {
      for (const id of mediaIdsOf(item)) dropped.add(id);
      continue;
    }
    const edited = fromStoredItem(edit.item, entry.doc);
    if (!edited) {
      stale.push(item.id);
      items.push(item);
      continue;
    }
    items.push({ ...edited, id: item.id });
  }
  for (const e of edits)
    if (!e.added && !found.has(e.itemId)) stale.push(e.itemId);

  // An added question names a picture of the files by the id they give it,
  // and any other by an id of its own; `entry.media` (media.json) is left as
  // it is, since the asset is seeded with the quiz it came from.
  const inFiles = new Set(entry.doc.items.map((i) => i.id));
  const fileRefOf = new Map(
    (entry.doc.media ?? []).map((m) => [m.assetId, m.id]),
  );
  const extra = new Map<string, MediaRef>();
  const additions = edits
    .filter((e) => e.added && !e.removed)
    .sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0));
  for (const add of additions) {
    const stored = add.item;
    if (
      inFiles.has(add.itemId) ||
      !stored ||
      typeof stored !== 'object' ||
      Array.isArray(stored)
    ) {
      stale.push(add.itemId);
      continue;
    }
    const placed = renameMediaIds(stored, (assetId) => {
      const known = fileRefOf.get(assetId);
      if (known) return known;
      const id = addedMediaId(assetId);
      extra.set(id, { id, assetId, kind: 'image' });
      return id;
    }) as Item;
    items.push({ ...placed, id: add.itemId });
  }

  const doc: QuizDocument = { ...entry.doc, items };
  let media = entry.media;
  if (dropped.size && entry.doc.media) {
    // doc.media is built from media.json in its order, so both lists share their indexes.
    const shown = new Set(mediaIdsOf(items));
    if (doc.image?.mediaId) shown.add(doc.image.mediaId);
    const keep = entry.doc.media.map(
      (ref, i) =>
        !dropped.has(ref.id) ||
        shown.has(ref.id) ||
        (!!entry.file.cover && entry.media[i]?.id === entry.file.cover),
    );
    media = entry.media.filter((_, i) => keep[i]);
    const refs = entry.doc.media.filter((_, i) => keep[i]);
    if (refs.length) doc.media = refs;
    else delete doc.media;
  }
  if (extra.size) {
    // Only the pictures a question still shows: an asset named by two added
    // questions is listed once.
    const shown = new Set(mediaIdsOf(items));
    const refs = [...extra.values()].filter((m) => shown.has(m.id));
    if (refs.length) doc.media = [...(doc.media ?? []), ...refs];
  }
  return { entry: { ...entry, doc, media }, stale };
}

/** What the readers of the files kept, with what admins let stand on the questions they wrote. */
export function keptWithEdits(
  kept: PolicyKept[string] | undefined,
  edits: readonly QuestionEdit[],
): PolicyKept[string] {
  const out: PolicyKept[string] = { ...(kept ?? {}) };
  for (const e of edits) {
    if (e.removed || !e.policyKept?.length) continue;
    const prev = out[e.itemId];
    out[e.itemId] = {
      hits: [...new Set([...(prev?.hits ?? []), ...e.policyKept])],
      why: prev?.why ?? ADMIN_KEPT_WHY,
    };
  }
  return out;
}

export interface SeedChoice {
  entry: CatalogEntry;
  /** The changes in `entry`. */
  applied: QuestionEdit[];
  /** Non-empty: the quiz is not seeded this time, and the database keeps what it has. */
  problems: string[];
  /** For the seed's log: changes that no longer apply, or were set aside. */
  notes: string[];
}

/** True when a problem line names this question (`item q3 …`, `… as q3`). */
const names = (problem: string, itemId: string) =>
  new RegExp(
    `(^|[^\\w-])${itemId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w-])`,
  ).test(problem);

/**
 * What the seed publishes for one catalogue quiz. The files with every admin
 * change when that passes [check]. When the files have moved on so that some
 * edit no longer fits (two questions now read alike), the edits the problems
 * name are set aside; failing that, every edit is, and only the removals
 * stay, so no question an admin took out comes back. When even that fails,
 * nothing is published: the database keeps its version.
 */
export function chooseSeedEntry(
  file: CatalogEntry,
  edits: readonly QuestionEdit[],
  kept: PolicyKept[string] | undefined,
  check: (entry: CatalogEntry, kept: PolicyKept[string]) => string[],
): SeedChoice {
  const plain = () => check(file, kept ?? {});
  if (!edits.length)
    return { entry: file, applied: [], problems: plain(), notes: [] };

  const all = applyQuestionEdits(file, edits);
  const notes = all.stale.map(
    (id) => `${file.slug}: the admin change to ${id} has no question to change`,
  );
  const problems = check(all.entry, keptWithEdits(kept, edits));
  if (!problems.length)
    return { entry: all.entry, applied: [...edits], problems, notes };

  const fileProblems = plain();
  if (fileProblems.length)
    return { entry: file, applied: [], problems: fileProblems, notes };

  const setAside = (dropped: QuestionEdit[]) =>
    `${file.slug}: admin edits set aside, they no longer fit the files (${dropped.map((e) => e.itemId).join(', ')}): ${problems.join('; ')}`;
  const tryWith = (applied: QuestionEdit[]) => {
    const tried = applyQuestionEdits(file, applied);
    return check(tried.entry, keptWithEdits(kept, applied)).length
      ? null
      : tried.entry;
  };

  const blamed = edits.filter(
    (e) => !e.removed && problems.some((p) => names(p, e.itemId)),
  );
  if (blamed.length) {
    const rest = edits.filter((e) => !blamed.includes(e));
    const entry = tryWith(rest);
    if (entry)
      return {
        entry,
        applied: rest,
        problems: [],
        notes: [...notes, setAside(blamed)],
      };
  }
  const removals = edits.filter((e) => e.removed);
  const entry = tryWith(removals);
  if (entry)
    return {
      entry,
      applied: removals,
      problems: [],
      notes: [...notes, setAside(edits.filter((e) => !e.removed))],
    };
  return {
    entry: file,
    applied: [],
    problems: [
      `${file.slug}: the admin changes no longer fit the files; the database keeps its version: ${problems.join('; ')}`,
    ],
    notes,
  };
}
