import { gridSlots } from './grid';

describe('gridSlots', () => {
  it('numbers a 3x3 with a centre block like a crossword', () => {
    const { numbers, slots } = gridSlots(3, 3, [
      { row: 1, col: 1, block: true },
    ]);
    expect(numbers).toEqual([
      { row: 0, col: 0, number: 1 },
      { row: 0, col: 2, number: 2 },
      { row: 2, col: 0, number: 3 },
    ]);
    expect(
      slots.map((s) => `${s.number}${s.direction[0]}:${s.length}`),
    ).toEqual(['1a:3', '1d:3', '2d:3', '3a:3']);
  });
  it('ignores single-cell runs', () => {
    const { slots } = gridSlots(1, 3, [{ row: 0, col: 1, block: true }]);
    expect(slots).toEqual([]);
  });
});
