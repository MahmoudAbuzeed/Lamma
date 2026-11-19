/**
 * Player level from lifetime XP. Leaving level L costs `LEVEL_STEP_XP × L`, so
 * level L starts at `LEVEL_STEP_XP / 2 × L × (L − 1)` total XP: level 2 at 50,
 * 3 at 150, 4 at 300, 5 at 500, 10 at 2,250. The API returns the result; the
 * app never derives a level from XP, so the curve can change here alone.
 */
export const LEVEL_STEP_XP = 50;

export interface LevelInfo {
  level: number;
  /** XP earned since the current level started. */
  xpIntoLevel: number;
  /** Size of the current level: the bar is `xpIntoLevel / xpForNextLevel`. */
  xpForNextLevel: number;
}

/** Total XP at which `level` starts; level 1 starts at 0. */
export function xpForLevel(level: number): number {
  return (LEVEL_STEP_XP / 2) * level * (level - 1);
}

function usableXp(xp: number): number {
  return Number.isFinite(xp) && xp > 0 ? xp : 0;
}

export function levelForXp(xp: number): number {
  const total = usableXp(xp);
  let level = Math.floor((1 + Math.sqrt(1 + (8 * total) / LEVEL_STEP_XP)) / 2);
  // The square root can land a hair either side of a boundary; integers settle it.
  while (xpForLevel(level + 1) <= total) level += 1;
  while (level > 1 && xpForLevel(level) > total) level -= 1;
  return level;
}

export function levelInfo(xp: number): LevelInfo {
  const total = usableXp(xp);
  const level = levelForXp(total);
  return {
    level,
    xpIntoLevel: total - xpForLevel(level),
    xpForNextLevel: LEVEL_STEP_XP * level,
  };
}
