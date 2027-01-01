import { PrismaClient } from '@prisma/client';
import { seedFeatureFlags } from './seed-feature-flags';
import { seedCategories } from './seed-categories';
import { seedModes } from './seed-modes';
import { seedDevUsers } from './seed-dev-users';
import { seedMapAssets } from './seed-media';
import { seedFixtureContent } from './seed-fixtures';
import { seedCatalog } from './seed-catalog';
import { seedBoards } from './seed-boards';
import { seedSystemUsers } from './seed-system-users';
import { seedBadges } from './seed-badges';
import { seedLaunchPerks } from './seed-launch-perks';

const prisma = new PrismaClient();

async function main() {
  await seedFeatureFlags(prisma);
  await seedLaunchPerks(prisma);
  await seedCategories(prisma);
  await seedModes(prisma);
  await seedMapAssets(prisma);
  await seedSystemUsers(prisma);
  await seedBadges(prisma);
  await seedDevUsers(prisma);
  await seedCatalog(prisma);
  await seedBoards(prisma);

  // Golden fixtures are contract test data with placeholder pictures: CI and
  // the app's live tests ask for them; a dev database mirrors launch without.
  if (
    process.env.NODE_ENV !== 'production' &&
    process.env.SEED_FIXTURES === 'true'
  )
    await seedFixtureContent(prisma);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
