/**
 * Finding catalogue questions by their words. A question's text and the
 * search are folded alike: lower case, without tashkil or tatweel, with every
 * alef as «ا», «ى» as «ي» and «ة» as «ه», so «إله» is found by «اله». This
 * folding is for searching only; the content rules never fold words this way.
 */

/** Tashkil (fathatan to sukun and the marks after it), dagger alef, tatweel. */
const MARKS = /[ً-ٰٟـ]/g;
const LETTERS = /[أإآٱىة]/g;
const LETTER_TO: Record<string, string> = {
  أ: 'ا',
  إ: 'ا',
  آ: 'ا',
  ٱ: 'ا',
  ى: 'ي',
  ة: 'ه',
};

export function foldSearch(text: string): string {
  return text
    .toLowerCase()
    .replace(MARKS, '')
    .replace(LETTERS, (c) => LETTER_TO[c])
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every text of a question: prompt, choices, answer and its aliases, hint, explanation. */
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
