import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, QuizFormat } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PUBLIC_STATUSES } from '../quiz/quiz.service';
import { CATEGORY_REF_SQL, type CategoryRef } from '../quiz/quiz-card';
import { coded } from '../i18n';
import {
  contentDifficultiesFor,
  type DifficultyLevel,
} from '../mode/difficulty';

const CARD = Prisma.sql`q."id", q."title", q."description", q."lang", q."format", q."categoryId", q."subcategoryId", q."tags", q."difficulty", q."status", q."itemCount", q."drawCount", q."estimatedSeconds", q."coverMediaId", q."isPremium", q."plays", q."avgScorePct", q."ratingSum", q."ratingCount", q."favoritesCount", q."publishedAt", u."id" AS "authorId", u."name" AS "authorName", u."username" AS "authorUsername", u."avatarUrl" AS "authorAvatarUrl", ${CATEGORY_REF_SQL}`;

export interface QuizCardRow {
  id: string;
  title: string;
  description: string | null;
  lang: string;
  format: QuizFormat;
  categoryId: string | null;
  subcategoryId: string | null;
  tags: string[];
  difficulty: string;
  status: string;
  itemCount: number;
  drawCount: number | null;
  estimatedSeconds: number | null;
  coverMediaId: string | null;
  isPremium: boolean;
  plays: number;
  avgScorePct: number | null;
  ratingSum: number;
  ratingCount: number;
  favoritesCount: number;
  publishedAt: Date | null;
  authorId: string;
  authorName: string;
  authorUsername: string | null;
  authorAvatarUrl: string | null;
  category: CategoryRef | null;
  score?: number;
}

function shape(rows: QuizCardRow[]) {
  return rows.map(
    ({ authorId, authorName, authorUsername, authorAvatarUrl, ...q }) => ({
      ...q,
      author: {
        id: authorId,
        name: authorName,
        username: authorUsername,
        avatarUrl: authorAvatarUrl,
      },
    }),
  );
}

@Injectable()
export class DiscoveryService {
  constructor(private readonly prisma: PrismaService) {}

  /** Trigram similarity on title + description, exact tag hits boosted. */
  async search(
    q: string,
    opts: {
      lang?: string;
      format?: QuizFormat;
      /** Several formats at once (what a party can play). */
      formats?: QuizFormat[];
      categoryId?: string;
      limit?: number;
    },
  ) {
    const formats = opts.formats?.length ? opts.formats : null;
    const term = q.trim().slice(0, 100);
    if (term.length < 2) return { items: [], query: term };
    const requested = Math.trunc(opts.limit ?? 20);
    const limit =
      Number.isFinite(requested) && requested >= 1
        ? Math.min(requested, 50)
        : 20;
    const rows = await this.prisma.$queryRaw<QuizCardRow[]>`
      SELECT ${CARD},
             GREATEST(similarity(q."title", ${term}), similarity(COALESCE(q."description", ''), ${term}) * 0.7)
               + CASE WHEN ${term} = ANY(q."tags") THEN 0.5 ELSE 0 END
               + CASE WHEN q."title" ILIKE ${'%' + term + '%'} THEN 0.3 ELSE 0 END AS "score"
      FROM "Quiz" q JOIN "User" u ON u."id" = q."authorId"
      WHERE q."status"::text = ANY(${PUBLIC_STATUSES})
        AND (${opts.lang ?? null}::text IS NULL OR q."lang" = ${opts.lang ?? null})
        AND (${opts.format ?? null}::text IS NULL OR q."format"::text = ${opts.format ?? null})
        AND (${formats}::text[] IS NULL OR q."format"::text = ANY(${formats}::text[]))
        AND (${opts.categoryId ?? null}::text IS NULL OR q."categoryId" = ${opts.categoryId ?? null})
        AND (q."title" % ${term} OR q."title" ILIKE ${'%' + term + '%'} OR COALESCE(q."description", '') ILIKE ${'%' + term + '%'} OR ${term} = ANY(q."tags"))
      ORDER BY "score" DESC, q."plays" DESC
      LIMIT ${limit}`;
    return { items: shape(rows), query: term };
  }

  /**
   * Home feed sections. `country` personalizes "near you", `userId` powers "for you".
   * Never a premium pack: the app shows those in a section of their own.
   */
  async discover(lang: string, country?: string | null, userId?: string) {
    const [featured, popular, fresh, nearYou, forYou] = await Promise.all([
      this.section(
        Prisma.sql`q."status" = 'FEATURED' AND q."lang" = ${lang}`,
        Prisma.sql`q."featuredAt" DESC`,
        10,
      ),
      this.section(
        Prisma.sql`q."status"::text = ANY(${PUBLIC_STATUSES}) AND q."lang" = ${lang}`,
        Prisma.sql`q."plays" DESC, q."publishedAt" DESC NULLS LAST`,
        10,
      ),
      this.section(
        Prisma.sql`q."status"::text = ANY(${PUBLIC_STATUSES}) AND q."lang" = ${lang}`,
        Prisma.sql`q."publishedAt" DESC NULLS LAST`,
        10,
      ),
      country ? this.nearYou(lang, country) : Promise.resolve([]),
      userId ? this.forYou(lang, userId) : Promise.resolve([]),
    ]);
    return { featured, popular, new: fresh, nearYou, forYou };
  }

  private async section(where: Prisma.Sql, orderBy: Prisma.Sql, limit: number) {
    const rows = await this.prisma.$queryRaw<QuizCardRow[]>`
      SELECT ${CARD} FROM "Quiz" q JOIN "User" u ON u."id" = q."authorId"
      WHERE NOT q."isPremium" AND ${where} ORDER BY ${orderBy} LIMIT ${limit}`;
    return shape(rows);
  }

  /** Most played in the last 30 days by players from the same country. */
  private async nearYou(lang: string, country: string) {
    const rows = await this.prisma.$queryRaw<QuizCardRow[]>`
      SELECT ${CARD}, COUNT(p."id")::int AS "score"
      FROM "QuizPlay" p
      JOIN "User" pu ON pu."id" = p."userId" AND pu."country" = ${country}
      JOIN "Quiz" q ON q."id" = p."quizId"
      JOIN "User" u ON u."id" = q."authorId"
      WHERE p."createdAt" > NOW() - INTERVAL '30 days' AND NOT q."isPremium" AND q."status"::text = ANY(${PUBLIC_STATUSES}) AND q."lang" = ${lang}
      GROUP BY q."id", u."id" ORDER BY "score" DESC LIMIT 10`;
    return shape(rows);
  }

  /** Quizzes in the categories the user plays most that they have not played yet. */
  private async forYou(lang: string, userId: string) {
    const rows = await this.prisma.$queryRaw<QuizCardRow[]>`
      WITH affinity AS (
        SELECT q."categoryId", COUNT(*) AS n FROM "QuizPlay" p JOIN "Quiz" q ON q."id" = p."quizId"
        WHERE p."userId" = ${userId} AND q."categoryId" IS NOT NULL GROUP BY q."categoryId" ORDER BY n DESC LIMIT 3
      )
      SELECT ${CARD} FROM "Quiz" q JOIN "User" u ON u."id" = q."authorId"
      WHERE q."status"::text = ANY(${PUBLIC_STATUSES}) AND q."lang" = ${lang}
        AND NOT q."isPremium"
        AND q."categoryId" IN (SELECT "categoryId" FROM affinity)
        AND NOT EXISTS (SELECT 1 FROM "QuizPlay" p2 WHERE p2."quizId" = q."id" AND p2."userId" = ${userId})
      ORDER BY q."plays" DESC LIMIT 10`;
    return shape(rows);
  }

  /**
   * A level is a preference: when nothing is tagged with it, any quiz will do.
   * Never a premium pack: a surprise must open for whoever asked.
   */
  async random(
    lang?: string,
    format?: QuizFormat,
    difficulty?: DifficultyLevel,
  ) {
    let rows = difficulty
      ? await this.randomRows(
          lang,
          format,
          contentDifficultiesFor(difficulty).map(String),
        )
      : [];
    if (!rows.length) rows = await this.randomRows(lang, format, null);
    if (!rows.length) throw new NotFoundException(coded('NO_QUIZZES_YET'));
    return shape(rows)[0];
  }

  private randomRows(
    lang: string | undefined,
    format: QuizFormat | undefined,
    difficulties: string[] | null,
  ) {
    return this.prisma.$queryRaw<QuizCardRow[]>`
      SELECT ${CARD} FROM "Quiz" q JOIN "User" u ON u."id" = q."authorId"
      WHERE q."status"::text = ANY(${PUBLIC_STATUSES}) AND NOT q."isPremium"
        AND (${lang ?? null}::text IS NULL OR q."lang" = ${lang ?? null})
        AND (${format ?? null}::text IS NULL OR q."format"::text = ${format ?? null})
        AND (${difficulties}::text[] IS NULL OR q."difficulty"::text = ANY(${difficulties}))
      ORDER BY random() LIMIT 1`;
  }

  async creator(username: string) {
    const user = await this.prisma.user.findUnique({
      where: { username },
      select: {
        id: true,
        name: true,
        username: true,
        avatarUrl: true,
        bio: true,
        country: true,
        createdAt: true,
        trustLevel: true,
      },
    });
    if (!user) throw new NotFoundException(coded('CREATOR_NOT_FOUND'));
    const [quizzes, totals] = await Promise.all([
      this.section(
        Prisma.sql`q."authorId" = ${user.id} AND q."status"::text = ANY(${PUBLIC_STATUSES})`,
        Prisma.sql`q."publishedAt" DESC NULLS LAST`,
        50,
      ),
      this.prisma.quiz.aggregate({
        where: { authorId: user.id, status: { in: PUBLIC_STATUSES } },
        _sum: { plays: true, favoritesCount: true },
        _count: true,
      }),
    ]);
    return {
      ...user,
      quizzes,
      totals: {
        quizzes: totals._count,
        plays: totals._sum.plays ?? 0,
        favorites: totals._sum.favoritesCount ?? 0,
      },
    };
  }
}
