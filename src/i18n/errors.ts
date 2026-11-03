import { errors, ErrorCode } from './messages/errors';
import { createTranslator, interpolate, Vars } from './translator';
import { MESSAGES } from './messages';

const { t, tryT } = createTranslator(MESSAGES);

export type { ErrorCode };

/**
 * The response body of every exception the API throws. `message` is the
 * English fallback; the exception filter and the socket ack helper translate
 * by `code` for the caller's locale and keep `params` so the client can
 * format its own copy.
 */
export interface CodedBody {
  code: ErrorCode;
  message: string;
  params?: Vars;
  /** Field-level lines (validation); known codes among them are translated too. */
  details?: string[];
  /** Structured problems (quiz document, room settings). */
  errors?: unknown[];
}

export function coded(
  code: ErrorCode,
  params?: Vars,
  extra?: Pick<CodedBody, 'details' | 'errors'>,
): CodedBody {
  return {
    code,
    message: interpolate(errors[code].en, params),
    ...(params && { params }),
    ...(extra?.details && { details: extra.details }),
    ...(extra?.errors && { errors: extra.errors }),
  };
}

/** Codes used when an exception reaches the filter without one. */
export const STATUS_FALLBACK_CODES: Record<number, ErrorCode> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  429: 'RATE_LIMITED',
  500: 'INTERNAL',
  503: 'SERVICE_UNAVAILABLE',
};

export const isErrorCode = (value: unknown): value is ErrorCode =>
  typeof value === 'string' && Object.hasOwn(errors, value);

export interface LocalizedError {
  code: string;
  message: string;
  params?: Vars;
  details?: string[];
  errors?: unknown[];
}

const isVars = (value: unknown): value is Vars =>
  typeof value === 'object' &&
  value !== null &&
  Object.values(value as Record<string, unknown>).every(
    (v) => typeof v === 'string' || typeof v === 'number',
  );

/**
 * Turns an exception body into the error the client sees. Known codes are
 * translated; a Nest default body (no `error` phrase, no code) gets the
 * status fallback; a custom English string without a code passes through;
 * 5xx bodies never leak their text.
 */
export function localizeError(
  locale: unknown,
  status: number,
  response: unknown,
): LocalizedError {
  const body =
    typeof response === 'object' && response !== null
      ? (response as Record<string, unknown>)
      : undefined;
  const bodyCode = typeof body?.code === 'string' ? body.code : undefined;
  const code = bodyCode ?? STATUS_FALLBACK_CODES[status] ?? `HTTP_${status}`;
  const params = isVars(body?.params) ? body.params : undefined;
  const raw = body ? body.message : response;
  const custom =
    typeof raw === 'string'
      ? raw
      : Array.isArray(raw)
        ? raw.map(String).join('; ')
        : undefined;
  const isNestDefault = body !== undefined && !bodyCode && !('error' in body);
  const translated = tryT(locale, `errors.${code}`, params);

  let message: string;
  if (status >= 500 && !bodyCode) {
    message = t(
      locale,
      `errors.${STATUS_FALLBACK_CODES[status] ?? 'INTERNAL'}`,
    );
  } else if (
    translated !== undefined &&
    (bodyCode || isNestDefault || !custom)
  ) {
    message = translated;
  } else {
    message = custom ?? t(locale, 'errors.ERROR');
  }

  let details = Array.isArray(body?.details)
    ? body.details.map(String)
    : undefined;
  if (details) {
    const firstCode = details.find(isErrorCode);
    if (code === 'VALIDATION' && firstCode) {
      message = t(locale, `errors.${firstCode}`);
    }
    details = details.map((line) =>
      isErrorCode(line) ? t(locale, `errors.${line}`) : line,
    );
  }
  const errors = Array.isArray(body?.errors) ? body.errors : undefined;
  return {
    code,
    message,
    ...(params && { params }),
    ...(details && { details }),
    ...(errors && { errors }),
  };
}
