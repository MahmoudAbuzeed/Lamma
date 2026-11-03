import { dedupeAliases, ruleAliases } from './aliases';

describe('ruleAliases', () => {
  it('joins and splits Arabic name particles', () => {
    expect(ruleAliases('عبد الله')).toContain('عبدالله');
    expect(ruleAliases('عبدالله')).toContain('عبد الله');
    expect(ruleAliases('أبو بكر')).toContain('أبوبكر');
  });
  it('strips a trailing parenthetical and handles hyphens', () => {
    expect(ruleAliases('The Godfather (1972)')).toContain('The Godfather');
    expect(ruleAliases('Jean-Paul')).toEqual(
      expect.arrayContaining(['Jean Paul', 'JeanPaul']),
    );
  });
  it('never returns the canonical itself', () => {
    expect(ruleAliases('القاهرة')).not.toContain('القاهرة');
  });
});

describe('dedupeAliases', () => {
  it('drops variants the matcher already folds', () => {
    const out = dedupeAliases(
      'القاهرة',
      ['كايرو'],
      [
        { text: 'القاهره', source: 'rule' },
        { text: 'Cairo', source: 'ai' },
        { text: 'كايرو', source: 'ai' },
        { text: 'Cairo', source: 'ai' },
      ],
    );
    expect(out).toEqual([{ text: 'Cairo', source: 'ai' }]);
  });
});
