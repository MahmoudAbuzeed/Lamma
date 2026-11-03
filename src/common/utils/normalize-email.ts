/**
 * Canonicalize an email address so that alias tricks map to a single identity.
 *
 * Abuse this closes: without normalization `you+1@gmail.com`, `y.o.u@gmail.com`
 * and `you@googlemail.com` are three distinct accounts, each granting a fresh
 * free tier. We fold them to one canonical string used for the duplicate check
 * (`User.normalizedEmail`), the durable entitlement hash, and self-referral
 * detection.
 *
 * Rules:
 *  - trim + lowercase (emails are case-insensitive in practice)
 *  - strip everything from the first `+` in the local part (sub-addressing) for
 *    ALL providers
 *  - for gmail.com / googlemail.com only: also strip dots in the local part and
 *    fold googlemail.com → gmail.com (Google ignores both)
 *  - dots are left intact for other providers (they ARE significant elsewhere)
 *
 * This is the single source of truth — every feature that reasons about "the
 * same person" imports this rather than re-implementing it.
 */
const GMAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com']);

export function normalizeEmail(raw: string): string {
  const trimmed = (raw ?? '').trim().toLowerCase();
  const at = trimmed.lastIndexOf('@');
  if (at < 1) return trimmed; // malformed; @IsEmail already gates real signups

  let local = trimmed.slice(0, at);
  let domain = trimmed.slice(at + 1);

  // Strip sub-address tag (+...) for every provider.
  local = local.split('+')[0];

  if (GMAIL_DOMAINS.has(domain)) {
    local = local.replace(/\./g, '');
    domain = 'gmail.com';
  }

  // If the local part was entirely a tag (e.g. "+foo@x.com"), fall back to the
  // trimmed original so we never produce "@domain".
  if (!local) return trimmed;

  return `${local}@${domain}`;
}

/**
 * The canonical local part (before the domain) of a normalized email. Used as a
 * coarse self-referral signal: two accounts whose normalized local roots match
 * are very likely the same person on the same mailbox family.
 */
export function normalizedEmailRoot(raw: string): string {
  return normalizeEmail(raw).split('@')[0] ?? '';
}
