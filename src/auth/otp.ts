import * as crypto from 'crypto';

// One policy for every one-time code: the email OTP, the password-reset code
// and the code sent to a phone.
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_LOCK_MINUTES = 15;
export const OTP_TTL_MS = 10 * 60 * 1000;

/** How long a number waits before it can be sent another code. */
export const PHONE_CODE_COOLDOWN_SECONDS = 60;
/** Codes one number may be sent in 24 hours. */
export const PHONE_CODE_MAX_PER_NUMBER_24H = 5;

export function sixDigits(): string {
  return crypto.randomInt(100000, 1000000).toString();
}
