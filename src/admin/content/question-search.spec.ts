import { Prisma } from '@prisma/client';
import { foldSearch, foldSql, itemText, likeAnywhere } from './question-search';

describe('question search', () => {
  it('folds tashkil, tatweel, alef, yaa, taa marbuta, case and spaces', () => {
    expect(foldSearch('  إِلَـٰه  ')).toBe('اله');
    expect(foldSearch('آمنة على')).toBe('امنه علي');
    expect(foldSearch('ٱلقرآن')).toBe('القران');
    expect(foldSearch('World   CUP')).toBe('world cup');
  });

  it('matches a folded term anywhere, with LIKE signs taken literally', () => {
    expect(likeAnywhere('أهلاً')).toBe('%اهلا%');
    expect(likeAnywhere('100%_a\\b')).toBe('%100\\%\\_a\\\\b%');
  });

  it('folds in SQL with the same letters', () => {
    const sql = foldSql(Prisma.sql`x`);
    expect(sql.values).toEqual([
      '[\\u064B-\\u065F\\u0670\\u0640]',
      'أإآٱىة',
      'اااايه',
    ]);
  });

  it('reads every text of a question', () => {
    expect(
      itemText({
        prompt: { text: 'Q?' },
        explanation: 'E',
        hint: 'H',
        answer: { canonical: 'C', display: 'D', aliases: ['A1', 2] },
        input: { options: [{ text: 'O1' }, {}, { text: 'O2' }] },
      }),
    ).toBe('Q? E H C D O1 O2 A1');
    expect(itemText(null)).toBe('');
    expect(itemText({ prompt: {} })).toBe('');
  });
});
