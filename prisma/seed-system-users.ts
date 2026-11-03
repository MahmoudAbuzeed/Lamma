import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';

/** The Showdown bot opponent. Never loginable; never a guest-upgrade target. */
export async function seedSystemUsers(prisma: PrismaClient): Promise<void> {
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
