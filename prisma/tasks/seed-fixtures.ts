import { PrismaClient } from '@prisma/client';
import { seedFixtureContent } from '../seed-fixtures';

/**
 * `npm run db:seed:fixtures`: adds the golden fixtures to a dev database, for
 * the app's live tests. `npm run db:clean-test-content` takes them out again.
 */
async function main() {
  if (process.env.NODE_ENV === 'production')
    throw new Error('Fixtures are never seeded in production.');
  const prisma = new PrismaClient();
  try {
    await seedFixtureContent(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
