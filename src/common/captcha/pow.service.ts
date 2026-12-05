import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { FeatureFlagService } from '../../feature-flag/feature-flag.service';

/**
 * Self-hosted proof-of-work signup challenge (SHA-256, the classic Altcha
 * mechanism) — the anti-script defense that needs NO third-party service and NO
 * SMS/payment. The client must brute-force a hidden number whose SHA-256 matches
 * a server-issued challenge; solving costs CPU, so a *single* real signup is
 * instant-ish while *mass* automated registration becomes slow and expensive.
 *
 * Stateless & tamper-proof: the challenge is HMAC-signed with a server secret and
 * carries its own short expiry, so we don't store issued challenges. Active only
 * when the `signup_pow` flag is on AND SIGNUP_POW_HMAC_SECRET is set (fail-open /
 * no-op otherwise, so dev and un-provisioned envs aren't blocked).
 */
export interface PowChallenge {
  algorithm: 'SHA-256';
  challenge: string;
  salt: string;
  maxnumber: number;
  signature: string;
}

const CHALLENGE_TTL_MS = 2 * 60 * 1000; // 2 minutes

// The salt exactly as `createChallenge` writes it. The hash covers
// `salt + number`, so a salt of any other length could take digits from the
// number and carry a later expiry under the same hash and signature.
const SALT_FORMAT = /^[0-9a-f]{24}\.\d{13}$/;

interface PowSolution {
  algorithm?: string;
  challenge?: string;
  number?: number;
  salt?: string;
  signature?: string;
}

function readSolution(solution: string | undefined): PowSolution | null {
  if (!solution) return null;
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(solution, 'base64').toString('utf8'),
    );
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

@Injectable()
export class PowService {
  constructor(
    private readonly config: ConfigService,
    private readonly flags: FeatureFlagService,
  ) {}

  /** Whether PoW is active (flag on + secret configured). */
  isEnabled(): boolean {
    return this.flags.isEnabled('signup_pow') && !!this.getSecret();
  }

  private getSecret(): string | undefined {
    return this.config.get<string>('SIGNUP_POW_HMAC_SECRET') || undefined;
  }

  private difficulty(): number {
    // Median iterations ≈ maxnumber / 2. 50k keeps a single solve well under ~1s
    // while making thousands of solves painful for a bot.
    return Number(this.config.get('SIGNUP_POW_DIFFICULTY')) || 50000;
  }

  private sha256(input: string): string {
    return crypto.createHash('sha256').update(input).digest('hex');
  }

  private hmac(input: string, secret: string): string {
    return crypto.createHmac('sha256', secret).update(input).digest('hex');
  }

  /** Issue a fresh challenge, or null when PoW is inactive. */
  createChallenge(): PowChallenge | null {
    const secret = this.getSecret();
    if (!secret || !this.flags.isEnabled('signup_pow')) return null;

    const maxnumber = this.difficulty();
    const secretNumber = crypto.randomInt(0, maxnumber + 1);
    const salt = `${crypto.randomBytes(12).toString('hex')}.${Date.now() + CHALLENGE_TTL_MS}`;
    const challenge = this.sha256(salt + secretNumber);
    const signature = this.hmac(challenge, secret);
    return { algorithm: 'SHA-256', challenge, salt, maxnumber, signature };
  }

  /**
   * Verify a base64-encoded solution payload produced by the client. Returns true
   * when PoW is inactive (fail-open). Checks the hash, our HMAC signature
   * (timing-safe), and the embedded expiry. Replay within the 2-minute window is
   * bounded by the per-IP signup velocity limit, so no server-side nonce store is
   * needed.
   */
  verify(solution: string | undefined): boolean {
    if (!this.isEnabled()) return true;
    const secret = this.getSecret();
    if (!secret) return true;
    const payload = readSolution(solution);
    if (!payload) return false;

    const { algorithm, challenge, number, salt, signature } = payload;
    if (algorithm !== 'SHA-256') return false;
    if (typeof number !== 'number' || !challenge || !salt || !signature) {
      return false;
    }
    if (typeof salt !== 'string' || !SALT_FORMAT.test(salt)) return false;
    if (!Number.isSafeInteger(number) || number < 0) return false;

    // Expiry embedded in the salt (`<hex>.<expiresMs>`).
    const expires = Number(salt.split('.')[1]);
    if (!Number.isFinite(expires) || Date.now() > expires) return false;

    // The solution must actually hash to the challenge...
    if (this.sha256(salt + number) !== challenge) return false;

    // ...and the challenge must be one we signed (tamper-proof, timing-safe).
    const expected = this.hmac(challenge, secret);
    const a = Buffer.from(expected);
    const b = Buffer.from(String(signature));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  /**
   * What names the challenge behind a solution, for a caller that lets each
   * one be spent once. Null when proof of work is off. Only meaningful for a
   * solution `verify` accepted.
   */
  challengeId(solution: string | undefined): string | null {
    if (!this.isEnabled()) return null;
    const signature = readSolution(solution)?.signature;
    return typeof signature === 'string' && signature ? signature : null;
  }
}
