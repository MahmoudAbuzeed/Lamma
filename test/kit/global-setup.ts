import { execSync } from 'child_process';
import { resolve } from 'path';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { applyTestEnv, TEST_DB_NAME } from './env';
import {
  FEATURE_FLAGS,
  seedFeatureFlags,
} from '../../prisma/seed-feature-flags';
import { seedCategories } from '../../prisma/seed-categories';
import { seedModes } from '../../prisma/seed-modes';
import { seedMapAssets, seedFixtureMedia } from '../../prisma/seed-media';
import { seedSystemUsers } from '../../prisma/seed-system-users';
import { seedBadges } from '../../prisma/seed-badges';
import { seedDevUsers } from '../../prisma/seed-dev-users';
import { seedFixtures } from '../../prisma/seed-fixtures';
import { seedBoards } from '../../prisma/seed-boards';

async function ensureDatabase(): Promise<void> {
  const admin = new PrismaClient({
    datasources: { db: { url: process.env.LAMMA_BASE_DATABASE_URL } },
  });
  try {
    const rows = await admin.$queryRawUnsafe<unknown[]>(
      `SELECT 1 FROM pg_database WHERE datname = '${TEST_DB_NAME}'`,
    );
    if (rows.length === 0)
      await admin.$executeRawUnsafe(`CREATE DATABASE "${TEST_DB_NAME}"`);
  } finally {
    await admin.$disconnect();
  }
}

async function seed(prisma: PrismaClient): Promise<void> {
  const log = console.log;
  console.log = () => undefined;
  try {
    await seedFeatureFlags(prisma);
    // A suite that toggled a flag and crashed must not leak into the next run.
    for (const f of FEATURE_FLAGS)
      await prisma.featureFlag.update({
        where: { key: f.key },
        data: { enabled: f.enabled },
      });
    await seedCategories(prisma);
    await seedModes(prisma);
    await seedMapAssets(prisma);
    await seedSystemUsers(prisma);
    await seedBadges(prisma);
    await seedDevUsers(prisma);
    const admin = await prisma.user.findUniqueOrThrow({
      where: { email: 'admin@dev.local' },
      select: { id: true },
    });
    await seedFixtureMedia(prisma, admin.id);
    await seedFixtures(prisma, admin.id);
    await seedBoards(prisma);
  } finally {
    console.log = log;
  }
}

/**
 * Jest globalSetup for the integration and e2e layers: creates `lamma_test`
 * if needed, applies migrations, runs the idempotent seeds, and clears the
 * per-IP signup counters and the test Redis DB.
 */
export default async function globalSetup(): Promise<void> {
  applyTestEnv();
  await ensureDatabase();
  execSync('npx prisma migrate deploy', {
    cwd: resolve(__dirname, '../..'),
    env: process.env,
    stdio: 'pipe',
  });
  const prisma = new PrismaClient();
  try {
    await seed(prisma);
    await prisma.signupAttempt.deleteMany({});
  } finally {
    await prisma.$disconnect();
  }
  const redis = new Redis(process.env.REDIS_URL!);
  try {
    await redis.flushdb();
  } finally {
    redis.disconnect();
  }
}
