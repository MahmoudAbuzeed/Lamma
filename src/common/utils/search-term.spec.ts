import { searchQuery, searchTerm } from './search-term';

describe('searchTerm', () => {
  it('trims and drops empty input', () => {
    expect(searchTerm(undefined)).toBeUndefined();
    expect(searchTerm('')).toBeUndefined();
    expect(searchTerm('   ')).toBeUndefined();
    expect(searchTerm('  عواصم ')).toBe('عواصم');
  });

  it('caps the length', () => {
    expect(searchTerm('a'.repeat(300))).toHaveLength(100);
    expect(searchTerm('abcdef', 3)).toBe('abc');
  });

  it('describes the q query for swagger', () => {
    expect(searchQuery('Filter by title')).toEqual({
      name: 'q',
      required: false,
      type: String,
      description: 'Filter by title',
    });
  });
});
