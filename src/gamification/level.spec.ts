import { LEVEL_STEP_XP, levelForXp, levelInfo, xpForLevel } from './level';

describe('player level', () => {
  it('level L starts at 25 × L × (L − 1) XP', () => {
    expect(LEVEL_STEP_XP).toBe(50);
    expect([1, 2, 3, 4, 5, 10].map(xpForLevel)).toEqual([
      0, 50, 150, 300, 500, 2250,
    ]);
  });

  it.each([
    [0, 1, 0, 50],
    [49, 1, 49, 50],
    [50, 2, 0, 100],
    [149, 2, 99, 100],
    [150, 3, 0, 150],
    [299, 3, 149, 150],
    [300, 4, 0, 200],
    [2249, 9, 449, 450],
    [2250, 10, 0, 500],
  ])(
    '%i XP is level %i, %i into a level of %i',
    (xp, level, xpIntoLevel, xpForNextLevel) => {
      expect(levelForXp(xp)).toBe(level);
      expect(levelInfo(xp)).toEqual({ level, xpIntoLevel, xpForNextLevel });
    },
  );

  it('every XP total sits inside its level, and levels never go down', () => {
    const outside: number[] = [];
    const jumps: number[] = [];
    let previous = 1;
    for (let xp = 0; xp <= 130_000; xp += 1) {
      const level = levelForXp(xp);
      if (!(xpForLevel(level) <= xp && xp < xpForLevel(level + 1)))
        outside.push(xp);
      if (level !== previous && level !== previous + 1) jumps.push(xp);
      previous = level;
    }
    expect(outside).toEqual([]);
    expect(jumps).toEqual([]);
    expect(previous).toBeGreaterThan(70);
  });

  it('is exact on both sides of every boundary up to level 5000', () => {
    const wrong: number[] = [];
    for (let level = 2; level <= 5000; level += 1) {
      const start = xpForLevel(level);
      if (levelForXp(start) !== level || levelForXp(start - 1) !== level - 1)
        wrong.push(level);
    }
    expect(wrong).toEqual([]);
  });

  it('the bar always describes the current level', () => {
    for (const xp of [0, 1, 50, 51, 777, 2250, 99_999]) {
      const info = levelInfo(xp);
      expect(info.xpForNextLevel).toBe(
        xpForLevel(info.level + 1) - xpForLevel(info.level),
      );
      expect(info.xpIntoLevel).toBeGreaterThanOrEqual(0);
      expect(info.xpIntoLevel).toBeLessThan(info.xpForNextLevel);
      expect(xpForLevel(info.level) + info.xpIntoLevel).toBe(xp);
    }
  });

  it.each([
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    -1,
    -5000,
    undefined as unknown as number,
    null as unknown as number,
  ])('treats %p as no XP', (xp) => {
    expect(levelForXp(xp)).toBe(1);
    expect(levelInfo(xp)).toEqual({
      level: 1,
      xpIntoLevel: 0,
      xpForNextLevel: 50,
    });
  });

  it('holds for the largest XP the column and a double can carry', () => {
    const int4 = 2_147_483_647;
    expect(levelForXp(int4)).toBe(9268);
    expect(levelInfo(int4)).toEqual({
      level: 9268,
      xpIntoLevel: int4 - 2_147_163_900,
      xpForNextLevel: 463_400,
    });
    const huge = Number.MAX_SAFE_INTEGER;
    const level = levelForXp(huge);
    expect(xpForLevel(level)).toBeLessThanOrEqual(huge);
    expect(xpForLevel(level + 1)).toBeGreaterThan(huge);
  });
});
