import { DARE_CODE, newDareCode, outcomeOf, roundOfPlay } from './dares';

describe('dares', () => {
  it('makes codes nobody misreads', () => {
    for (let i = 0; i < 200; i++) expect(newDareCode()).toMatch(DARE_CODE);
    expect(DARE_CODE.test('ABCDEFG0')).toBe(false);
    expect(DARE_CODE.test('abcdefgh')).toBe(false);
    expect(DARE_CODE.test('ABCDEFGHJ')).toBe(false);
  });

  it('says who did better', () => {
    expect(outcomeOf(10, 9)).toBe('beaten');
    expect(outcomeOf(9, 10)).toBe('kept');
    expect(outcomeOf(9, 9)).toBe('tied');
  });

  describe('the questions of a round', () => {
    it('are those the server dealt, unanswered ones too', () => {
      expect(roundOfPlay(['b'], 3, ['a', 'b', 'c'])).toEqual(['a', 'b', 'c']);
    });

    it('are the answered ones when it dealt another and none is missing', () => {
      expect(roundOfPlay(['x', 'y'], 2, ['a', 'b'])).toEqual(['x', 'y']);
      expect(roundOfPlay(['x', 'y'], 2, null)).toEqual(['x', 'y']);
    });

    it('cannot be known otherwise', () => {
      expect(roundOfPlay(['x'], 2, ['a', 'b'])).toBeNull();
      expect(roundOfPlay([], 0, null)).toBeNull();
    });
  });
});
