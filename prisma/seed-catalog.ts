import { Prisma, PrismaClient } from '@prisma/client';
import { readFileSync } from 'fs';
import {
  assertUniqueBankOwners,
  catalogBankOwners,
} from '../src/catalog/bank-ownership';
import {
  attributionOf,
  CATALOG_RENDITIONS,
  CATALOG_TAG_PREFIX,
  CatalogEntry,
  catalogAssetId,
  catalogProblems,
  loadCatalog,
  mediaAssetId,
  readRenditionMeta,
  renditionKey,
  renditionPath,
} from '../src/catalog/catalog';
import { JsonSchemaService } from '../src/common/schema/json-schema.service';
import { StorageDriver, storageFromSettings } from '../src/media/storage';
import { computeAnswerKeys, QuizDocument } from '../src/quiz/quiz-document';
import { estimateSeconds } from '../src/quiz/estimate';
import { contentHash } from '../src/studio/draft-coerce';
import { repoRoot } from './paths';
import { CATALOG_AUTHOR_EMAIL } from './seed-system-users';

/** Key order made stable, so a document read back from the database compares equal. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map(
        (k) =>
          `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`,
      )
      .join(',')}}`;
  return JSON.stringify(value);
}

/**
 * Seeds the launch catalogue (content/catalog) into this database: the same
 * quizzes and pictures locally, in CI and in production.
 *
 * - A quiz is found again by its `catalog:<slug>` tag. A new one is published
 *   at version 1 with the status its file names.
 * - When a file's document changes, the seed publishes the next version, as
 *   studio publish does, so a match already running keeps its version.
 * - Status, plays, ratings and comments are never touched once a quiz exists:
 *   curators own the status in production.
 * - A quiz with a problem is skipped and logged; the rest still seed.
 */
export async function seedCatalog(prisma: PrismaClient): Promise<void> {
  const root = repoRoot();
  const entries = loadCatalog(root);
  if (!entries.length) {
    console.log('No catalogue quizzes under content/catalog');
    return;
  }
  // Fail before changing a quiz or media row if bank ownership is ambiguous.
  assertUniqueBankOwners(catalogBankOwners(entries));
  const author = await prisma.user.findUnique({
    where: { email: CATALOG_AUTHOR_EMAIL },
    select: { id: true },
  });
  if (!author)
    throw new Error('Catalogue author missing: seed system users first.');

  const schema = new JsonSchemaService();
  const storage = storageFromSettings((key) => process.env[key]);
  if (storage) await storage.init();
  const [categories, classic] = await Promise.all([
    prisma.category.findMany({ include: { subcategories: true } }),
    prisma.mode.findUnique({
      where: { slug: 'classic' },
      select: { id: true },
    }),
  ]);

  let created = 0;
  let updated = 0;
  let skipped = 0;
  for (const entry of entries) {
    const problems = catalogProblems(entry, root, (doc) =>
      schema.validate('quiz-document', doc),
    );
    const bank = entry.file.drawCount != null;
    if (entry.media.length && !bank && !storage)
      problems.push(
        `${entry.slug}: no media storage configured for its pictures`,
      );
    if (problems.length) {
      console.error(`Catalogue quiz skipped:\n  ${problems.join('\n  ')}`);
      skipped += 1;
      continue;
    }
    if (bank) await seedBucketMedia(prisma, entry, author.id);
    else if (storage) await seedMedia(prisma, storage, root, entry, author.id);
    const category = categories.find((c) => c.slug === entry.file.category);
    const subcategory = category?.subcategories.find(
      (s) => s.slug === entry.file.subcategory,
    );
    const result = await seedQuiz(prisma, entry, {
      authorId: author.id,
      categoryId: category?.id ?? null,
      subcategoryId: subcategory?.id ?? null,
      defaultModeId: classic?.id ?? null,
    });
    if (result === 'created') created += 1;
    if (result === 'updated') updated += 1;
  }
  console.log(
    `Seeded ${entries.length} catalogue quizzes (${created} new, ${updated} updated, ${skipped} skipped)`,
  );
  if (skipped) process.exitCode = 1;
}

async function seedMedia(
  prisma: PrismaClient,
  storage: StorageDriver,
  root: string,
  entry: CatalogEntry,
  ownerId: string,
): Promise<void> {
  for (const m of entry.media) {
    const id = catalogAssetId(entry.slug, m.id);
    const meta = readRenditionMeta(root, id)!;
    for (const r of CATALOG_RENDITIONS) {
      const key = renditionKey(id, r);
      const stored = await storage.head(key);
      if (stored?.size !== meta.bytes[r])
        await storage.put(
          key,
          readFileSync(renditionPath(root, id, r)),
          'image/webp',
        );
    }
    const data = {
      ownerId,
      kind: 'IMAGE' as const,
      s3Key: renditionKey(id, '1600'),
      mime: 'image/webp',
      bytes: meta.bytes['1600'],
      width: meta.width,
      height: meta.height,
      status: 'READY' as const,
      attribution: attributionOf(m),
      variants: {
        '1600': renditionKey(id, '1600'),
        '800': renditionKey(id, '800'),
        thumb: renditionKey(id, 'thumb'),
      },
    };
    await prisma.mediaAsset.upsert({
      where: { id },
      update: data,
      create: { id, ...data },
    });
  }
}

/**
 * A bank's pictures: their files are put in the bucket by
 * `npm run content:media upload`, so the seed only writes their rows and
 * never touches storage (thousands of HEAD requests on every container start).
 */
async function seedBucketMedia(
  prisma: PrismaClient,
  entry: CatalogEntry,
  ownerId: string,
): Promise<void> {
  for (const m of entry.media) {
    const id = mediaAssetId(entry.slug, entry.file, m);
    const data = {
      ownerId,
      kind: 'IMAGE' as const,
      s3Key: renditionKey(id, '800'),
      mime: 'image/webp',
      bytes: m.bytes?.['800'] ?? 0,
      width: m.width ?? null,
      height: m.height ?? null,
      status: 'READY' as const,
      attribution: attributionOf(m),
      variants: {
        '800': renditionKey(id, '800'),
        thumb: renditionKey(id, 'thumb'),
      },
    };
    await prisma.mediaAsset.upsert({
      where: { id },
      update: data,
      create: { id, ...data },
    });
  }
}

interface QuizRefs {
  authorId: string;
  categoryId: string | null;
  subcategoryId: string | null;
  defaultModeId: string | null;
}

async function seedQuiz(
  prisma: PrismaClient,
  entry: CatalogEntry,
  refs: QuizRefs,
): Promise<'created' | 'updated' | 'unchanged'> {
  const { file, doc, slug } = entry;
  const fields = {
    title: file.title,
    description: file.description ?? null,
    lang: file.lang,
    tags: entry.tags,
    difficulty: file.difficulty,
    categoryId: refs.categoryId,
    subcategoryId: refs.subcategoryId,
    coverMediaId: file.cover
      ? mediaAssetId(
          slug,
          file,
          entry.media.find((m) => m.id === file.cover) ?? { id: file.cover },
        )
      : null,
    itemCount: doc.items.length,
    drawCount: file.drawCount ?? null,
    // A question bank is played a round at a time, never its whole pool.
    estimatedSeconds: estimateSeconds(
      file.drawCount
        ? { ...doc, items: doc.items.slice(0, file.drawCount) }
        : doc,
    ),
    contentHash: contentHash(doc),
  };
  const json = doc as unknown as Prisma.InputJsonValue;
  const existing = await prisma.quiz.findFirst({
    where: { tags: { has: `${CATALOG_TAG_PREFIX}${slug}` } },
    select: {
      id: true,
      format: true,
      publishedVersion: true,
      draftVersion: true,
      title: true,
      description: true,
      lang: true,
      tags: true,
      difficulty: true,
      categoryId: true,
      subcategoryId: true,
      coverMediaId: true,
      drawCount: true,
    },
  });

  if (!existing) {
    const now = new Date();
    await prisma.quiz.create({
      data: {
        ...fields,
        authorId: refs.authorId,
        format: file.format,
        status: file.status,
        defaultModeId: refs.defaultModeId,
        publishedVersion: 1,
        draftVersion: 2,
        publishedAt: now,
        ...(file.status === 'FEATURED' && { featuredAt: now }),
        versions: {
          create: [
            {
              version: 1,
              doc: json,
              answerKeys: computeAnswerKeys(
                doc,
              ) as unknown as Prisma.InputJsonValue,
              itemCount: doc.items.length,
              publishedAt: now,
            },
            { version: 2, doc: json, itemCount: doc.items.length },
          ],
        },
      },
    });
    return 'created';
  }

  if (existing.format !== file.format) {
    console.error(
      `${slug}: the format of a seeded quiz cannot change; skipped`,
    );
    return 'unchanged';
  }
  const published = await prisma.quizVersion.findUnique({
    where: {
      quizId_version: {
        quizId: existing.id,
        version: existing.publishedVersion,
      },
    },
    select: { doc: true },
  });
  const docChanged = stable(published?.doc) !== stable(doc);
  const metaChanged =
    stable({
      title: existing.title,
      description: existing.description,
      lang: existing.lang,
      tags: existing.tags,
      difficulty: existing.difficulty,
      categoryId: existing.categoryId,
      subcategoryId: existing.subcategoryId,
      coverMediaId: existing.coverMediaId,
      drawCount: existing.drawCount,
    }) !==
    stable({
      title: fields.title,
      description: fields.description,
      lang: fields.lang,
      tags: fields.tags,
      difficulty: fields.difficulty,
      categoryId: fields.categoryId,
      subcategoryId: fields.subcategoryId,
      coverMediaId: fields.coverMediaId,
      drawCount: fields.drawCount,
    });
  if (!docChanged && !metaChanged) return 'unchanged';
  if (!docChanged) {
    await prisma.quiz.update({ where: { id: existing.id }, data: fields });
    return 'updated';
  }
  await publishNextVersion(prisma, existing, doc, fields);
  return 'updated';
}

/** The next version, published the way `QuizService.publish` does it. */
async function publishNextVersion(
  prisma: PrismaClient,
  quiz: { id: string; draftVersion: number },
  doc: QuizDocument,
  fields: Prisma.QuizUncheckedUpdateInput,
): Promise<void> {
  const json = doc as unknown as Prisma.InputJsonValue;
  const version = quiz.draftVersion;
  const next = version + 1;
  await prisma.$transaction([
    prisma.quizVersion.upsert({
      where: { quizId_version: { quizId: quiz.id, version } },
      update: {
        doc: json,
        answerKeys: computeAnswerKeys(doc) as unknown as Prisma.InputJsonValue,
        itemCount: doc.items.length,
        publishedAt: new Date(),
      },
      create: {
        quizId: quiz.id,
        version,
        doc: json,
        answerKeys: computeAnswerKeys(doc) as unknown as Prisma.InputJsonValue,
        itemCount: doc.items.length,
        publishedAt: new Date(),
      },
    }),
    prisma.quizVersion.create({
      data: {
        quizId: quiz.id,
        version: next,
        doc: json,
        itemCount: doc.items.length,
      },
    }),
    prisma.quiz.update({
      where: { id: quiz.id },
      data: { ...fields, publishedVersion: version, draftVersion: next },
    }),
  ]);
}
