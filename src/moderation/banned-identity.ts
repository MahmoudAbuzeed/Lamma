import type { BannedIdentityKind, Prisma, PrismaClient } from '@prisma/client';
import { emailHash, phoneHash, subjectHash } from '../common/utils/hash';
import { isPlaceholderEmail } from '../common/utils/placeholder-email';

export interface IdentityHash {
  kind: BannedIdentityKind;
  hash: string;
}

/** The sign-in identities of an account, or of one about to be made. */
export interface IdentitySource {
  email?: string | null;
  phone?: string | null;
  googleId?: string | null;
  appleId?: string | null;
}

/**
 * Every identity a person can sign up with again, hashed as `BannedIdentity`
 * stores them. A placeholder address (guest, phone, staff, system) names no
 * mailbox, so it is never one.
 */
export function identityHashes(src: IdentitySource): IdentityHash[] {
  const out: IdentityHash[] = [];
  if (src.email && !isPlaceholderEmail(src.email))
    out.push({ kind: 'EMAIL', hash: emailHash(src.email) });
  if (src.phone) out.push({ kind: 'PHONE', hash: phoneHash(src.phone) });
  if (src.googleId)
    out.push({ kind: 'GOOGLE', hash: subjectHash('google', src.googleId) });
  if (src.appleId)
    out.push({ kind: 'APPLE', hash: subjectHash('apple', src.appleId) });
  return out;
}

type Db = Pick<PrismaClient, 'bannedIdentity'> | Prisma.TransactionClient;

/** Whether any of these identities belongs to an account banned now. */
export async function isIdentityBanned(
  db: Db,
  src: IdentitySource,
): Promise<boolean> {
  const hashes = identityHashes(src);
  if (!hashes.length) return false;
  const hit = await db.bannedIdentity.findFirst({
    where: { OR: hashes.map((h) => ({ kind: h.kind, hash: h.hash })) },
    select: { id: true },
  });
  return Boolean(hit);
}
