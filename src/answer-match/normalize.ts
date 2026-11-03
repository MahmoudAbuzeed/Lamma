/**
 * Typed-answer normalization. The specification lives in contracts/answer-match.md
 * and the shared vectors in contracts/vectors.json; the Dart port in the mobile
 * app must pass the same vectors. Keep this file free of Nest and Node-only APIs
 * apart from `crypto` (used only by hashKey).
 */
import { createHash } from 'crypto';

export interface NormalizeOptions {
  /** Strip a leading Arabic definite article and leading Latin articles. */
  stripArticle: boolean;
  /** Fold hamza-on-waw/yaa (ؤ ئ) to their bare letters. */
  unifyHamza: boolean;
  /** Fold taa marbuta (ة) to haa (ه). */
  foldTaaMarbuta: boolean;
  /** Fold alef maqsura (ى) to yaa (ي). */
  foldAlefMaqsura: boolean;
}

export const DEFAULT_NORMALIZE: NormalizeOptions = {
  stripArticle: true,
  unifyHamza: true,
  foldTaaMarbuta: true,
  foldAlefMaqsura: true,
};

// U+064B..U+0652 tashkeel, U+0670 superscript alef, U+0640 tatweel.
const TASHKEEL = /[ً-ْٰـ]/g;
const ALEF_VARIANTS = /[آأإٱ]/g; // آ أ إ ٱ
const ARABIC_INDIC = /[٠-٩]/g; // ٠..٩
const PERSIAN_DIGITS = /[۰-۹]/g; // ۰..۹
const LATIN_DIACRITICS = /[̀-ͯ]/g;
const APOSTROPHES = /[\u0027\u2019\u02BC\u2018\u0060\u00B4]/g;
const PUNCT = /[\p{P}\p{S}]/gu;
const LATIN_ARTICLES =
  /^(the|a|an|el|al|la|le|les|los|las|il|lo|der|die|das)\s+/i;
const ARABIC_LETTERS = /[؀-ۿ]/;

export function normalize(
  raw: string,
  opts: NormalizeOptions = DEFAULT_NORMALIZE,
): string {
  if (!raw) return '';
  let s = raw.normalize('NFKC');
  s = s.replace(TASHKEEL, '');
  s = s.replace(ALEF_VARIANTS, 'ا');
  if (opts.foldTaaMarbuta) s = s.replace(/ة/g, 'ه');
  if (opts.foldAlefMaqsura) s = s.replace(/ى/g, 'ي');
  if (opts.unifyHamza) {
    s = s.replace(/ؤ/g, 'و').replace(/ئ/g, 'ي');
  }
  s = s.replace(ARABIC_INDIC, (d) => String(d.charCodeAt(0) - 0x0660));
  s = s.replace(PERSIAN_DIGITS, (d) => String(d.charCodeAt(0) - 0x06f0));
  // Latin: case and diacritics.
  s = s.toLowerCase().normalize('NFD').replace(LATIN_DIACRITICS, '');
  // Apostrophes vanish ("don't" → "dont"); other punctuation and symbols become
  // spaces so "al-ahly" and "al ahly" agree.
  s = s.replace(APOSTROPHES, '');
  s = s.replace(PUNCT, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  if (opts.stripArticle) {
    if (ARABIC_LETTERS.test(s)) {
      // Only strip the article from the first word when something remains.
      s = s.replace(/^ال(?=\S{2,})/, '');
    } else {
      s = s.replace(LATIN_ARTICLES, '');
    }
  }
  return s.trim();
}

/** Damerau-Levenshtein (optimal string alignment) distance, capped early. */
export function editDistance(a: string, b: string, max = 2): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2: number[] = [];
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  let cur: number[] = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (
        i > 1 &&
        j > 1 &&
        a[i - 1] === b[j - 2] &&
        a[i - 2] === b[j - 1] &&
        prev2.length
      ) {
        v = Math.min(v, prev2[j - 2] + 1);
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2.length = 0;
    prev2.push(...prev);
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

export interface AnswerSpecLike {
  canonical: string;
  aliases?: string[];
}

export interface MatchOptions extends NormalizeOptions {
  fuzzy: boolean;
}

export const DEFAULT_MATCH: MatchOptions = {
  ...DEFAULT_NORMALIZE,
  fuzzy: false,
};

/** All normalized keys that count as this answer (deduplicated, empty removed). */
export function keysFor(
  spec: AnswerSpecLike,
  opts: NormalizeOptions = DEFAULT_NORMALIZE,
): string[] {
  const out = new Set<string>();
  for (const v of [spec.canonical, ...(spec.aliases ?? [])]) {
    const k = normalize(v, opts);
    if (k) out.add(k);
  }
  return [...out];
}

export interface MatchResult {
  matched: boolean;
  key?: string;
  fuzzy?: boolean;
}

export function matchTyped(
  input: string,
  spec: AnswerSpecLike,
  opts: MatchOptions = DEFAULT_MATCH,
): MatchResult {
  const needle = normalize(input, opts);
  if (!needle) return { matched: false };
  const keys = keysFor(spec, opts);
  for (const k of keys) if (k === needle) return { matched: true, key: k };
  if (opts.fuzzy && needle.length >= 5) {
    for (const k of keys) {
      if (k.length >= 5 && editDistance(needle, k, 1) <= 1) {
        return { matched: true, key: k, fuzzy: true };
      }
    }
  }
  return { matched: false };
}

/** Salted SHA-256 of a normalized key, delivered to clients instead of plaintext. */
export function hashKey(key: string, salt: string): string {
  return createHash('sha256').update(`${salt}:${key}`).digest('hex');
}
