/**
 * The `iss` values a token may carry. Production tokens signed before 2026-12-01
 * carry the issuer's bare host (the env check used to replace the URL with it), and
 * refresh tokens live 30 days there, so the host is accepted until 2027-01-01.
 */
export function acceptedIssuers(
  issuer: string | undefined,
): string | [string, ...string[]] | undefined {
  if (!issuer) return undefined;
  let host: string;
  try {
    host = new URL(issuer).hostname;
  } catch {
    return issuer;
  }
  return host && host !== issuer ? [issuer, host] : issuer;
}
