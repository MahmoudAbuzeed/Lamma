import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';

/** Local and CI only: never runs in production. Password for all: Passw0rd! */
export const DEV_USERS = [
  {
    email: 'admin@dev.local',
    name: 'Admin',
    isAdmin: true,
    locale: 'ar-EG',
    country: 'EG',
  },
  {
    email: 'tester1@dev.local',
    name: 'سارة',
    isAdmin: false,
    locale: 'ar-EG',
    country: 'EG',
  },
  {
    email: 'tester2@dev.local',
    name: 'خالد',
    isAdmin: false,
    locale: 'ar',
    country: 'SA',
  },
  {
    email: 'tester3@dev.local',
    name: 'Omar',
    isAdmin: false,
    locale: 'en',
    country: 'EG',
  },
];

export async function seedDevUsers(prisma: PrismaClient): Promise<void> {
  if (process.env.NODE_ENV === 'production') return;
  if (process.env.SEED_DEV_USERS !== 'true') return;
  const password = await bcrypt.hash('Passw0rd!', 10);
  for (const u of DEV_USERS) {
    await prisma.user.upsert({
      where: { email: u.email },
      update: { isAdmin: u.isAdmin, isEmailVerified: true, locale: u.locale },
      create: {
        email: u.email,
        normalizedEmail: u.email,
        password,
        name: u.name,
        isAdmin: u.isAdmin,
        isEmailVerified: true,
        locale: u.locale,
        country: u.country,
        trustLevel: u.isAdmin ? 3 : 1,
      },
    });
  }
  console.log(`Seeded ${DEV_USERS.length} dev users`);
}
