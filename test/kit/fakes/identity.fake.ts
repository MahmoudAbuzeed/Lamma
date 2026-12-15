import { UnauthorizedException } from '@nestjs/common';
import { coded } from '../../../src/i18n';
import type { AppleExchange } from '../../../src/auth/apple-token.client';

interface FakeIdentity {
  sub: string;
  /** Left out: a token that names no email, as Apple may send a known user. */
  email?: string;
  name?: string;
  emailVerified?: boolean;
  /** Apple only: the nonce the app gave Apple, from `POST apple/challenge`. */
  nonce?: string;
}

/**
 * Fake Google and Apple verifiers. A test mints a token with `fakeIdToken`;
 * anything else is rejected the way the real verifiers reject a bad token.
 */
export function fakeIdToken(p: FakeIdentity): string {
  return `fake.${Buffer.from(JSON.stringify(p)).toString('base64url')}`;
}

function decode(token: string) {
  if (!token.startsWith('fake.')) return null;
  try {
    return JSON.parse(
      Buffer.from(token.slice(5), 'base64url').toString(),
    ) as FakeIdentity;
  } catch {
    return null;
  }
}

export class FakeGoogleVerifier {
  verify(idToken: string) {
    const p = decode(idToken);
    if (!p) throw new UnauthorizedException(coded('GOOGLE_TOKEN_INVALID'));
    if (p.emailVerified === false)
      throw new UnauthorizedException(coded('GOOGLE_EMAIL_UNVERIFIED'));
    return Promise.resolve({
      email: p.email ?? '',
      name: p.name ?? '',
      googleId: p.sub,
    });
  }
}

export class FakeAppleVerifier {
  verify(identityToken: string, fullName?: string) {
    const p = decode(identityToken);
    if (!p) throw new UnauthorizedException(coded('APPLE_TOKEN_INVALID'));
    if (p.emailVerified === false)
      throw new UnauthorizedException(coded('APPLE_EMAIL_UNVERIFIED'));
    return Promise.resolve({
      email: p.email ?? '',
      name: (fullName ?? '').trim(),
      appleId: p.sub,
      clientId: FAKE_APPLE_CLIENT_ID,
      nonce: p.nonce ?? null,
    });
  }
}

/** The app every fake Apple token is made for (`APPLE_CLIENT_ID` of the test env). */
export const FAKE_APPLE_CLIENT_ID = 'test.apple.client';

/** An authorization code Apple's fake accepts once, for the Apple user `sub`. */
export function fakeAppleCode(sub: string): string {
  return `fake-code.${Buffer.from(sub).toString('base64url')}.${++codes}`;
}
let codes = 0;

/**
 * Apple's token and revoke endpoints. A code from `fakeAppleCode` is accepted
 * once and anything else is refused, as Apple does; `down` acts out an outage.
 */
export class FakeAppleTokenClient {
  readonly configured = true;
  down = false;
  /** Every revocation Apple confirmed, in order. */
  readonly revoked: Array<{ refreshToken: string; clientId: string }> = [];
  private readonly used = new Set<string>();

  exchange(code: string, _clientId: string): Promise<AppleExchange> {
    if (this.down) return Promise.resolve({ ok: false, reason: 'unavailable' });
    const [prefix, sub] = code.split('.');
    if (prefix !== 'fake-code' || !sub || this.used.has(code)) {
      return Promise.resolve({ ok: false, reason: 'refused' });
    }
    this.used.add(code);
    const appleId = Buffer.from(sub, 'base64url').toString();
    return Promise.resolve({
      ok: true,
      refreshToken: `fake-refresh.${appleId}.${this.used.size}`,
      appleId,
    });
  }

  revoke(refreshToken: string, clientId: string): Promise<boolean> {
    if (this.down) return Promise.resolve(false);
    this.revoked.push({ refreshToken, clientId });
    return Promise.resolve(true);
  }

  /** The tokens revoked for one Apple user. */
  revokedFor(appleId: string): string[] {
    return this.revoked
      .map((r) => r.refreshToken)
      .filter((token) => token.startsWith(`fake-refresh.${appleId}.`));
  }
}
