/**
 * Reads the Quran text the ayah rules work from (content/quran) and keeps its
 * index for the life of the process. The only file access in this folder.
 */
import { existsSync, readFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { AyahIndex, buildAyahIndex } from './ayah';

/** From the repository root. The Docker image carries `content/` beside `dist/`. */
export const QURAN_TEXT_PATH = 'content/quran/quran-simple-plain.txt';

/** The text's source, to be named wherever it is shown (its licence asks for this). */
export const QURAN_TEXT_CREDIT = {
  name: 'Tanzil Quran Text (Simple Plain, version 1.1)',
  url: 'https://tanzil.net',
  license: 'Creative Commons Attribution 3.0',
} as const;

/** The nearest folder above this file that holds a package.json: `src/` under ts-node, `dist/src/` in the image. */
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

let cached: AyahIndex | undefined;

/** The index of the mushaf, built on first use (about a tenth of a second). */
export function quranIndex(): AyahIndex {
  cached ??= buildAyahIndex(
    readFileSync(resolve(repoRoot(), QURAN_TEXT_PATH), 'utf8'),
  );
  return cached;
}
