import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { coded } from '../i18n';
import { namedClients } from './google-id-token.verifier';

export interface AppleIdTokenProfile {
  /** Empty when the token names none; Apple's `sub` is who the user is. */
  email: string;
  name: string;
  appleId: string;
  /**
   * The app the token was made for (its `aud`): the client id the
   * authorization code of the same sign-in is exchanged under.
   */
  clientId: string;
  /** The `nonce` Apple signed in, when the app gave it one. */
  nonce: string | null;
}

/** jose's error code (`ERR_JWT_EXPIRED`, …), which says nothing of the token. */
function refusalCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z_]{1,60}$/.test(code)
    ? code
    : 'unknown';
}

// Verifies identity tokens minted by Sign in with Apple on the native iOS SDK.
// Apple signs with RS256 keys published at its JWKS endpoint; the token's
// audience is the app's bundle id (client id). Mirrors GoogleIdTokenVerifier.
@Injectable()
export class AppleIdTokenVerifier {
  private readonly logger = new Logger(AppleIdTokenVerifier.name);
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
    } catch (err) {
      // Bundle ids are public, and the one a refused token names tells a
      // build signed for another app apart from a bad token.
      this.logger.warn(
        `Apple identity token refused: ${refusalCode(err)} (aud ${namedClients(identityToken).aud ?? '-'})`,
      );
      throw new UnauthorizedException(coded('APPLE_TOKEN_INVALID'));
    }

    const appleId = typeof payload.sub === 'string' ? payload.sub : '';
    if (!appleId) {
      throw new UnauthorizedException(coded('APPLE_TOKEN_INVALID'));
    }
    // Apple emails are inherently verified; only reject an explicit negative.
    // (email_verified may arrive as a boolean or the string "false".)
    const verified = payload.email_verified;
    if (verified === false || verified === 'false') {
      throw new UnauthorizedException(coded('APPLE_EMAIL_UNVERIFIED'));
    }

    const named = [payload.aud].flat();
    return {
      email: typeof payload.email === 'string' ? payload.email : '',
      name: (fullName ?? '').trim(),
      appleId,
      clientId:
        this.audiences.find((id) => named.includes(id)) ?? this.audiences[0],
      nonce:
        typeof payload.nonce === 'string' && payload.nonce
          ? payload.nonce
          : null,
    };
  }
}
