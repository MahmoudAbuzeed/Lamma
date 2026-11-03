import { bingoSize, buildCard, countLines, lineBonus } from './bingo';

const pool = Array.from({ length: 30 }, (_, i) => `o${i}`);

describe('bingo', () => {
  it('clamps the card to what the pool can fill', () => {
    expect(bingoSize(25, 5)).toBe(5);
    expect(bingoSize(15, 5)).toBe(3);
    expect(bingoSize(8, 5)).toBe(2);
    expect(bingoSize(3, 5)).toBe(0);
  });

  it('is deterministic per seed and differs across seeds', () => {
    const a = buildCard('seed-a', 5, pool.slice(0, 25), pool);
    const b = buildCard('seed-a', 5, pool.slice(0, 25), pool);
    const c = buildCard('seed-b', 5, pool.slice(0, 25), pool);
    expect(a).toEqual(b);
    expect(a.cells).not.toEqual(c.cells);
    expect(new Set(a.cells).size).toBe(25);
  });

  it('prefers answers over decoys and fills with decoys when short', () => {
    const card = buildCard('s', 3, ['o1', 'o2', 'o3', 'o4'], pool);
    expect(card.cells).toHaveLength(9);
    for (const id of ['o1', 'o2', 'o3', 'o4']) expect(card.cells).toContain(id);
  });

  it('counts rows, columns and diagonals', () => {
    const card: ReturnType<typeof buildCard> = {
      size: 3,
      cells: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'],
    };
    expect(countLines(card, new Set(['a', 'b']))).toBe(0);
    expect(countLines(card, new Set(['a', 'b', 'c']))).toBe(1);
    expect(countLines(card, new Set(['a', 'd', 'g']))).toBe(1);
    expect(countLines(card, new Set(['a', 'e', 'i']))).toBe(1);
    expect(countLines(card, new Set(['c', 'e', 'g']))).toBe(1);
    expect(countLines(card, new Set(card.cells))).toBe(8);
  });

  it('bonus scales with the card size', () => {
    expect(lineBonus(5, 1000)).toBe(5000);
  });
});
