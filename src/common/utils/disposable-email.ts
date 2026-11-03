import { createRequire } from 'module';
import { normalizeEmail } from './normalize-email';

/**
 * Blocks throwaway / temp-mail domains at signup so an abuser can't mint endless
 * free accounts from 10minutemail-style addresses. Backed by the static
 * `disposable-email-domains` list (bundled JSON, no runtime network call, HA-safe).
 *
 * Loaded at runtime (not a typed `import`) on purpose: the exact-match list has ~120k
 * entries, and a typed JSON import would make tsc infer a giant tuple type and
 * blow up compilation. At runtime it's just a string[].
 */

const load = createRequire(__filename);
const exactList = load('disposable-email-domains') as string[];
const wildcardList = load('disposable-email-domains/wildcard.json') as string[];

const exact = new Set<string>(exactList);

export function isDisposableEmail(email: string): boolean {
  const domain = normalizeEmail(email).split('@')[1] ?? '';
  if (!domain) return false;
  if (exact.has(domain)) return true;
  // Wildcard entries block a domain and all its subdomains.
  return wildcardList.some((w) => domain === w || domain.endsWith(`.${w}`));
}
