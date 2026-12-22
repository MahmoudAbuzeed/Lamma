import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** The last page an admin list serves; past it, narrow the filters. */
export const PAGE_MAX = 10_000;
/** The most rows one page holds (the catalogue's quizzes, about 120, fit in one). */
export const PAGE_SIZE_MAX = 200;

/** `?page=` (from 0) and `?pageSize=` of an admin list. */
export class PageQuery {
  @ApiPropertyOptional({
    type: 'integer',
    minimum: 0,
    maximum: PAGE_MAX,
    description: 'From 0',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(PAGE_MAX)
  page?: number;

  @ApiPropertyOptional({
    type: 'integer',
    minimum: 1,
    maximum: PAGE_SIZE_MAX,
    description: "Rows a page; the list's own size when absent",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PAGE_SIZE_MAX)
  pageSize?: number;
}

/** The rows to skip and take for a page; `pageSize` falls back to the list's own. */
export function pageWindow(q: PageQuery, defaultSize: number) {
  const page = q.page ?? 0;
  const pageSize = q.pageSize ?? defaultSize;
  return { page, pageSize, skip: page * pageSize, take: pageSize };
}

/**
 * A list the released app pages by cursor (`{ items, nextCursor }`) and the
 * admin pages page by number: `?cursor=` wins over `?page=`, and every answer
 * carries `nextCursor` beside `total`, `page` and `pageSize`.
 */
export class PageOrCursorQuery extends PageQuery {
  @ApiPropertyOptional({
    description: "The previous answer's `nextCursor`; wins over `page`",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  cursor?: string;
}

/**
 * `pageWindow` for a `PageOrCursorQuery` listed by row id: `rows` spreads into
 * `findMany`, and takes one row more than a page to tell whether one follows.
 */
export function pageOrCursorWindow(q: PageOrCursorQuery, defaultSize: number) {
  const window = pageWindow(q, defaultSize);
  return {
    ...window,
    rows: {
      ...(q.cursor
        ? { cursor: { id: q.cursor }, skip: 1 }
        : { skip: window.skip }),
      take: window.take + 1,
    },
  };
}

/** Drops the extra row `pageOrCursorWindow` asked for; its last row is the next cursor. */
export function withNextCursor<T extends { id: string }>(
  rows: T[],
  pageSize: number,
) {
  const hasMore = rows.length > pageSize;
  const items = hasMore ? rows.slice(0, pageSize) : rows;
  return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
}
