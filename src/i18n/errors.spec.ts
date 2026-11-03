import {
  STATUS_FALLBACK_CODES,
  coded,
  isErrorCode,
  localizeError,
  tryT,
} from '.';

const msg = (locale: string, code: string, vars?: Record<string, number>) =>
  tryT(locale, `errors.${code}`, vars)!;

describe('coded', () => {
  it('builds the English body with params and extras only when given', () => {
    expect(coded('NOT_FOUND')).toEqual({
      code: 'NOT_FOUND',
      message: msg('en', 'NOT_FOUND'),
    });
    expect(
      coded('ROOM_SIZE_PLAN', { max: 8 }, { details: ['d'], errors: [1] }),
    ).toEqual({
      code: 'ROOM_SIZE_PLAN',
      message: 'Rooms are limited to 8 players on your plan.',
      params: { max: 8 },
      details: ['d'],
      errors: [1],
    });
  });
});

describe('isErrorCode', () => {
  it('accepts catalogue codes only', () => {
    expect(isErrorCode('NOT_FOUND')).toBe(true);
    expect(isErrorCode('nope')).toBe(false);
    expect(isErrorCode('toString')).toBe(false);
    expect(isErrorCode(42)).toBe(false);
  });
});

describe('localizeError', () => {
  it('translates a coded body into the locale and keeps params', () => {
    for (const locale of ['ar-EG', 'ar', 'en']) {
      expect(
        localizeError(locale, 400, coded('ROOM_SIZE_PLAN', { max: 12 })),
      ).toEqual({
        code: 'ROOM_SIZE_PLAN',
        message: msg(locale, 'ROOM_SIZE_PLAN', { max: 12 }),
        params: { max: 12 },
      });
    }
  });

  it('falls back to the default locale for an unknown one', () => {
    expect(localizeError('fr', 404, coded('NOT_FOUND')).message).toBe(
      msg('ar-EG', 'NOT_FOUND'),
    );
  });

  it.each(Object.entries(STATUS_FALLBACK_CODES))(
    'maps a Nest default %s body to %s',
    (status, code) => {
      const r = localizeError('en', Number(status), {
        statusCode: Number(status),
        message: 'Nest default text',
      });
      expect(r.code).toBe(code);
      expect(r.message).toBe(msg('en', code));
    },
  );

  it('passes a custom string with an error phrase through', () => {
    expect(
      localizeError('ar', 404, {
        statusCode: 404,
        message: 'Legacy text',
        error: 'Not Found',
      }),
    ).toEqual({ code: 'NOT_FOUND', message: 'Legacy text' });
  });

  it('joins an array message and passes a raw string response through', () => {
    expect(
      localizeError('en', 400, {
        message: ['a is bad', 'b is bad'],
        error: 'Bad Request',
      }).message,
    ).toBe('a is bad; b is bad');
    expect(localizeError('en', 400, 'raw text')).toEqual({
      code: 'BAD_REQUEST',
      message: 'raw text',
    });
  });

  it('never leaks 5xx text without a code', () => {
    expect(
      localizeError('en', 500, { message: 'db password wrong', error: 'x' }),
    ).toEqual({ code: 'INTERNAL', message: msg('en', 'INTERNAL') });
    expect(localizeError('ar', 503, 'redis down').message).toBe(
      msg('ar', 'SERVICE_UNAVAILABLE'),
    );
    expect(localizeError('en', 502, 'bad gateway')).toEqual({
      code: 'HTTP_502',
      message: msg('en', 'INTERNAL'),
    });
  });

  it('translates a coded 5xx body', () => {
    expect(localizeError('en', 503, coded('SERVICE_UNAVAILABLE')).message).toBe(
      msg('en', 'SERVICE_UNAVAILABLE'),
    );
  });

  it('handles unknown statuses and codes', () => {
    expect(localizeError('en', 418, undefined)).toEqual({
      code: 'HTTP_418',
      message: msg('en', 'ERROR'),
    });
    expect(
      localizeError('en', 400, { code: 'NOT_A_CODE', message: 'custom' }),
    ).toEqual({ code: 'NOT_A_CODE', message: 'custom' });
    expect(localizeError('en', 400, { code: 'NOT_A_CODE' }).message).toBe(
      msg('en', 'ERROR'),
    );
    expect(localizeError('en', 409, { code: 'NOT_FOUND' }).message).toBe(
      msg('en', 'NOT_FOUND'),
    );
  });

  it('uses the first known detail code as the VALIDATION message', () => {
    const r = localizeError(
      'ar-EG',
      400,
      coded('VALIDATION', undefined, {
        details: ['email must be an email', 'PASSWORD_TOO_SHORT'],
      }),
    );
    expect(r.message).toBe(msg('ar-EG', 'PASSWORD_TOO_SHORT'));
    expect(r.details).toEqual([
      'email must be an email',
      msg('ar-EG', 'PASSWORD_TOO_SHORT'),
    ]);
  });

  it('keeps the VALIDATION message when no detail is a code', () => {
    const r = localizeError(
      'en',
      400,
      coded('VALIDATION', undefined, { details: ['x must be a string'] }),
    );
    expect(r.message).toBe(msg('en', 'VALIDATION'));
    expect(r.details).toEqual(['x must be a string']);
  });

  it('translates detail codes but not the message for other codes', () => {
    const r = localizeError(
      'en',
      400,
      coded('BAD_REQUEST', undefined, { details: ['PASSWORD_TOO_SHORT'] }),
    );
    expect(r.message).toBe(msg('en', 'BAD_REQUEST'));
    expect(r.details).toEqual([msg('en', 'PASSWORD_TOO_SHORT')]);
  });

  it('keeps errors arrays and drops malformed params, details and errors', () => {
    expect(
      localizeError('en', 400, {
        code: 'INVALID_DOCUMENT',
        params: { nested: { a: 1 } },
        details: 'not an array',
        errors: ['items[0]: bad'],
      }),
    ).toEqual({
      code: 'INVALID_DOCUMENT',
      message: msg('en', 'INVALID_DOCUMENT'),
      errors: ['items[0]: bad'],
    });
    const r = localizeError('en', 400, {
      code: 'BAD_REQUEST',
      errors: { a: 1 },
      details: [1, 'x'],
    });
    expect(r).not.toHaveProperty('errors');
    expect(r.details).toEqual(['1', 'x']);
  });
});
