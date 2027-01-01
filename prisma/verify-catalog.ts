import { PrismaClient } from '@prisma/client';
import { isDeepStrictEqual } from 'util';
import {
  assertUniqueBankOwners,
  catalogBankOwners,
} from '../src/catalog/bank-ownership';
import { CATALOG_TAG_PREFIX, loadCatalog } from '../src/catalog/catalog';
import { chooseSeedEntry } from '../src/catalog/question-edits';
import { catalogCheck } from './catalog-check';
import { repoRoot } from './paths';

/**
 * Read the published bank versions back: a successful startup alone does not
 * prove seeding. A bank whose questions admins changed is compared with what
 * the seed publishes for it: the files with those changes (`chooseSeedEntry`).
 */
export async function verifyCatalog(prisma: PrismaClient): Promise<void> {
  const root = repoRoot();
  const catalog = loadCatalog(root);
  const files = catalog.filter((e) => e.slug.startsWith('topic-'));
  const packs = catalog.filter(
    (e) => (e.file.premium || e.file.game) && !e.slug.startsWith('topic-'),
  );
  if (!files.length) throw new Error('No question banks found in the image');
  assertUniqueBankOwners(catalogBankOwners(files));
  let checker: ReturnType<typeof catalogCheck> | undefined;
  let total = 0;
  for (const file of [...packs, ...files]) {
    const edits = await prisma.catalogQuestionEdit.findMany({
      where: { slug: file.slug },
      select: {
        itemId: true,
        removed: true,
        added: true,
        item: true,
        policyKept: true,
      },
    });
    let entry = file;
    if (edits.length) {
      checker ??= catalogCheck(root);
      const choice = chooseSeedEntry(
        file,
        edits,
        checker.kept[file.slug],
        checker.check,
      );
      if (choice.problems.length)
        throw new Error(
          `${file.slug}: the seed keeps the database's version: ${choice.problems.join('; ')}`,
        );
      entry = choice.entry;
    }
    const quizzes = await prisma.quiz.findMany({
      where: { tags: { has: `${CATALOG_TAG_PREFIX}${entry.slug}` } },
      select: {
        id: true,
        format: true,
        status: true,
        isPremium: true,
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
    // Admins can change access after creation. Report the live setting
    // without treating an intentional change as a failed deployment.
    if (file.file.premium)
      console.log(
        `${entry.slug}: ${quiz.itemCount} questions, published v${quiz.publishedVersion}, status=${quiz.status}, premium=${quiz.isPremium}`,
      );
    if (file.file.game)
      console.log(
        `${entry.slug}: ${quiz.itemCount} questions, published v${quiz.publishedVersion}, status=${quiz.status}`,
      );
    if (!file.slug.startsWith('topic-')) continue;
    const levels = { EASY: 0, MEDIUM: 0, HARD: 0 };
    for (const item of entry.doc.items) {
      if (!item.difficulty)
        throw new Error(`${entry.slug}: ${item.id} has no difficulty`);
      levels[item.difficulty === 'EXPERT' ? 'HARD' : item.difficulty]++;
    }
    total += entry.doc.items.length;
    console.log(
      `${entry.slug}: ${entry.doc.items.length} questions (${levels.EASY}/${levels.MEDIUM}/${levels.HARD}), published v${quiz.publishedVersion}${edits.length ? `, ${edits.length} admin changes` : ''}`,
    );
  }
  console.log(
    `Verified published question banks: ${files.length} banks, ${total} questions; all match the image catalogue`,
  );
}
