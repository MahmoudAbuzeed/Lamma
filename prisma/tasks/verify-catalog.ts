import { PrismaClient } from '@prisma/client';
import { verifyCatalog } from '../verify-catalog';

const prisma = new PrismaClient();
verifyCatalog(prisma)
  .catch((error) => {
    console.error(
      error instanceof Error ? error.message : 'Catalogue verification failed',
    );
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
