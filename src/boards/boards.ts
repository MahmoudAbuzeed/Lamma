import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { repoRoot } from '../common/utils/repo-root';
import type { BoardGame } from '../mode/mode-rules';

/**
 * The games with no quiz. The server deals a board and judges every move on
 * it, in a room (`src/match/board`) and for a player alone
 * (`boards.service.ts`); what the two share is here and in one file per game.
 */
export const BOARDS_DIR = 'content/boards';

/** Each game's own switch, read with `isExplicitlyEnabled`. */
export const BOARD_FLAGS: Record<BoardGame, string> = {
  'quick-eye': 'game_quick_eye',
  'spot-the-difference': 'game_spot_difference',
  'memory-pairs': 'game_memory_pairs',
  'draw-and-guess': 'game_draw_guess',
};

const files = new Map<string, unknown>();

/** A file of `content/boards`, read once. */
export function boardContent<T>(name: string, empty: T): T {
  if (!files.has(name)) {
    const path = resolve(repoRoot(__dirname), BOARDS_DIR, name);
    files.set(
      name,
      existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : empty,
    );
  }
  return files.get(name) as T;
}

export type Rng = () => number;

export function shuffled<T>(items: readonly T[], rng: Rng): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
