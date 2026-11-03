/**
 * Supported locales and the pure helpers that pick one. `ar-EG` is Egyptian
 * Arabic (the default), `ar` is Modern Standard Arabic (fusha) and replaces the
 * retired `ar-SA`; every other Arabic tag folds into `ar`.
 */
export const SUPPORTED_LOCALES = ['ar-EG', 'ar', 'en'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'ar-EG';

export function normalizeLocale(input: unknown): Locale | undefined {
  if (typeof input !== 'string') return undefined;
  const tag = input.trim().toLowerCase().replace(/_/g, '-');
  if (!tag) return undefined;
  if (tag === 'ar-eg') return 'ar-EG';
  if (tag === 'ar' || tag.startsWith('ar-')) return 'ar';
  if (tag === 'en' || tag.startsWith('en-')) return 'en';
  return undefined;
}

/** For stored values and job payloads: unknown or legacy tags still resolve. */
export const toLocale = (value: unknown): Locale =>
  normalizeLocale(value) ?? DEFAULT_LOCALE;

/**
 * RFC 7231 Accept-Language: the best supported tag by q-value, header order on
 * ties. A malformed q counts as 1, `*` is ignored.
 */
export function parseAcceptLanguage(
  header?: string | string[],
): Locale | undefined {
  const raw = Array.isArray(header) ? header.join(',') : header;
  if (!raw) return undefined;
  const ranges = raw
    .split(',')
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(';');
      let q = 1;
      for (const p of params) {
        const [k, v] = p.trim().split('=');
        if (k === 'q') {
          const n = Number(v);
          q = Number.isFinite(n) ? n : 1;
        }
      }
      return { tag: tag.trim(), q, index };
    })
    .filter((r) => r.tag && r.tag !== '*' && r.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);
  for (const r of ranges) {
    const locale = normalizeLocale(r.tag);
    if (locale) return locale;
  }
  return undefined;
}

export interface LocaleSources {
  /** A per-request choice such as `?lang=`. */
  explicit?: unknown;
  /** The saved preference (`User.locale`). */
  userLocale?: unknown;
  acceptLanguage?: string | string[];
}

/** Precedence: explicit choice, saved preference, Accept-Language, default. */
export function resolveLocale(sources: LocaleSources): Locale {
  return (
    normalizeLocale(sources.explicit) ??
    normalizeLocale(sources.userLocale) ??
    parseAcceptLanguage(sources.acceptLanguage) ??
    DEFAULT_LOCALE
  );
}

const LABELS: Record<Locale, string> = {
  'ar-EG': 'Egyptian Arabic (ar-EG)',
  ar: 'Modern Standard Arabic, fusha (ar)',
  en: 'English (en)',
};

/** The wording used when a locale is described to the language model. */
export const localeLabel = (locale: unknown): string =>
  LABELS[toLocale(locale)];

export const isRtl = (locale: unknown): boolean => toLocale(locale) !== 'en';

/**
 * Database content carries one Arabic and one English text; both Arabic
 * locales read the Arabic one.
 */
export const localizedField = (
  locale: unknown,
  ar: string,
  en: string,
): string => (toLocale(locale) === 'en' ? en : ar);
