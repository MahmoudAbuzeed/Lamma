import { UnauthorizedException } from '@nestjs/common';
import { coded } from '../../../src/i18n';

/**
 * Fake Google and Apple verifiers. A test mints a token with `fakeIdToken`;
 * anything else is rejected the way the real verifiers reject a bad token.
 */
export function fakeIdToken(p: {
  sub: string;
  email: string;
  name?: string;
  emailVerified?: boolean;
}): string {
  return `fake.${Buffer.from(JSON.stringify(p)).toString('base64url')}`;
}

function decode(token: string) {
  if (!token.startsWith('fake.')) return null;
  try {
    return JSON.parse(Buffer.from(token.slice(5), 'base64url').toString()) as {
      sub: string;
      email: string;
      name?: string;
      emailVerified?: boolean;
    };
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
      email: p.email,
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
      email: p.email,
      name: (fullName ?? '').trim(),
      appleId: p.sub,
    });
  }
}
