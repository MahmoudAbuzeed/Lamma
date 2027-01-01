import { Prisma, PrismaClient } from '@prisma/client';
import { readFileSync } from 'fs';
import {
  assertUniqueBankOwners,
  catalogBankOwners,
} from '../src/catalog/bank-ownership';
import {
  attributionOf,
  BUCKET_RENDITIONS,
  CATALOG_RENDITIONS,
  CATALOG_TAG_PREFIX,
  CatalogEntry,
  catalogAssetId,
  loadCatalog,
  mediaAssetId,
  readRenditionMeta,
  renditionKey,
  renditionPath,
} from '../src/catalog/catalog';
import {
  CATALOG_TX,
  catalogDocFields,
  lockCatalogSlug,
  publishCatalogVersion,
  stableJson,
} from '../src/catalog/catalog-publish';
import { chooseSeedEntry } from '../src/catalog/question-edits';
import { GAMES, gameByKey } from '../src/games/games';
import { StorageDriver, storageFromSettings } from '../src/media/storage';
import { computeAnswerKeys } from '../src/quiz/quiz-document';
import { catalogCheck } from './catalog-check';
import { repoRoot } from './paths';
import { CATALOG_AUTHOR_EMAIL } from './seed-system-users';

type Db = Prisma.TransactionClient;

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
 * - Admins' changes to questions (`CatalogQuestionEdit`, made in the admin
 *   pages: rewritten, taken out, or put here from another quiz) are applied
 *   over the files, under the lock the admin pages take; `chooseSeedEntry`
 *   says what happens when the files moved on since.
 * - The file sets isPremium at creation only. Admin changes survive re-seeding.
 */
export async function seedCatalog(
  prisma: PrismaClient,
  opts: { root?: string } = {},
): Promise<void> {
  const root = opts.root ?? repoRoot();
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

  const storage = storageFromSettings((key) => process.env[key]);
  if (storage) await storage.init();
  const [categories, modes] = await Promise.all([
    prisma.category.findMany({ include: { subcategories: true } }),
    prisma.mode.findMany({
      where: { slug: { in: ['classic', ...GAMES.map((g) => g.modeSlug)] } },
      select: { id: true, slug: true },
    }),
  ]);
  const modeId = (slug: string) =>
    modes.find((m) => m.slug === slug)?.id ?? null;

  const { kept, check } = catalogCheck(root);

  let created = 0;
  let updated = 0;
  let skipped = 0;
  for (const file of entries) {
    const bank = file.file.drawCount != null;
    if (file.media.length && !bank && !storage) {
      console.error(
        `Catalogue quiz skipped:\n  ${file.slug}: no media storage configured for its pictures`,
      );
      skipped += 1;
      continue;
    }
    const category = categories.find((c) => c.slug === file.file.category);
    const subcategory = category?.subcategories.find(
      (s) => s.slug === file.file.subcategory,
    );
    const result = await prisma.$transaction(async (tx) => {
      await lockCatalogSlug(tx, file.slug);
      const edits = await tx.catalogQuestionEdit.findMany({
        where: { slug: file.slug },
        select: {
          itemId: true,
          removed: true,
          added: true,
          item: true,
          policyKept: true,
        },
      });
      const choice = chooseSeedEntry(file, edits, kept[file.slug], check);
      for (const note of choice.notes) console.warn(`Catalogue: ${note}`);
      if (choice.problems.length) {
        console.error(
          `Catalogue quiz skipped:\n  ${choice.problems.join('\n  ')}`,
        );
        return 'skipped' as const;
      }
      const { entry } = choice;
      if (bank) await seedBucketMedia(tx, entry, author.id, { storage, root });
      else if (storage) await seedMedia(tx, storage, root, entry, author.id);
      return seedQuiz(tx, entry, {
        authorId: author.id,
        categoryId: category?.id ?? null,
        subcategoryId: subcategory?.id ?? null,
        defaultModeId: modeId(
          gameByKey(file.file.game ?? '')?.modeSlug ?? 'classic',
        ),
      });
    }, CATALOG_TX);
    if (result === 'skipped') skipped += 1;
    if (result === 'created') created += 1;
    if (result === 'updated') updated += 1;
  }
  console.log(
    `Seeded ${entries.length} catalogue quizzes (${created} new, ${updated} updated, ${skipped} skipped)`,
  );
  if (skipped) process.exitCode = 1;
}

async function seedMedia(
  prisma: Db,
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
 * never touches storage (thousands of HEAD requests on every container start),
 * but for the few kept in git (`inRepo`).
 */
async function seedBucketMedia(
  prisma: Db,
  entry: CatalogEntry,
  ownerId: string,
  files: { storage: StorageDriver | null; root: string },
): Promise<void> {
  if (files.storage) await putRepoMedia(files.storage, files.root, entry);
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

/** Uploads at once: a game's pictures go up inside the pack's transaction, which has a limit. */
const UPLOADS_AT_ONCE = 8;

/** Puts a bank's pictures that are kept in git in the bucket, but for the ones already there. */
async function putRepoMedia(
  storage: StorageDriver,
  root: string,
  entry: CatalogEntry,
): Promise<void> {
  const files = entry.media
    .filter((m) => m.inRepo)
    .flatMap((m) =>
      BUCKET_RENDITIONS.map((r) => ({
        id: mediaAssetId(entry.slug, entry.file, m),
        size: m.bytes?.[r],
        r,
      })),
    );
  for (let i = 0; i < files.length; i += UPLOADS_AT_ONCE)
    await Promise.all(
      files.slice(i, i + UPLOADS_AT_ONCE).map(async ({ id, size, r }) => {
        const key = renditionKey(id, r);
        const stored = await storage.head(key);
        if (stored?.size !== size)
          await storage.put(
            key,
            readFileSync(renditionPath(root, id, r)),
            'image/webp',
          );
      }),
    );
}

interface QuizRefs {
  authorId: string;
  categoryId: string | null;
  subcategoryId: string | null;
  defaultModeId: string | null;
}

async function seedQuiz(
  prisma: Db,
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
    drawCount: file.drawCount ?? null,
    ...catalogDocFields(entry),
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
        isPremium: file.premium === true,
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
  const docChanged = stableJson(published?.doc) !== stableJson(doc);
  const metaChanged =
    stableJson({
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
    stableJson({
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
  await publishCatalogVersion(prisma, existing.id, doc, fields);
  return 'updated';
}
