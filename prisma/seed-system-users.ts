import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';

/** The Showdown bot opponent. Never loginable; never a guest-upgrade target. */
export async function seedSystemUsers(prisma: PrismaClient): Promise<void> {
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
