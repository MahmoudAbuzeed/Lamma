import { PrismaClient } from '@prisma/client';
import { seedFeatureFlags } from './seed-feature-flags';
import { seedCategories } from './seed-categories';
import { seedModes } from './seed-modes';
import { seedDevUsers } from './seed-dev-users';
import {
  seedFixtureMedia,
  seedMapAssets,
  writeFixtureMediaFiles,
} from './seed-media';
import { seedFixtures } from './seed-fixtures';
import { seedSystemUsers } from './seed-system-users';
import { seedBadges } from './seed-badges';

const prisma = new PrismaClient();

async function main() {
  await seedFeatureFlags(prisma);
  await seedCategories(prisma);
  await seedModes(prisma);
  await seedMapAssets(prisma);
  await seedSystemUsers(prisma);
  await seedBadges(prisma);
  await seedDevUsers(prisma);

  // Golden fixtures are local/CI content, never production content.
  const wantFixtures =
    process.env.NODE_ENV !== 'production' &&
    (process.env.SEED_DEV_USERS === 'true' ||
      process.env.SEED_FIXTURES === 'true');
  if (wantFixtures) {
    const admin = await prisma.user.findUnique({
      where: { email: 'admin@dev.local' },
      select: { id: true },
    });
    if (admin) {
      await seedFixtureMedia(prisma, admin.id);
      await writeFixtureMediaFiles();
      await seedFixtures(prisma, admin.id);
    }
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
