import { PrismaClient, Prisma } from '@prisma/client';
import { readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { repoRoot } from './paths';
import { seedFixtureMedia, writeFixtureMediaFiles } from './seed-media';
import {
  computeAnswerKeys,
  validateDocumentSemantics,
  QuizDocument,
} from '../src/quiz/quiz-document';

interface FixtureFile {
  id: string;
  title: string;
  description: string;
  lang: string;
  format: QuizDocument['format'];
  category: string;
  subcategory?: string;
  tags: string[];
  difficulty: 'EASY' | 'MEDIUM' | 'HARD' | 'EXPERT';
  status: 'LAB' | 'CURATOR_PICK' | 'EDITOR_PICK' | 'FEATURED';
  doc: QuizDocument;
}

const DIR = resolve(repoRoot(), 'contracts/fixtures');

/** Loads contracts/fixtures/*.json as published quizzes authored by `authorId`. Idempotent on the fixture tag. */
export async function seedFixtures(
  prisma: PrismaClient,
  authorId: string,
): Promise<void> {
  const files = readdirSync(DIR)
    .filter((f) => f.endsWith('.json'))
    .sort();
  const categories = await prisma.category.findMany({
    include: { subcategories: true },
  });
  const classic = await prisma.mode.findUnique({
    where: { slug: 'classic' },
    select: { id: true },
  });
  let created = 0;
  for (const file of files) {
    const fx = JSON.parse(
      readFileSync(resolve(DIR, file), 'utf8'),
    ) as FixtureFile;
    const problems = validateDocumentSemantics(fx.doc);
    if (problems.length) throw new Error(`${fx.id}: ${problems.join('; ')}`);
    const tag = `fixture:${fx.id}`;
    const existing = await prisma.quiz.findFirst({
      where: { tags: { has: tag } },
      select: { id: true },
    });
    const category = categories.find((c) => c.slug === fx.category);
    const subcategory = category?.subcategories.find(
      (s) => s.slug === fx.subcategory,
    );
    const keys = computeAnswerKeys(fx.doc, `fixture-${fx.id}`);
    const data = {
      title: fx.title,
      description: fx.description,
      lang: fx.lang,
      format: fx.format,
      categoryId: category?.id ?? null,
      subcategoryId: subcategory?.id ?? null,
      tags: fx.tags,
      difficulty: fx.difficulty,
      status: fx.status,
      defaultModeId: classic?.id ?? null,
      publishedVersion: 1,
      draftVersion: 2,
      itemCount: fx.doc.items.length,
      estimatedSeconds:
        fx.doc.settings.timeLimitSec ?? fx.doc.items.length * 10,
      publishedAt: new Date('2026-11-01T00:00:00Z'),
      featuredAt:
        fx.status === 'FEATURED' ? new Date('2026-11-01T00:00:00Z') : null,
    };
    if (existing) {
      await prisma.quiz.update({ where: { id: existing.id }, data });
      await prisma.quizVersion.upsert({
        where: { quizId_version: { quizId: existing.id, version: 1 } },
        update: {
          doc: fx.doc as unknown as Prisma.InputJsonValue,
          answerKeys: keys as unknown as Prisma.InputJsonValue,
          itemCount: fx.doc.items.length,
          publishedAt: data.publishedAt,
        },
        create: {
          quizId: existing.id,
          version: 1,
          doc: fx.doc as unknown as Prisma.InputJsonValue,
          answerKeys: keys as unknown as Prisma.InputJsonValue,
          itemCount: fx.doc.items.length,
          publishedAt: data.publishedAt,
        },
      });
      await prisma.quizVersion.upsert({
        where: { quizId_version: { quizId: existing.id, version: 2 } },
        update: {
          doc: fx.doc as unknown as Prisma.InputJsonValue,
          itemCount: fx.doc.items.length,
        },
        create: {
          quizId: existing.id,
          version: 2,
          doc: fx.doc as unknown as Prisma.InputJsonValue,
          itemCount: fx.doc.items.length,
        },
      });
    } else {
      await prisma.quiz.create({
        data: {
          ...data,
          authorId,
          versions: {
            create: [
              {
                version: 1,
                doc: fx.doc as unknown as Prisma.InputJsonValue,
                answerKeys: keys as unknown as Prisma.InputJsonValue,
                itemCount: fx.doc.items.length,
                publishedAt: data.publishedAt,
              },
              {
                version: 2,
                doc: fx.doc as unknown as Prisma.InputJsonValue,
                itemCount: fx.doc.items.length,
              },
            ],
          },
        },
      });
      created += 1;
    }
  }
  console.log(`Seeded ${files.length} fixture quizzes (${created} new)`);
}

/** The 50 golden fixtures and their placeholder media, authored by the dev admin. */
export async function seedFixtureContent(prisma: PrismaClient): Promise<void> {
  const admin = await prisma.user.findUnique({
    where: { email: 'admin@dev.local' },
    select: { id: true },
  });
  if (!admin) {
    console.log(
      'No admin@dev.local: seed dev users first (SEED_DEV_USERS=true).',
    );
    return;
  }
  await seedFixtureMedia(prisma, admin.id);
  await writeFixtureMediaFiles();
  await seedFixtures(prisma, admin.id);
}
