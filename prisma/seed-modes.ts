import { PrismaClient } from '@prisma/client';
import { OFFICIAL_MODES, mergeRules } from '../src/mode/mode-rules';

export async function seedModes(prisma: PrismaClient): Promise<void> {
  for (const mode of OFFICIAL_MODES) {
    const rules = mergeRules(mode.rules);
    await prisma.mode.upsert({
      where: { slug: mode.slug },
      update: {
        name: mode.name,
        description: mode.description,
        rules: rules as object,
        applicableFormats: mode.applicableFormats,
        isOfficial: true,
        status: 'PUBLISHED',
      },
      create: {
        slug: mode.slug,
        name: mode.name,
        description: mode.description,
        rules: rules as object,
        applicableFormats: mode.applicableFormats,
        isOfficial: true,
        status: 'PUBLISHED',
      },
    });
  }
  console.log(`Seeded ${OFFICIAL_MODES.length} official modes`);
}
