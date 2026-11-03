import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OAuth2Client, TokenPayload } from 'google-auth-library';
import { coded } from '../i18n';

export interface GoogleIdTokenProfile {
  email: string;
  name: string;
  googleId: string;
}

// Verifies ID tokens minted by the native Google Sign-In SDKs (mobile).
// The web flow keeps its redirect strategy (google.strategy.ts); mobile
// clients send the ID token directly, so the token's audience is one of
// the platform client ids rather than the web client id.
@Injectable()
export class GoogleIdTokenVerifier {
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
    } catch {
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
