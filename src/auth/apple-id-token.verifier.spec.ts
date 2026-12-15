import { HttpException, Logger } from '@nestjs/common';
import { AppleIdTokenVerifier } from './apple-id-token.verifier';
import { makeConfig } from '../../test/kit/mocks';

const jwtVerify = jest.fn();
const createRemoteJWKSet = jest.fn((url: URL) => ({ url: url.toString() }));

jest.mock('jose', () => ({
  jwtVerify: (...args: unknown[]) => jwtVerify(...args),
  createRemoteJWKSet: (url: URL) => createRemoteJWKSet(url),
}));

const make = (env: Record<string, string> = { APPLE_CLIENT_ID: 'web.id' }) =>
  new AppleIdTokenVerifier(makeConfig(env) as any);

async function code(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException)
      return {
        status: e.getStatus(),
        code: (e.getResponse() as { code: string }).code,
      };
    throw e;
  }
  throw new Error('expected a rejection');
}

describe('AppleIdTokenVerifier', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    jwtVerify.mockReset();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => warn.mockRestore());

  it('uses Apple’s published key set', () => {
    make();
    expect(createRemoteJWKSet).toHaveBeenCalledWith(
      new URL('https://appleid.apple.com/auth/keys'),
    );
  });

  it('returns the profile, trimming the name from the first authorization', async () => {
    jwtVerify.mockResolvedValue({
      payload: {
        sub: 'apple-1',
        email: 'a@privaterelay.appleid.com',
        aud: 'web.id',
      },
    });
    await expect(make().verify('tok', '  Omar  ')).resolves.toEqual({
      email: 'a@privaterelay.appleid.com',
      name: 'Omar',
      appleId: 'apple-1',
      clientId: 'web.id',
      nonce: null,
    });
  });

  it('names the app the token was made for, among those configured', async () => {
    const v = make({
      APPLE_CLIENT_ID: 'web.id',
      APPLE_BUNDLE_ID: 'app.lamma.lamma, app.lamma.partner',
    });
    jwtVerify.mockResolvedValue({
      payload: { sub: 's', aud: 'app.lamma.partner' },
    });
    expect((await v.verify('tok')).clientId).toBe('app.lamma.partner');
    jwtVerify.mockResolvedValue({
      payload: { sub: 's', aud: ['other.app', 'app.lamma.lamma'] },
    });
    expect((await v.verify('tok')).clientId).toBe('app.lamma.lamma');
  });

  it.each([
    ['the nonce Apple signed in', 'n0nce', 'n0nce'],
    ['none when the app gave Apple none', undefined, null],
    ['none for an empty one', '', null],
    ['none for one that is not a string', 7, null],
  ])('returns %s', async (_label, nonce, expected) => {
    jwtVerify.mockResolvedValue({ payload: { sub: 's', nonce } });
    expect((await make().verify('tok')).nonce).toBe(expected);
  });

  it('accepts a token with no email: the sub is who the user is', async () => {
    jwtVerify.mockResolvedValue({ payload: { sub: 'apple-1' } });
    await expect(make().verify('tok')).resolves.toMatchObject({
      appleId: 'apple-1',
      email: '',
    });
  });

  it('checks issuer and every configured audience', async () => {
    jwtVerify.mockResolvedValue({ payload: { sub: 's', email: 'e@x.y' } });
    const v = make({ APPLE_CLIENT_ID: 'web.id', APPLE_BUNDLE_ID: 'app.id' });
    await v.verify('tok');
    expect(jwtVerify).toHaveBeenCalledWith(
      'tok',
      expect.objectContaining({ url: 'https://appleid.apple.com/auth/keys' }),
      { issuer: 'https://appleid.apple.com', audience: ['web.id', 'app.id'] },
    );
  });

  it('accepts each app of a comma-separated bundle id list', async () => {
    jwtVerify.mockResolvedValue({ payload: { sub: 's', email: 'e@x.y' } });
    await make({
      APPLE_BUNDLE_ID: 'app.lamma.lamma, app.lamma.partner',
    }).verify('tok');
    expect(jwtVerify).toHaveBeenLastCalledWith('tok', expect.anything(), {
      issuer: 'https://appleid.apple.com',
      audience: ['app.lamma.lamma', 'app.lamma.partner'],
    });
  });

  it('gives an empty name when Apple sends none', async () => {
    jwtVerify.mockResolvedValue({ payload: { sub: 's', email: 'e@x.y' } });
    expect((await make().verify('tok')).name).toBe('');
  });

  it('refuses when no client id is configured, without calling Apple', async () => {
    expect(await code(make({}).verify('tok'))).toEqual({
      status: 401,
      code: 'APPLE_NOT_CONFIGURED',
    });
    expect(jwtVerify).not.toHaveBeenCalled();
  });

  it('maps a failed signature/claim check to APPLE_TOKEN_INVALID', async () => {
    jwtVerify.mockRejectedValue(new Error('JWSSignatureVerificationFailed'));
    expect(await code(make().verify('tok'))).toEqual({
      status: 401,
      code: 'APPLE_TOKEN_INVALID',
    });
  });

  it('logs why a token was refused and the app it names, never the token', async () => {
    const claims = Buffer.from(
      JSON.stringify({ aud: 'app.other.build', sub: 'secret-sub' }),
    ).toString('base64url');
    const token = `h.${claims}.signature`;
    jwtVerify.mockRejectedValue(
      Object.assign(new Error('unexpected "aud" claim value'), {
        code: 'ERR_JWT_CLAIM_VALIDATION_FAILED',
      }),
    );
    await code(make().verify(token));
    expect(warn).toHaveBeenCalledWith(
      'Apple identity token refused: ERR_JWT_CLAIM_VALIDATION_FAILED (aud app.other.build)',
    );
    jwtVerify.mockRejectedValue(new Error(`bad ${token}`));
    await code(make().verify('not-a-jwt'));
    expect(warn).toHaveBeenLastCalledWith(
      'Apple identity token refused: unknown (aud -)',
    );
  });

  it.each([
    ['no sub', { email: 'e@x.y' }],
    ['an empty sub', { sub: '', email: 'e@x.y' }],
    ['a non-string sub', { sub: 5, email: 'e@x.y' }],
  ])('rejects a token with %s', async (_label, payload) => {
    jwtVerify.mockResolvedValue({ payload });
    expect((await code(make().verify('tok'))).code).toBe('APPLE_TOKEN_INVALID');
  });

  it.each([false, 'false'])(
    'rejects email_verified=%p',
    async (email_verified) => {
      jwtVerify.mockResolvedValue({
        payload: { sub: 's', email: 'e@x.y', email_verified },
      });
      expect((await code(make().verify('tok'))).code).toBe(
        'APPLE_EMAIL_UNVERIFIED',
      );
    },
  );

  it.each([true, 'true', undefined])(
    'accepts email_verified=%p',
    async (email_verified) => {
      jwtVerify.mockResolvedValue({
        payload: { sub: 's', email: 'e@x.y', email_verified },
      });
      await expect(make().verify('tok')).resolves.toHaveProperty(
        'appleId',
        's',
      );
    },
  );
});
