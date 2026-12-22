import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  PAGE_MAX,
  PAGE_SIZE_MAX,
  PageOrCursorQuery,
  PageQuery,
  pageOrCursorWindow,
  pageWindow,
  withNextCursor,
} from './pagination';

const errors = (query: Record<string, unknown>) =>
  validateSync(plainToInstance(PageQuery, query)).map((e) => e.property);

describe('pageWindow', () => {
  it('starts at the first page with the list’s own size', () => {
    expect(pageWindow({}, 30)).toEqual({
      page: 0,
      pageSize: 30,
      skip: 0,
      take: 30,
    });
  });

  it('skips the pages before the one asked for', () => {
    expect(pageWindow({ page: 3, pageSize: 25 }, 30)).toEqual({
      page: 3,
      pageSize: 25,
      skip: 75,
      take: 25,
    });
  });
});

describe('PageQuery', () => {
  it('reads numbers from the query string', () => {
    const q = plainToInstance(PageQuery, { page: '2', pageSize: '50' });
    expect(q).toEqual({ page: 2, pageSize: 50 });
    expect(validateSync(q)).toEqual([]);
  });

  it('refuses a page before the first or past the last served', () => {
    expect(errors({ page: '-1' })).toEqual(['page']);
    expect(errors({ page: String(PAGE_MAX + 1) })).toEqual(['page']);
    expect(errors({ page: '1.5' })).toEqual(['page']);
  });

  it('refuses an empty page or one larger than the most a page holds', () => {
    expect(errors({ pageSize: '0' })).toEqual(['pageSize']);
    expect(errors({ pageSize: String(PAGE_SIZE_MAX + 1) })).toEqual([
      'pageSize',
    ]);
    expect(errors({ pageSize: String(PAGE_SIZE_MAX) })).toEqual([]);
  });
});

describe('pageOrCursorWindow', () => {
  it('skips by page number without a cursor, one row past the page', () => {
    expect(pageOrCursorWindow({ page: 2 }, 30)).toEqual({
      page: 2,
      pageSize: 30,
      skip: 60,
      take: 30,
      rows: { skip: 60, take: 31 },
    });
  });

  it('continues after the cursor row when one is given, whatever the page', () => {
    expect(pageOrCursorWindow({ cursor: 'r9', page: 4 }, 30).rows).toEqual({
      cursor: { id: 'r9' },
      skip: 1,
      take: 31,
    });
  });

  it('takes a cursor from the query string beside the page', () => {
    const q = plainToInstance(PageOrCursorQuery, { cursor: 'r9', page: '1' });
    expect(validateSync(q)).toEqual([]);
    expect(q).toEqual({ cursor: 'r9', page: 1 });
  });
});

describe('withNextCursor', () => {
  const rows = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `r${i}` }));

  it('names the last row of a full page when another row follows', () => {
    expect(withNextCursor(rows(4), 3)).toEqual({
      items: rows(3),
      nextCursor: 'r2',
    });
  });

  it('has no next cursor on the last page', () => {
    expect(withNextCursor(rows(3), 3)).toEqual({
      items: rows(3),
      nextCursor: null,
    });
    expect(withNextCursor([], 3)).toEqual({ items: [], nextCursor: null });
  });
});
