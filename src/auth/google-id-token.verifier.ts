import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OAuth2Client, TokenPayload } from 'google-auth-library';
import { coded } from '../i18n';

export interface GoogleIdTokenProfile {
  email: string;
  name: string;
  googleId: string;
}

const CLIENT_ID = /^[\w.-]{1,128}$/;

/**
 * Why google-auth-library refused a token, cut where its message goes on to
 * print the token or its claims.
 */
export function refusalReason(err: unknown): string {
  const message = err instanceof Error ? err.message : '';
  return message.split(/[:[{]/)[0].trim().slice(0, 120) || 'unknown';
}

/**
 * The OAuth clients a token names, read without verifying it: `aud` is the
 * client the app asked a token for, `azp` the client of the app that got it
 * (on Android, the one registered for its package and signing certificate).
 * Client ids are public, and they tell a build made with other ids apart.
 */
export function namedClients(idToken: string): { aud?: string; azp?: string } {
  const id = (value: unknown) =>
    typeof value === 'string' && CLIENT_ID.test(value) ? value : undefined;
  try {
    const claims = JSON.parse(
      Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { aud?: unknown; azp?: unknown };
    return { aud: id(claims.aud), azp: id(claims.azp) };
  } catch {
    return {};
  }
}

// Verifies ID tokens minted by the native Google Sign-In SDKs against
// Google's own keys. An iOS token names the iOS client id, also when the
// app passes a serverClientId; an Android token names that serverClientId,
// the web client, whatever the app's package. Every configured id is accepted.
@Injectable()
export class GoogleIdTokenVerifier {
  private readonly logger = new Logger(GoogleIdTokenVerifier.name);
  private readonly client = new OAuth2Client();
  private readonly audiences: string[];

  constructor(configService: ConfigService) {
    this.audiences = [
      configService.get<string>('GOOGLE_CLIENT_ID', ''),
      configService.get<string>('GOOGLE_IOS_CLIENT_ID', ''),
      configService.get<string>('GOOGLE_ANDROID_CLIENT_ID', ''),
    ].filter(Boolean);
  }

  async verify(idToken: string): Promise<GoogleIdTokenProfile> {
    if (this.audiences.length === 0) {
      throw new UnauthorizedException(coded('GOOGLE_NOT_CONFIGURED'));
    }

    let payload: TokenPayload | undefined;
    try {
      const ticket = await this.client.verifyIdToken({
        idToken,
        audience: this.audiences,
      });
      payload = ticket.getPayload();
    } catch (err) {
      const { aud, azp } = namedClients(idToken);
      this.logger.warn(
        `Google ID token refused: ${refusalReason(err)} (aud ${aud ?? '-'}, azp ${azp ?? '-'})`,
      );
      throw new UnauthorizedException(coded('GOOGLE_TOKEN_INVALID'));
    }

    if (!payload?.sub || !payload.email) {
      throw new UnauthorizedException(coded('GOOGLE_TOKEN_INVALID'));
    }
    if (payload.email_verified !== true) {
      throw new UnauthorizedException(coded('GOOGLE_EMAIL_UNVERIFIED'));
    }

    return {
      email: payload.email,
      name: payload.name ?? '',
      googleId: payload.sub,
    };
  }
}
