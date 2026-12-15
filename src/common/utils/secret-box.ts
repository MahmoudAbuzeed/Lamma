import * as crypto from 'crypto';

/**
 * Encryption at rest for a secret another service handed us and that must be
 * read back later (a provider's refresh token). AES-256-GCM under a key made
 * from IDENTITY_HASH_PEPPER and a purpose label, so a value sealed for one
 * purpose does not open under another, and a database dump alone opens none.
 *
 * The pepper cannot be rotated (the identity hashes depend on it), which is
 * what lets a value sealed today be opened years later.
 */
const VERSION = 'v1';

function keyFor(purpose: string): Buffer {
  return crypto
    .createHash('sha256')
    .update(`secret-box:${purpose}|${process.env.IDENTITY_HASH_PEPPER ?? ''}`)
    .digest();
}

export function sealSecret(plain: string, purpose: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyFor(purpose), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), body]
    .map((part) =>
      typeof part === 'string' ? part : part.toString('base64url'),
    )
    .join('.');
}

/** The sealed value, or null when it was not sealed here for this purpose. */
export function openSecret(sealed: string, purpose: string): string | null {
  const [version, iv, tag, body] = sealed.split('.');
  if (version !== VERSION || !iv || !tag || body === undefined) return null;
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      keyFor(purpose),
      Buffer.from(iv, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(body, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}
