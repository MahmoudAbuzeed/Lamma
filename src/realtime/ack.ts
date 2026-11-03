import { HttpException } from '@nestjs/common';
import {
  ErrorCode,
  Locale,
  LocalizedError,
  localizeError,
  t,
  Vars,
} from '../i18n';

export type Ack =
  { ok: true; [k: string]: unknown } | { ok: false; error: LocalizedError };

export function fail(
  locale: Locale | undefined,
  code: ErrorCode,
  params?: Vars,
  extra?: Pick<LocalizedError, 'details' | 'errors'>,
): Ack {
  return {
    ok: false,
    error: {
      code,
      message: t(locale, `errors.${code}`, params),
      ...(params && { params }),
      ...(extra?.details && { details: extra.details }),
      ...(extra?.errors && { errors: extra.errors }),
    },
  };
}

/** Same translation rules as the HTTP exception filter. */
export function fromError(err: unknown, locale: Locale | undefined): Ack {
  if (err instanceof HttpException) {
    return {
      ok: false,
      error: localizeError(locale, err.getStatus(), err.getResponse()),
    };
  }
  return fail(locale, 'ERROR');
}
