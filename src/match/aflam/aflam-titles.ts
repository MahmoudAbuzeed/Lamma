/**
 * Lamma's own list of titles for Aflam (content/aflam/titles.json), read once
 * and kept for the life of the process.
 */
import { existsSync, readFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { normalize } from '../../answer-match/normalize';
import type { DifficultyLevel } from '../../mode/difficulty';
import type { AflamTitle } from './aflam.types';

/** From the repository root. The Docker image carries `content/` beside `dist/`. */
export const AFLAM_TITLES_PATH = 'content/aflam/titles.json';

/** The nearest folder above this file that holds a package.json. */
function repoRoot(): string {
  let dir = __dirname;
  while (!existsSync(resolve(dir, 'package.json'))) {
    const up = dirname(dir);
    if (up === dir)
      throw new Error(`package.json not found above ${__dirname}`);
    dir = up;
  }
  return dir;
}

export function readAflamTitles(): AflamTitle[] {
  return JSON.parse(
    readFileSync(resolve(repoRoot(), AFLAM_TITLES_PATH), 'utf8'),
  ) as AflamTitle[];
}

/** Levels to draw from, the wanted one first. */
const NEAREST: Record<DifficultyLevel, DifficultyLevel[]> = {
  EASY: ['EASY', 'MEDIUM', 'HARD'],
  MEDIUM: ['MEDIUM', 'EASY', 'HARD'],
  HARD: ['HARD', 'MEDIUM', 'EASY'],
};

function shuffled<T>(items: T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export class AflamTitles {
  private readonly byIdMap: Map<string, AflamTitle>;
  private readonly byKey: Map<string, AflamTitle>;

  constructor(private readonly titles: AflamTitle[]) {
    this.byIdMap = new Map(titles.map((t) => [t.id, t]));
    this.byKey = new Map(titles.map((t) => [normalize(t.title), t]));
  }

  get size(): number {
    return this.titles.length;
  }

  byId(id: string): AflamTitle | null {
    return this.byIdMap.get(id) ?? null;
  }

  /** The list entry a typed title names, whatever its hamzas and tashkil. */
  named(title: string): AflamTitle | null {
    return this.byKey.get(normalize(title)) ?? null;
  }

  /**
   * `n` titles to offer a picking team: of the wanted level first, then of
   * the nearest levels, never one in `exclude`. When the list runs out the
   * excluded titles come back rather than nothing.
   */
  suggest(o: {
    level: DifficultyLevel;
    exclude?: Iterable<string>;
    n: number;
    rng?: () => number;
  }): AflamTitle[] {
    const rng = o.rng ?? Math.random;
    const exclude = new Set(o.exclude ?? []);
    const out: AflamTitle[] = [];
    for (const pool of [
      this.titles.filter((t) => !exclude.has(t.id)),
      this.titles.filter((t) => exclude.has(t.id)),
    ])
      for (const level of NEAREST[o.level])
        for (const t of shuffled(
          pool.filter((x) => x.level === level),
          rng,
        )) {
          if (out.length >= o.n) return out;
          out.push(t);
        }
    return out;
  }
}

let cached: AflamTitles | undefined;

export function aflamTitles(): AflamTitles {
  cached ??= new AflamTitles(readAflamTitles());
  return cached;
}
