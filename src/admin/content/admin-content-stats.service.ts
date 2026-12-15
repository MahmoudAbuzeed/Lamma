import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { LAMMA_AI_USERNAME, LAMMA_USERNAME } from '../../pack/pack.constants';
import { CatalogIndex, IS_CATALOG, LIVE } from './catalog-index';
import {
  contentStats,
  type ContentStats,
  type ItemGroupRow,
  type OutsideRow,
} from './content-stats';

/**
 * Counts the content for the admin pages' statistics, from the published
 * versions (what players get, the admins' changes included). The catalogue's
 * questions come from the in-memory index, so a reading costs a few small
 * queries.
 */
@Injectable()
export class AdminContentStatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly index: CatalogIndex,
  ) {}

  async stats(): Promise<ContentStats> {
    const [quizzes, edits, categories, outside] = await Promise.all([
      this.index.quizzes(),
      // A question put in a quiz from another is among its questions, and
      // is neither rewritten nor taken out.
      this.prisma.catalogQuestionEdit.groupBy({
        by: ['slug', 'removed'],
        where: { added: false },
        _count: { _all: true },
      }),
      this.prisma.category.findMany({
        orderBy: [{ order: 'asc' }, { slug: 'asc' }],
        select: {
          id: true,
          slug: true,
          nameAr: true,
          nameEn: true,
          subcategories: {
            orderBy: [{ order: 'asc' }, { slug: 'asc' }],
            select: { id: true, slug: true, nameAr: true, nameEn: true },
          },
        },
      }),
      this.prisma.$queryRaw<OutsideRow[]>`
        SELECT q.status,
          CASE u.username WHEN ${LAMMA_USERNAME} THEN 'house'
            WHEN ${LAMMA_AI_USERNAME} THEN 'ai' ELSE 'players' END AS source,
          q."isAiGenerated" AS "aiMade",
          count(*)::int AS quizzes,
          COALESCE(sum(v."itemCount"), 0)::int AS questions
        FROM "Quiz" q
        JOIN "User" u ON u.id = q."authorId"
        JOIN "QuizVersion" v ON v."quizId" = q.id AND v.version = q."publishedVersion"
        WHERE ${LIVE} AND NOT ${IS_CATALOG}
        GROUP BY 1, 2, 3`,
    ]);

    const items: ItemGroupRow[] = [];
    for (const quiz of quizzes) {
      const groups = new Map<string, ItemGroupRow>();
      for (const q of quiz.questions) {
        const key = `${q.level}|${q.kind}|${q.picture}`;
        const group = groups.get(key);
        if (group) group.n++;
        else
          groups.set(key, {
            quizId: quiz.id,
            level: q.level,
            kind: q.kind,
            picture: q.picture,
            n: 1,
          });
      }
      items.push(...groups.values());
    }

    return contentStats({
      quizzes,
      items,
      edits: edits.map((e) => ({
        slug: e.slug,
        removed: e.removed,
        n: e._count._all,
      })),
      categories,
      outside,
    });
  }
}
