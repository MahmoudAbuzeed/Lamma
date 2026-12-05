import * as crypto from 'crypto';

// `User.email` is required and unique, so an account with no mailbox (a guest,
// a phone sign-up, a system or staff user) holds an address under the reserved
// `.invalid` TLD (RFC 2606), which no real mailbox can have.
const PLACEHOLDER_DOMAIN = /@(?:[^@]*\.)?invalid$/i;

export function isPlaceholderEmail(email: string): boolean {
  return PLACEHOLDER_DOMAIN.test(email);
}

/** The address to show or write to, or null when the account has none. */
export function realEmail(email: string): string | null {
  return isPlaceholderEmail(email) ? null : email;
}

/**
 * Random on purpose: the open email routes look accounts up by address, so a
 * placeholder must not follow from anything public such as the user id.
 */
export function phonePlaceholderEmail(): string {
  return `${crypto.randomUUID()}@phone.invalid`;
}
