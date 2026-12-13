import { Prisma } from '@prisma/client';

/**
 * Finding catalogue questions by their words. Text is folded the same way in
 * SQL and here: lower case, without tashkil or tatweel, with every alef as
 * «ا», «ى» as «ي» and «ة» as «ه», so «إله» is found by «اله». This folding is
 * for searching only; the content rules never fold words this way.
 */

/** Tashkil (fathatan to sukun and the marks after it), dagger alef, tatweel. */
const MARKS = /[ً-ٰٟـ]/g;
const MARKS_SQL = '[\\u064B-\\u065F\\u0670\\u0640]';
const LETTERS_FROM = 'أإآٱىة';
const LETTERS_TO = 'اااايه';

export function foldSearch(text: string): string {
  let out = text.toLowerCase().replace(MARKS, '');
  for (let i = 0; i < LETTERS_FROM.length; i++)
    out = out.split(LETTERS_FROM[i]).join(LETTERS_TO[i]);
  return out.replace(/\s+/g, ' ').trim();
}

/** [term] folded, as a LIKE pattern that matches it anywhere. */
export function likeAnywhere(term: string): string {
  return `%${foldSearch(term).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** The SQL that folds [expr] as `foldSearch` does (but leaves spaces as they are). */
export function foldSql(expr: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`translate(regexp_replace(lower(${expr}), ${MARKS_SQL}, '', 'g'), ${LETTERS_FROM}, ${LETTERS_TO})`;
}

/** Every text of a question item (`item` names the jsonb column): prompt, choices, answer, hint, explanation. */
export const ITEM_TEXT_SQL = Prisma.sql`concat_ws(' ',
  item->'prompt'->>'text',
  item->>'explanation',
  item->>'hint',
  item->'answer'->>'canonical',
  item->'answer'->>'display',
  (SELECT string_agg(o->>'text', ' ') FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(item->'input'->'options') = 'array'
      THEN item->'input'->'options' ELSE '[]'::jsonb END) AS o),
  (SELECT string_agg(a, ' ') FROM jsonb_array_elements_text(
    CASE WHEN jsonb_typeof(item->'answer'->'aliases') = 'array'
      THEN item->'answer'->'aliases' ELSE '[]'::jsonb END) AS a))`;

/** Every text of a question, as `ITEM_TEXT_SQL` reads it, for questions held outside a document. */
export function itemText(item: unknown): string {
  if (!item || typeof item !== 'object') return '';
  const i = item as {
    prompt?: { text?: string };
    explanation?: string;
    hint?: string;
    answer?: { canonical?: string; display?: string; aliases?: unknown };
    input?: { options?: unknown };
  };
  const options = Array.isArray(i.input?.options)
    ? (i.input.options as Array<{ text?: string }>).map((o) => o?.text)
    : [];
  const aliases = Array.isArray(i.answer?.aliases)
    ? (i.answer.aliases as unknown[]).filter((a) => typeof a === 'string')
    : [];
  return [
    i.prompt?.text,
    i.explanation,
    i.hint,
    i.answer?.canonical,
    i.answer?.display,
    ...options,
    ...aliases,
  ]
    .filter((t): t is string => typeof t === 'string' && t.length > 0)
    .join(' ');
}
