import { PrismaClient } from '@prisma/client';
import { isDeepStrictEqual } from 'util';
import {
  assertUniqueBankOwners,
  catalogBankOwners,
} from '../src/catalog/bank-ownership';
import { CATALOG_TAG_PREFIX, loadCatalog } from '../src/catalog/catalog';
import { repoRoot } from './paths';

/** Read the published bank versions back: a successful startup alone does not prove seeding. */
export async function verifyCatalog(prisma: PrismaClient): Promise<void> {
  const entries = loadCatalog(repoRoot()).filter((e) =>
    e.slug.startsWith('topic-'),
  );
  if (!entries.length) throw new Error('No question banks found in the image');
  assertUniqueBankOwners(catalogBankOwners(entries));
  let total = 0;
  for (const entry of entries) {
    const quizzes = await prisma.quiz.findMany({
      where: { tags: { has: `${CATALOG_TAG_PREFIX}${entry.slug}` } },
      select: {
        id: true,
        format: true,
        publishedVersion: true,
        itemCount: true,
        drawCount: true,
      },
    });
    if (quizzes.length !== 1)
      throw new Error(
        `${entry.slug}: expected one seeded quiz, found ${quizzes.length}`,
      );
    const quiz = quizzes[0];
    const published = await prisma.quizVersion.findUnique({
      where: {
        quizId_version: { quizId: quiz.id, version: quiz.publishedVersion },
      },
      select: { doc: true, itemCount: true },
    });
    if (
      !published ||
      quiz.format !== entry.file.format ||
      quiz.drawCount !== (entry.file.drawCount ?? null) ||
      quiz.itemCount !== entry.doc.items.length ||
      published.itemCount !== entry.doc.items.length ||
      !isDeepStrictEqual(published.doc, entry.doc)
    )
      throw new Error(
        `${entry.slug}: published bank differs from the image catalogue`,
      );
    const levels = { EASY: 0, MEDIUM: 0, HARD: 0 };
    for (const item of entry.doc.items) {
      if (!item.difficulty)
        throw new Error(`${entry.slug}: ${item.id} has no difficulty`);
      levels[item.difficulty === 'EXPERT' ? 'HARD' : item.difficulty]++;
    }
    total += entry.doc.items.length;
    console.log(
      `${entry.slug}: ${entry.doc.items.length} questions (${levels.EASY}/${levels.MEDIUM}/${levels.HARD}), published v${quiz.publishedVersion}`,
    );
  }
  console.log(
    `Verified published question banks: ${entries.length} banks, ${total} questions; all match the image catalogue`,
  );
}
