import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { coded } from '../i18n';

export interface AppleIdTokenProfile {
  email: string;
  name: string;
  appleId: string;
}

// Verifies identity tokens minted by Sign in with Apple on the native iOS SDK.
// Apple signs with RS256 keys published at its JWKS endpoint; the token's
// audience is the app's bundle id (client id). Mirrors GoogleIdTokenVerifier.
@Injectable()
export class AppleIdTokenVerifier {
  private readonly jwks = createRemoteJWKSet(
    new URL('https://appleid.apple.com/auth/keys'),
  );
  private readonly issuer = 'https://appleid.apple.com';
  private readonly audiences: string[];

  constructor(configService: ConfigService) {
    // APPLE_BUNDLE_ID may list several apps (the link host claims links for each).
    this.audiences = [
      configService.get<string>('APPLE_CLIENT_ID') || '',
      ...(configService.get<string>('APPLE_BUNDLE_ID') || '').split(','),
    ]
      .map((id) => id.trim())
      .filter(Boolean);
  }

  async verify(
    identityToken: string,
    fullName?: string,
  ): Promise<AppleIdTokenProfile> {
    if (this.audiences.length === 0) {
      throw new UnauthorizedException(coded('APPLE_NOT_CONFIGURED'));
    }

    let payload: Record<string, unknown>;
    try {
      const result = await jwtVerify(identityToken, this.jwks, {
        issuer: this.issuer,
        audience: this.audiences,
      });
      payload = result.payload;
    } catch {
      throw new UnauthorizedException(coded('APPLE_TOKEN_INVALID'));
    }

    const appleId = typeof payload.sub === 'string' ? payload.sub : '';
    const email = typeof payload.email === 'string' ? payload.email : '';
    if (!appleId || !email) {
      throw new UnauthorizedException(coded('APPLE_TOKEN_INVALID'));
    }
    // Apple emails are inherently verified; only reject an explicit negative.
    // (email_verified may arrive as a boolean or the string "false".)
    const verified = payload.email_verified;
    if (verified === false || verified === 'false') {
      throw new UnauthorizedException(coded('APPLE_EMAIL_UNVERIFIED'));
    }

    return {
      email,
      name: (fullName ?? '').trim(),
      appleId,
    };
  }
}
