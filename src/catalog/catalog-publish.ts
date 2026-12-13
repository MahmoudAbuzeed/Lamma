import { Prisma } from '@prisma/client';
import { estimateSeconds } from '../quiz/estimate';
import { computeAnswerKeys, QuizDocument } from '../quiz/quiz-document';
import { contentHash } from '../studio/draft-coerce';
import type { CatalogEntry } from './catalog';

/**
 * Publishing a catalogue quiz's document: shared by the seed (a file changed)
 * and the admin pages (a question edited or removed), so both write versions
 * the same way and never at the same time.
 */

/** Advisory-lock namespace for catalogue quizzes (`CRON_LOCK.NAMESPACE` is 71). */
const CATALOG_LOCK_NAMESPACE = 72;

/** Key order made stable, so a document read back from the database compares equal. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map(
        (k) =>
          `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`,
      )
      .join(',')}}`;
  return JSON.stringify(value);
}

/**
 * Holds the catalogue quiz [slug] until the transaction ends: the seed and an
 * admin's change each read the changes, build the document and publish it
 * under this lock, so neither publishes a document missing the other's work.
 */
export async function lockCatalogSlug(
  tx: Prisma.TransactionClient,
  slug: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CATALOG_LOCK_NAMESPACE}::int, hashtext(${slug}))`;
}

/** The fields of a quiz row that follow its document. */
export function catalogDocFields(entry: CatalogEntry) {
  const { file, doc } = entry;
  return {
    itemCount: doc.items.length,
    // A question bank is played a round at a time, never its whole pool.
    estimatedSeconds: estimateSeconds(
      file.drawCount
        ? { ...doc, items: doc.items.slice(0, file.drawCount) }
        : doc,
    ),
    contentHash: contentHash(doc),
  };
}

/** The document of the quiz's published version; null before its first. */
export async function publishedCatalogDoc(
  tx: Prisma.TransactionClient,
  quizId: string,
): Promise<unknown> {
  const quiz = await tx.quiz.findUniqueOrThrow({
    where: { id: quizId },
    select: { publishedVersion: true },
  });
  const row = await tx.quizVersion.findUnique({
    where: {
      quizId_version: { quizId, version: quiz.publishedVersion },
    },
    select: { doc: true },
  });
  return row?.doc ?? null;
}

/**
 * Publishes [doc] as the quiz's next version, the way `QuizService.publish`
 * does: the draft row becomes the published version and a new draft follows,
 * so a match already running keeps its version. Returns the version published.
 */
export async function publishCatalogVersion(
  tx: Prisma.TransactionClient,
  quizId: string,
  doc: QuizDocument,
  fields: Prisma.QuizUncheckedUpdateInput,
): Promise<number> {
  const { draftVersion: version } = await tx.quiz.findUniqueOrThrow({
    where: { id: quizId },
    select: { draftVersion: true },
  });
  const json = doc as unknown as Prisma.InputJsonValue;
  const published = {
    doc: json,
    answerKeys: computeAnswerKeys(doc) as unknown as Prisma.InputJsonValue,
    itemCount: doc.items.length,
    publishedAt: new Date(),
  };
  await tx.quizVersion.upsert({
    where: { quizId_version: { quizId, version } },
    update: published,
    create: { quizId, version, ...published },
  });
  await tx.quizVersion.create({
    data: {
      quizId,
      version: version + 1,
      doc: json,
      itemCount: doc.items.length,
    },
  });
  await tx.quiz.update({
    where: { id: quizId },
    data: { ...fields, publishedVersion: version, draftVersion: version + 1 },
  });
  return version;
}

/** Interactive-transaction limits for work on a large bank (a pool of thousands is megabytes of JSON). */
export const CATALOG_TX = { maxWait: 30_000, timeout: 120_000 } as const;
