import { foldSearch, itemText } from './question-search';

describe('question search', () => {
  it('folds tashkil, tatweel, alef, yaa, taa marbuta, case and spaces', () => {
    expect(foldSearch('  إِلَـٰه  ')).toBe('اله');
    expect(foldSearch('آمنة على')).toBe('امنه علي');
    expect(foldSearch('ٱلقرآن')).toBe('القران');
    expect(foldSearch('World   CUP')).toBe('world cup');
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
