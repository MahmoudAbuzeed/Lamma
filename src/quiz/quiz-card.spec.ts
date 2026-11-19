import { CATEGORY_REF_SELECT, CATEGORY_REF_SQL } from './quiz-card';

describe('quiz card category', () => {
  const keys = Object.keys(CATEGORY_REF_SELECT);
  const text = CATEGORY_REF_SQL.sql;

  it('selects id, slug, both names and the icon', () => {
    expect([...keys].sort()).toEqual([
      'icon',
      'id',
      'nameAr',
      'nameEn',
      'slug',
    ]);
    expect(Object.values(CATEGORY_REF_SELECT).every((v) => v === true)).toBe(
      true,
    );
  });

  it('the raw-SQL object carries every selected field under the same key, and nothing else', () => {
    for (const key of keys) expect(text).toContain(`'${key}', c."${key}"`);
    expect(text.match(/'\w+', c\."\w+"/g)).toHaveLength(keys.length);
  });

  it('is one scalar subquery on the quiz alias, named category, with no bound values', () => {
    expect(CATEGORY_REF_SQL.values).toEqual([]);
    expect(text).toMatch(
      /^\(SELECT json_build_object\(.+\) FROM "Category" c WHERE c\."id" = q\."categoryId"\) AS "category"$/,
    );
  });
});
