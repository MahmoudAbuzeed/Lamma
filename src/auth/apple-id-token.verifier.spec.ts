import { HttpException } from '@nestjs/common';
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
  beforeEach(() => jwtVerify.mockReset());

  it('uses Apple’s published key set', () => {
    make();
    expect(createRemoteJWKSet).toHaveBeenCalledWith(
      new URL('https://appleid.apple.com/auth/keys'),
    );
  });

  it('returns the profile, trimming the name from the first authorization', async () => {
    jwtVerify.mockResolvedValue({
      payload: { sub: 'apple-1', email: 'a@privaterelay.appleid.com' },
    });
    await expect(make().verify('tok', '  Omar  ')).resolves.toEqual({
      email: 'a@privaterelay.appleid.com',
      name: 'Omar',
      appleId: 'apple-1',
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

  it.each([
    ['no sub', { email: 'e@x.y' }],
    ['no email', { sub: 's' }],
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
