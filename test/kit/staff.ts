import type { TestingModuleBuilder } from '@nestjs/testing';
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type KeyLike,
} from 'jose';
import { ArchitectoAdminVerifier } from '../../src/admin/staff/architecto-admin.verifier';

export const ARCHITECTO_TEST_ISSUER = 'https://architecto.test';

/**
 * Stands in for Architecto: a key pair whose public half Lamma trusts, and a
 * signer for the tokens Architecto's POST /api/admin/lamma/token hands out.
 */
export interface FakeArchitecto {
  /** Provider override for createTestApp({ overrides }). */
  overrides(builder: TestingModuleBuilder): TestingModuleBuilder;
  token(
    sub: string,
    claims?: Record<string, unknown>,
    opts?: { aud?: string; iss?: string; key?: KeyLike },
  ): Promise<string>;
  /** A key Lamma does not trust. */
  strangerKey: KeyLike;
}

export async function fakeArchitecto(): Promise<FakeArchitecto> {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'RS256' };
  const keys = createLocalJWKSet({ keys: [jwk] });
  const strangerKey = (await generateKeyPair('RS256')).privateKey;
  const verifier = new ArchitectoAdminVerifier(
    { get: () => ARCHITECTO_TEST_ISSUER } as never,
    keys,
  );
  return {
    strangerKey,
    overrides: (builder) =>
      builder.overrideProvider(ArchitectoAdminVerifier).useValue(verifier),
    token: (sub, claims = {}, opts = {}) =>
      new SignJWT({
        email: `${sub}@architecto.test`,
        name: `Architecto ${sub}`,
        typ: 'lamma_admin',
        ...claims,
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'test' })
        .setSubject(sub)
        .setIssuer(opts.iss ?? ARCHITECTO_TEST_ISSUER)
        .setAudience(opts.aud ?? 'lamma-admin')
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(opts.key ?? privateKey),
  };
}
