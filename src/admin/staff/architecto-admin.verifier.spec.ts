import { HttpException } from '@nestjs/common';
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWTVerifyGetKey,
  type KeyLike,
} from 'jose';
import {
  ArchitectoAdminVerifier,
  looksLikeStaffToken,
} from './architecto-admin.verifier';

const ISSUER = 'https://www.archeticto.com';

function configWith(issuer: string) {
  return {
    get: (key: string) => (key === 'ARCHITECTO_ISSUER' ? issuer : undefined),
  };
}

describe('ArchitectoAdminVerifier', () => {
  let privateKey: KeyLike;
  let keys: JWTVerifyGetKey;
  let otherKey: KeyLike;

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    const jwk = {
      ...(await exportJWK(pair.publicKey)),
      kid: 'k1',
      alg: 'RS256',
    };
    keys = createLocalJWKSet({ keys: [jwk] });
    otherKey = (await generateKeyPair('RS256')).privateKey;
  });

  function sign(
    claims: Record<string, unknown> = {},
    opts: {
      key?: KeyLike;
      aud?: string;
      iss?: string;
      exp?: string | number;
    } = {},
  ) {
    return new SignJWT({
      email: 'admin@archeticto.com',
      name: 'Admin',
      typ: 'lamma_admin',
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setSubject('arch-user-1')
      .setIssuer(opts.iss ?? ISSUER)
      .setAudience(opts.aud ?? 'lamma-admin')
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? '15m')
      .sign(opts.key ?? privateKey);
  }

  async function rejects(
    token: Promise<string>,
    verifier: ArchitectoAdminVerifier,
  ) {
    const err = await verifier.verify(await token).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(401);
  }

  it('accepts a Lamma admin token from Architecto', async () => {
    const verifier = new ArchitectoAdminVerifier(
      configWith(ISSUER) as never,
      keys,
    );
    await expect(verifier.verify(await sign())).resolves.toEqual({
      sub: 'arch-user-1',
      email: 'admin@archeticto.com',
      name: 'Admin',
    });
    expect(verifier.enabled).toBe(true);
  });

  it('names the admin by email when the token has no name', async () => {
    const verifier = new ArchitectoAdminVerifier(
      configWith(ISSUER) as never,
      keys,
    );
    const claims = await verifier.verify(await sign({ name: '  ' }));
    expect(claims.name).toBe('admin@archeticto.com');
  });

  it('refuses another audience, type, issuer, signer or an expired token', async () => {
    const verifier = new ArchitectoAdminVerifier(
      configWith(ISSUER) as never,
      keys,
    );
    await rejects(sign({}, { aud: 'someone-else' }), verifier);
    await rejects(sign({ typ: 'access' }), verifier);
    await rejects(sign({}, { iss: 'https://evil.example.com' }), verifier);
    await rejects(sign({}, { key: otherKey }), verifier);
    await rejects(
      sign({}, { exp: Math.floor(Date.now() / 1000) - 60 }),
      verifier,
    );
    await rejects(sign({ email: undefined }), verifier);
  });

  it('is off without a key set or an issuer', async () => {
    const noKeys = new ArchitectoAdminVerifier(
      configWith(ISSUER) as never,
      null,
    );
    expect(noKeys.enabled).toBe(false);
    await rejects(sign(), noKeys);
    const noIssuer = new ArchitectoAdminVerifier(configWith('') as never, keys);
    expect(noIssuer.enabled).toBe(false);
    await rejects(sign(), noIssuer);
  });

  it('spots a token meant for Lamma admin without verifying it', async () => {
    expect(looksLikeStaffToken(await sign())).toBe(true);
    expect(looksLikeStaffToken(await sign({ typ: undefined }))).toBe(true);
    expect(
      looksLikeStaffToken(await sign({ typ: 'access' }, { aud: 'lamma-app' })),
    ).toBe(false);
    expect(looksLikeStaffToken('not-a-jwt')).toBe(false);
  });
});
