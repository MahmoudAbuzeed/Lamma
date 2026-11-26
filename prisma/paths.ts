import { existsSync } from 'fs';
import { dirname, resolve } from 'path';

/**
 * The repository root: the nearest folder with a package.json above this file.
 * Seeds run from `prisma/` under ts-node and from `dist/prisma/` in the image,
 * so paths to `contracts/` and `content/` start here, not at `__dirname`.
 */
export function repoRoot(): string {
  let dir = __dirname;
  while (!existsSync(resolve(dir, 'package.json'))) {
    const up = dirname(dir);
    if (up === dir)
      throw new Error('package.json not found above ' + __dirname);
    dir = up;
  }
  return dir;
}
