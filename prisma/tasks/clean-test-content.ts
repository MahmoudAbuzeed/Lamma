import { PrismaClient } from '@prisma/client';

/**
 * `npm run db:clean-test-content`: removes test quizzes from a dev database so
 * it shows what launch shows. That is the golden fixtures, the smoke-test
 * quizzes, and the "Live …" quizzes the app's live tests create as dev users.
 * Their plays, ratings and daily picks go with them (every relation cascades).
 */
async function main() {
  if (process.env.NODE_ENV === 'production')
    throw new Error('Refusing to delete quizzes in production.');
  const prisma = new PrismaClient();
  try {
    const quizzes = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT q."id" FROM "Quiz" q JOIN "User" u ON u."id" = q."authorId"
      WHERE EXISTS (SELECT 1 FROM unnest(q."tags") t WHERE t LIKE 'fixture:%')
         OR q."tags" && ARRAY['smoke', 'smoke-helpers']::text[]
         OR (q."title" LIKE 'Live %' AND u."email" LIKE '%@dev.local')`;
    const removed = await prisma.quiz.deleteMany({
      where: { id: { in: quizzes.map((q) => q.id) } },
    });
    const media = await prisma.mediaAsset.deleteMany({
      where: {
        OR: [
          { id: { startsWith: 'fx-img-' } },
          { id: { startsWith: 'fx-aud-' } },
        ],
      },
    });
    console.log(
      `Removed ${removed.count} test quizzes and ${media.count} placeholder media rows.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
