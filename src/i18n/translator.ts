import { Locale, toLocale } from './locale';

export type Vars = Record<string, string | number>;
export type LocalizedText = Record<Locale, string>;
export type Messages = Record<string, LocalizedText>;

/** Keeps literal keys so message keys are checked at compile time. */
export const defineMessages = <T extends Messages>(messages: T): T => messages;

/**
 * Defensive only: the completeness spec requires every key in every locale.
 * Egyptian and fusha fall back to each other before English.
 */
const FALLBACKS: Record<Locale, Locale[]> = {
  'ar-EG': ['ar', 'en'],
  ar: ['ar-EG', 'en'],
  en: ['ar', 'ar-EG'],
};

export const PLACEHOLDER = /\{(\w+)\}/g;

export function interpolate(text: string, vars?: Vars): string {
  return text.replace(PLACEHOLDER, (_, key: string) =>
    String(vars?.[key] ?? ''),
  );
}

export type Namespaced<P extends string, M extends Messages> = {
  [K in keyof M & string as `${P}.${K}`]: M[K];
};

export function namespace<P extends string, M extends Messages>(
  prefix: P,
  messages: M,
): Namespaced<P, M> {
  const out: Messages = {};
  for (const key of Object.keys(messages))
    out[`${prefix}.${key}`] = messages[key];
  return out as Namespaced<P, M>;
}

export function createTranslator<M extends Messages>(messages: M) {
  type Key = keyof M & string;
  const has = (key: string): key is Key => Object.hasOwn(messages, key);
  const lookup = (locale: Locale, key: Key): string | undefined => {
    const entry = messages[key];
    if (entry[locale]) return entry[locale];
    for (const fallback of FALLBACKS[locale]) {
      if (entry[fallback]) return entry[fallback];
    }
    return undefined;
  };
  /** Undefined when the key is unknown; the locale may be any string. */
  const tryT = (
    locale: unknown,
    key: string,
    vars?: Vars,
  ): string | undefined => {
    if (!has(key)) return undefined;
    const text = lookup(toLocale(locale), key);
    return text === undefined ? undefined : interpolate(text, vars);
  };
  /** The key itself when unknown, so a missing entry is visible, never blank. */
  const t = (locale: unknown, key: Key, vars?: Vars): string =>
    tryT(locale, key, vars) ?? key;
  return { t, tryT, has };
}
