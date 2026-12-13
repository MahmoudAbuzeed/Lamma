import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CATALOG_TAG_PREFIX } from '../../catalog/catalog';
import { LAMMA_AI_USERNAME, LAMMA_USERNAME } from '../../pack/pack.constants';
import {
  contentStats,
  type CatalogQuizRow,
  type ContentStats,
  type ItemGroupRow,
  type OutsideRow,
} from './content-stats';

const IS_CATALOG = Prisma.sql`EXISTS (SELECT 1 FROM unnest(q.tags) AS t WHERE t LIKE ${`${CATALOG_TAG_PREFIX}%`})`;

/** What players can get: published and not removed. */
const LIVE = Prisma.sql`q.status <> 'REMOVED' AND q."publishedVersion" > 0`;

/**
 * Counts the content for the admin pages' statistics, from the published
 * versions (what players get, the admins' changes included). About 70 ms
 * over the whole catalogue (39k questions), so it is read live.
 */
@Injectable()
export class AdminContentStatsService {
  constructor(private readonly prisma: PrismaService) {}

  async stats(): Promise<ContentStats> {
    const [quizzes, items, edits, categories, outside] = await Promise.all([
      this.prisma.$queryRaw<CatalogQuizRow[]>`
        SELECT q.id, q.title, q.lang, q.format, q.status, q."drawCount",
          q."categoryId", q."subcategoryId", q.plays,
          (SELECT substr(t, ${CATALOG_TAG_PREFIX.length + 1}::int) FROM unnest(q.tags) AS t
            WHERE t LIKE ${`${CATALOG_TAG_PREFIX}%`} LIMIT 1) AS slug
        FROM "Quiz" q
        WHERE ${LIVE} AND ${IS_CATALOG}`,
      this.prisma.$queryRaw<ItemGroupRow[]>`
        SELECT q.id AS "quizId",
          COALESCE(e.item->>'difficulty', q.difficulty::text) AS level,
          COALESCE(e.item->'input'->>'kind', '') AS kind,
          jsonb_path_exists(e.item, 'strict $.**.mediaId') AS picture,
          count(*)::int AS n
        FROM "Quiz" q
        JOIN "QuizVersion" v ON v."quizId" = q.id AND v.version = q."publishedVersion"
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(v.doc->'items') = 'array' THEN v.doc->'items' ELSE '[]'::jsonb END
        ) AS e(item)
        WHERE ${LIVE} AND ${IS_CATALOG}
        GROUP BY 1, 2, 3, 4`,
      this.prisma.catalogQuestionEdit.groupBy({
        by: ['slug', 'removed'],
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
