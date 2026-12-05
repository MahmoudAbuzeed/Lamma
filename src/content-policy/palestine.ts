/**
 * Palestine only, where it is not a matter of words: map regions, country
 * codes and the flag. Pure.
 */
import type { QuizDocument } from '../quiz/quiz-document';

/** Palestine's ISO 3166-1 code: the only one this land has in Lamma. */
export const PALESTINE = 'PS';

/** Country codes Lamma never stores or shows, each with the one it becomes. */
export const COUNTRY_ALIASES: Readonly<Record<string, string>> = {
  IL: PALESTINE,
};

/** The land's name wherever Lamma writes it; CLDR's own is «الأراضي الفلسطينية». */
export const PALESTINE_NAMES = { ar: 'فلسطين', en: 'Palestine' } as const;

/** Palestine's name in a locale (`ar-EG`, `ar`, `en`, …). */
export const palestineName = (locale: string): string =>
  locale.toLowerCase().startsWith('ar')
    ? PALESTINE_NAMES.ar
    : PALESTINE_NAMES.en;

/** Region ids a map may not carry, and the prefix of their subdivisions. */
export const BLOCKED_REGION_IDS: readonly string[] = ['IL', 'ISR'];
export const BLOCKED_REGION_PREFIX = 'IL-';

/**
 * The country code Lamma keeps for the one a client sent: upper case, and
 * Palestine for a code that names its land otherwise. Not a validation: a
 * code Lamma has no opinion on comes back as it was, upper-cased.
 */
export function canonicalCountry<T extends string | null | undefined>(
  code: T,
): T | string {
  if (typeof code !== 'string') return code;
  const upper = code.trim().toUpperCase();
  return COUNTRY_ALIASES[upper] ?? upper;
}

export function isBlockedRegion(id: unknown): boolean {
  if (typeof id !== 'string') return false;
  const upper = id.trim().toUpperCase();
  return (
    BLOCKED_REGION_IDS.includes(upper) ||
    upper.startsWith(BLOCKED_REGION_PREFIX)
  );
}

export interface RegionProblem {
  path: string;
  itemId?: string;
  term: string;
}

/** Regions of a map quiz (their id, the id of their shape, an item's region) that Lamma does not draw. */
export function regionProblems(doc: QuizDocument): RegionProblem[] {
  const out: RegionProblem[] = [];
  (doc.regions ?? []).forEach((region, i) => {
    if (isBlockedRegion(region.id))
      out.push({ path: `regions[${i}].id`, term: region.id });
    if (isBlockedRegion(region.svgId))
      out.push({ path: `regions[${i}].svgId`, term: region.svgId! });
  });
  (doc.items ?? []).forEach((item, i) => {
    if (isBlockedRegion(item.regionId))
      out.push({
        path: `items[${i}].regionId`,
        itemId: item.id,
        term: item.regionId!,
      });
  });
  return out;
}

const REGIONAL_A = 0x1f1e6;
const REGIONAL_Z = 0x1f1ff;

/**
 * The flags in a text, as two-letter codes. Regional-indicator letters pair
 * up from the start of each run, as a renderer pairs them: 🇧🇮🇱🇧 is Burundi
 * then Lebanon, and holds no «IL».
 */
export function flagsIn(text: string): string[] {
  const out: string[] = [];
  let run: number[] = [];
  const flush = () => {
    for (let i = 0; i + 1 < run.length; i += 2)
      out.push(
        String.fromCharCode(
          65 + run[i] - REGIONAL_A,
          65 + run[i + 1] - REGIONAL_A,
        ),
      );
    run = [];
  };
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code >= REGIONAL_A && code <= REGIONAL_Z) run.push(code);
    else flush();
  }
  flush();
  return out;
}

/** True when the text shows a flag Lamma does not show. */
export const showsBlockedFlag = (text: string) =>
  flagsIn(text).some((code) => code in COUNTRY_ALIASES);
