import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';

/** Author of the launch catalogue (content/catalog). Never loginable. */
export const CATALOG_AUTHOR_EMAIL = 'lamma@system.invalid';

/** The Showdown bot opponent. Never loginable; never a guest-upgrade target. */
export async function seedSystemUsers(prisma: PrismaClient): Promise<void> {
  await prisma.user.upsert({
    where: { email: CATALOG_AUTHOR_EMAIL },
    update: {
      name: 'لمّة',
      username: 'lamma',
      isEmailVerified: true,
      isGuest: false,
      trustLevel: 3,
    },
    create: {
      email: CATALOG_AUTHOR_EMAIL,
      normalizedEmail: CATALOG_AUTHOR_EMAIL,
      password: await bcrypt.hash(randomBytes(32).toString('hex'), 10),
      name: 'لمّة',
      username: 'lamma',
      isEmailVerified: true,
      isGuest: false,
      trustLevel: 3,
      locale: 'ar-EG',
    },
  });
  // Author of AI-pack quizzes. Its UNLISTED quizzes are readable only through a pack grant.
  await prisma.user.upsert({
    where: { email: 'lamma-ai@system.invalid' },
    update: {
      name: 'لمّة AI',
      username: 'lamma_ai',
      isEmailVerified: true,
      isGuest: false,
      trustLevel: 3,
    },
    create: {
      email: 'lamma-ai@system.invalid',
      normalizedEmail: 'lamma-ai@system.invalid',
      password: await bcrypt.hash(randomBytes(32).toString('hex'), 10),
      name: 'لمّة AI',
      username: 'lamma_ai',
      isEmailVerified: true,
      isGuest: false,
      trustLevel: 3,
      locale: 'ar-EG',
    },
  });
  await prisma.user.upsert({
    where: { email: 'bot@system.invalid' },
    update: {
      name: 'المضيف',
      username: 'host_bot',
      isEmailVerified: true,
      isGuest: true,
    },
    create: {
      email: 'bot@system.invalid',
      normalizedEmail: 'bot@system.invalid',
      password: await bcrypt.hash(randomBytes(32).toString('hex'), 10),
      name: 'المضيف',
      username: 'host_bot',
      isEmailVerified: true,
      isGuest: true,
      locale: 'ar-EG',
    },
  });
  console.log('Seeded system users');
}
