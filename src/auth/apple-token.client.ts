import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SignJWT, decodeJwt, importPKCS8, type KeyLike } from 'jose';
import { decodePem } from './jwt-keys.util';

const APPLE = 'https://appleid.apple.com';
const TIMEOUT_MS = 6_000;
/** Apple accepts up to six months; a secret is made for one request. */
const CLIENT_SECRET_TTL = '5m';

export type AppleExchange =
  | { ok: true; refreshToken: string; appleId: string }
  // refused: Apple says the code is wrong, used, older than five minutes or
  // made for another app. unavailable: no answer, or one that blames us.
  | { ok: false; reason: 'refused' | 'unavailable' };

/** Apple's `error` field, kept only when it looks like one of its codes. */
function errorOf(body: Record<string, unknown>): string {
  return typeof body.error === 'string' && /^[a-z_]{1,40}$/.test(body.error)
    ? body.error
    : 'unknown';
}

function subOf(idToken: unknown): string {
  if (typeof idToken !== 'string') return '';
  try {
    // Read, not verified: it came from Apple's token endpoint over TLS.
    const { sub } = decodeJwt(idToken);
    return typeof sub === 'string' ? sub : '';
  } catch {
    return '';
  }
}

/**
 * Apple's token and revoke endpoints, called as the app (the client id is its
 * bundle id) with a client secret signed by the team's Sign in with Apple key
 * (APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY: the .p8, as it is or
 * base64). Without all three nothing is called and `configured` is false.
 * Codes and tokens never reach a log.
 */
@Injectable()
export class AppleTokenClient implements OnModuleInit {
  private readonly logger = new Logger(AppleTokenClient.name);
  private readonly teamId: string;
  private readonly keyId: string;
  private readonly privateKey: string;
  private key: KeyLike | null = null;

  constructor(config: ConfigService) {
    this.teamId = (config.get<string>('APPLE_TEAM_ID') || '').trim();
    this.keyId = (config.get<string>('APPLE_KEY_ID') || '').trim();
    this.privateKey = (config.get<string>('APPLE_PRIVATE_KEY') || '').trim();
  }

  async onModuleInit(): Promise<void> {
    if (!this.teamId || !this.keyId || !this.privateKey) return;
    try {
      this.key = await importPKCS8(
        decodePem(this.privateKey, 'APPLE_PRIVATE_KEY').replace(/\\n/g, '\n'),
        'ES256',
      );
    } catch {
      this.logger.error(
        'APPLE_PRIVATE_KEY is not a .p8 key: Apple codes are not exchanged and accounts are deleted without revoking Apple’s token',
      );
    }
  }

  get configured(): boolean {
    return this.key !== null;
  }

  /** Trades a sign-in's authorization code for the refresh token. */
  async exchange(code: string, clientId: string): Promise<AppleExchange> {
    const res = await this.post('token', clientId, {
      grant_type: 'authorization_code',
      code,
    });
    if (!res) return { ok: false, reason: 'unavailable' };
    if (res.status === 200) {
      const refreshToken =
        typeof res.body.refresh_token === 'string'
          ? res.body.refresh_token
          : '';
      const appleId = subOf(res.body.id_token);
      if (refreshToken && appleId) return { ok: true, refreshToken, appleId };
      this.logger.error('Apple’s token answer names no refresh token or user');
      return { ok: false, reason: 'unavailable' };
    }
    const error = errorOf(res.body);
    if (res.status === 400 && error === 'invalid_grant') {
      return { ok: false, reason: 'refused' };
    }
    this.logger.error(`Apple refused a code exchange: ${res.status} ${error}`);
    return { ok: false, reason: 'unavailable' };
  }

  /**
   * Ends the user's Sign in with Apple for the app. True once Apple has
   * confirmed; false means it is worth trying again later.
   */
  async revoke(refreshToken: string, clientId: string): Promise<boolean> {
    const res = await this.post('revoke', clientId, {
      token: refreshToken,
      token_type_hint: 'refresh_token',
    });
    if (res?.status === 200) return true;
    if (res) {
      this.logger.error(
        `Apple refused a revocation: ${res.status} ${errorOf(res.body)}`,
      );
    }
    return false;
  }

  private clientSecret(clientId: string, key: KeyLike): Promise<string> {
    return new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: this.keyId })
      .setIssuer(this.teamId)
      .setIssuedAt()
      .setExpirationTime(CLIENT_SECRET_TTL)
      .setAudience(APPLE)
      .setSubject(clientId)
      .sign(key);
  }

  private async post(
    path: 'token' | 'revoke',
    clientId: string,
    fields: Record<string, string>,
  ): Promise<{ status: number; body: Record<string, unknown> } | null> {
    if (!this.key) return null;
    try {
      const res = await fetch(`${APPLE}/auth/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: await this.clientSecret(clientId, this.key),
          ...fields,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const text = await res.text();
      let body: Record<string, unknown> = {};
      try {
        const parsed: unknown = text ? JSON.parse(text) : {};
        if (parsed && typeof parsed === 'object')
          body = parsed as Record<string, unknown>;
      } catch {
        // Not JSON: the status alone decides.
      }
      return { status: res.status, body };
    } catch (err) {
      this.logger.warn(
        `Apple ${path} did not answer: ${err instanceof Error ? err.name : 'error'}`,
      );
      return null;
    }
  }
}
