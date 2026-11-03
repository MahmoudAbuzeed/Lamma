import { Locale, resolveLocale } from './locale';

export interface LocaleCarrier {
  headers?: Record<string, unknown>;
  user?: { locale?: unknown } | null;
}

/**
 * The one place a request's locale is decided, used by the `@ReqLocale()`
 * decorator and the exception filter alike so controllers and error
 * responses never disagree. The saved preference wins over the header; the
 * header only matters before sign-in.
 */
export function localeOf(req: LocaleCarrier | undefined): Locale {
  return resolveLocale({
    userLocale: req?.user?.locale,
    acceptLanguage: req?.headers?.['accept-language'] as
      string | string[] | undefined,
  });
}
