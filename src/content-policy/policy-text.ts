/**
 * Text helpers shared by the content rules: the words of a text with their
 * place in it, and every string of a quiz a player can read. Pure.
 */
import type { Item, QuizDocument } from '../quiz/quiz-document';

/** Every combining mark, and tatweel: what a vowelled word adds to its letters. */
const MARKS = /[\p{M}\u0640]/gu;
const HARAKAT = /[\u064B-\u0652\u0670]/;
const ALEFS = /[آأإٱ]/g;

export const stripMarks = (s: string) => s.replace(MARKS, '');

/** True when the text carries any tashkil. */
export const hasTashkil = (s: string) => HARAKAT.test(s);

/**
 * A word as the term lists read it: no marks, one alef, lower case. Other
 * letters keep their shape, so «آلة» (an instrument) never meets «إله».
 */
export const foldWord = (s: string) =>
  stripMarks(s).replace(ALEFS, 'ا').toLowerCase();

export interface Token {
  /** The word as written. */
  raw: string;
  /** `foldWord(raw)`. */
  bare: string;
  start: number;
  end: number;
}

const WORD = /[\p{L}\p{M}\p{N}]+/gu;

/** The words of a text, in order, with where each one sits. */
export function tokensOf(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(WORD)) {
    const bare = foldWord(m[0]);
    // A run of marks alone is no word.
    if (!bare) continue;
    out.push({
      raw: m[0],
      bare,
      start: m.index,
      end: m.index + m[0].length,
    });
  }
  return out;
}

const GLUED = [/^لل/, /^[بلك]ال/, /^ال/, /^[بلك]/];

/**
 * The word, and what is left of it without the particles and the article
 * Arabic glues to its front («و», «ف», then «ب», «ل», «ك», then «ال»): for
 * «وبالكنيسة» that is the word itself, «بالكنيسة», «الكنيسة» and «كنيسة».
 * A letter is taken off whether or not it was a particle, so a caller matches
 * whole words against these and never a short one («ورع» is not «رع»).
 */
export function stemsOf(bare: string): string[] {
  const out = new Set<string>([bare]);
  const starts = /^[وف]/.test(bare) ? [bare, bare.slice(1)] : [bare];
  for (const start of starts) {
    if (start.length >= 3) out.add(start);
    for (const glue of GLUED) {
      const rest = start.replace(glue, '');
      if (rest !== start && rest.length >= 3) out.add(rest);
    }
  }
  return [...out];
}

export type FieldKind =
  | 'title'
  | 'description'
  | 'tag'
  | 'prompt'
  | 'option'
  | 'answer'
  | 'alias'
  | 'display'
  | 'hint'
  | 'explanation'
  | 'label';

export interface TextField {
  /** Where the text sits, as a path a client can show: `items[2].prompt.text`. */
  path: string;
  kind: FieldKind;
  itemId?: string;
  text: string;
}

export interface QuizMeta {
  title?: string | null;
  description?: string | null;
  tags?: string[] | null;
}

type Visit = (field: TextField) => string | undefined;

/**
 * Calls `visit` on every string of a quiz a player can read; a string the
 * visit returns takes the place of the one it was given. The document is
 * changed in place: pass a copy to keep the original.
 */
export function walkText(
  doc: QuizDocument | undefined,
  meta: QuizMeta | undefined,
  visit: Visit,
): void {
  const at = (
    kind: FieldKind,
    path: string,
    text: unknown,
    set: (next: string) => void,
    itemId?: string,
  ) => {
    if (typeof text !== 'string' || !text.trim()) return;
    const next = visit({ path, kind, itemId, text });
    if (typeof next === 'string' && next !== text) set(next);
  };

  if (meta) {
    at('title', 'title', meta.title, (v) => (meta.title = v));
    at(
      'description',
      'description',
      meta.description,
      (v) => (meta.description = v),
    );
    (meta.tags ?? []).forEach((tag, i) =>
      at('tag', `tags[${i}]`, tag, (v) => (meta.tags![i] = v)),
    );
  }
  if (!doc) return;

  (doc.columns ?? []).forEach((c, i) =>
    at('label', `columns[${i}].label`, c.label, (v) => (c.label = v)),
  );
  (doc.media ?? []).forEach((m, i) =>
    at('label', `media[${i}].alt`, m.alt, (v) => (m.alt = v)),
  );
  (doc.pool ?? []).forEach((o, i) =>
    at('option', `pool[${i}].text`, o.text, (v) => (o.text = v)),
  );
  (doc.buckets ?? []).forEach((o, i) =>
    at('option', `buckets[${i}].text`, o.text, (v) => (o.text = v)),
  );
  (doc.regions ?? []).forEach((r, i) =>
    at('label', `regions[${i}].label`, r.label, (v) => (r.label = v)),
  );
  for (const dir of ['across', 'down'] as const)
    (doc.grid?.clues?.[dir] ?? []).forEach((clue, i) =>
      at(
        'prompt',
        `grid.clues.${dir}[${i}].text`,
        clue.text,
        (v) => (clue.text = v),
        clue.itemId,
      ),
    );

  (doc.items ?? []).forEach((item: Item, i) => {
    const p = `items[${i}]`;
    const id = item.id;
    if (item.prompt)
      at(
        'prompt',
        `${p}.prompt.text`,
        item.prompt.text,
        (v) => (item.prompt.text = v),
        id,
      );
    (item.input?.options ?? []).forEach((o, j) =>
      at(
        'option',
        `${p}.input.options[${j}].text`,
        o.text,
        (v) => (o.text = v),
        id,
      ),
    );
    if (item.input?.range)
      at(
        'label',
        `${p}.input.range.unit`,
        item.input.range.unit,
        (v) => (item.input.range!.unit = v),
        id,
      );
    if (item.answer) {
      const answer = item.answer;
      at(
        'answer',
        `${p}.answer.canonical`,
        answer.canonical,
        (v) => (answer.canonical = v),
        id,
      );
      at(
        'display',
        `${p}.answer.display`,
        answer.display,
        (v) => (answer.display = v),
        id,
      );
      (answer.aliases ?? []).forEach((alias, j) =>
        at(
          'alias',
          `${p}.answer.aliases[${j}]`,
          alias,
          (v) => (answer.aliases![j] = v),
          id,
        ),
      );
    }
    at('hint', `${p}.hint`, item.hint, (v) => (item.hint = v), id);
    at(
      'explanation',
      `${p}.explanation`,
      item.explanation,
      (v) => (item.explanation = v),
      id,
    );
    at('label', `${p}.group`, item.group, (v) => (item.group = v), id);
    for (const key of Object.keys(item.columns ?? {}))
      at(
        'label',
        `${p}.columns.${key}`,
        item.columns![key],
        (v) => (item.columns![key] = v),
        id,
      );
  });
}

/** Every readable string of a quiz, in the order `walkText` meets them. */
export function textFields(doc?: QuizDocument, meta?: QuizMeta): TextField[] {
  const out: TextField[] = [];
  walkText(doc, meta, (field) => {
    out.push(field);
    return undefined;
  });
  return out;
}
