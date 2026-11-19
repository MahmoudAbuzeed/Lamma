import { Prisma } from '@prisma/client';

/** The category object every quiz card carries next to its `categoryId`. */
export const CATEGORY_REF_SELECT = {
  id: true,
  slug: true,
  nameAr: true,
  nameEn: true,
  icon: true,
} satisfies Prisma.CategorySelect;

export type CategoryRef = Prisma.CategoryGetPayload<{
  select: typeof CATEGORY_REF_SELECT;
}>;

/**
 * The same object for raw-SQL cards that alias "Quiz" as `q`. A scalar
 * subquery rather than a JOIN: it is NULL for a quiz without a category and
 * leaves the FROM and GROUP BY clauses of the query around it alone.
 */
export const CATEGORY_REF_SQL = Prisma.sql`(SELECT json_build_object('id', c."id", 'slug', c."slug", 'nameAr', c."nameAr", 'nameEn', c."nameEn", 'icon', c."icon") FROM "Category" c WHERE c."id" = q."categoryId") AS "category"`;
