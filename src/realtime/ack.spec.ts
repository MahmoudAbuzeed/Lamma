import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { fail, fromError } from './ack';
import { coded } from '../i18n';

describe('socket acks', () => {
  it('fail renders the code in the socket locale', () => {
    expect(fail('en', 'NOT_HOST')).toEqual({
      ok: false,
      error: { code: 'NOT_HOST', message: 'Host only.' },
    });
    expect(fail(undefined, 'RATE_LIMITED').error.message).toMatch(/[؀-ۿ]/);
    expect(
      fail('ar', 'BAD_REQUEST', undefined, { details: ['roomId required'] })
        .error.details,
    ).toEqual(['roomId required']);
  });

  it('fromError localizes coded exceptions and falls back by status', () => {
    const ack = fromError(new ForbiddenException(coded('NOT_HOST')), 'ar');
    expect(ack).toEqual({
      ok: false,
      error: { code: 'NOT_HOST', message: 'المضيف فقط من يمكنه ذلك.' },
    });
    const nf = fromError(new NotFoundException(), 'en');
    expect(nf.ok).toBe(false);
    expect(nf.ok === false && nf.error).toEqual({
      code: 'NOT_FOUND',
      message: 'Not found.',
    });
  });

  it('fromError hides non-HTTP errors behind ERROR', () => {
    const ack = fromError(new Error('redis down'), 'en');
    expect(ack.ok === false && ack.error.code).toBe('ERROR');
    expect(JSON.stringify(ack)).not.toContain('redis');
  });
});
