import * as crypto from 'crypto';
import { normalizeEmail } from './normalize-email';

/**
 * One-way hashing for abuse-prevention identifiers (emails, IPs).
 *
 * We store hashes — never raw PII — for durable identity (the free-tier
 * entitlement tombstone survives account deletion) and for IP velocity. A
 * server-side pepper is mixed in so that even if the DB leaks, the hashes can't
 * be reversed by a dictionary/rainbow attack over the (small, guessable) email
 * space. This keeps the stored values true one-way pseudonyms, which is what
 * makes retaining them GDPR-defensible after a "right to be forgotten" delete.
 *
 * The pepper is read from IDENTITY_HASH_PEPPER (empty in dev → still
 * deterministic, just not leak-resistant; prod sets it via Secrets Manager).
 */
function pepper(): string {
  return process.env.IDENTITY_HASH_PEPPER ?? '';
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

/** Stable hash of the person behind an email (normalized + peppered). */
export function emailHash(email: string): string {
  return sha256Hex(`email:${normalizeEmail(email)}|${pepper()}`);
}

/** Stable hash of the person behind a phone number (E.164, peppered). */
export function phoneHash(e164: string): string {
  return sha256Hex(`phone:${e164}|${pepper()}`);
}

/** Stable hash of a sign-in provider's subject (Google's or Apple's `sub`). */
export function subjectHash(provider: 'google' | 'apple', sub: string): string {
  return sha256Hex(`${provider}:${sub}|${pepper()}`);
}

/**
 * What is stored in place of a sign-in code sent to a phone. Bound to the
 * number, so the same six digits sent to two numbers leave different digests.
 */
export function phoneCodeDigest(e164: string, code: string): string {
  return sha256Hex(`phone-code:${e164}:${code}|${pepper()}`);
}

/** Peppered hash of a client IP (coarse abuse signal, not PII at rest). */
export function hashIp(ip: string): string {
  return sha256Hex(`ip:${(ip ?? '').trim()}|${pepper()}`);
}
