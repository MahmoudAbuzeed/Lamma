import { Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import { RedisService } from '../redis/redis.service';

/** Long enough for Face ID, a password and a two-factor code on a slow day. */
export const APPLE_CHALLENGE_TTL_SECONDS = 600;

const key = (challengeId: string) => `apple:challenge:${challengeId}`;

/**
 * Sign in with Apple challenges. The app hands the nonce to Apple, which
 * signs it into the identity token; the id comes back only from the app that
 * asked. A challenge is read once and gone, so a token made for it signs in
 * once, and a token taken from somewhere else finds no challenge to match.
 */
@Injectable()
export class AppleChallengeStore {
  constructor(private redis: RedisService) {}

  async issue(): Promise<{ challengeId: string; nonce: string }> {
    const challengeId = crypto.randomUUID();
    const nonce = crypto.randomBytes(32).toString('base64url');
    await this.redis.client.set(
      key(challengeId),
      nonce,
      'EX',
      APPLE_CHALLENGE_TTL_SECONDS,
    );
    return { challengeId, nonce };
  }

  /** The nonce of a challenge nobody has used yet; null for any other id. */
  consume(challengeId: string): Promise<string | null> {
    return this.redis.client.getdel(key(challengeId));
  }
}
