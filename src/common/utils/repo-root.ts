import { existsSync } from 'fs';
import { dirname, resolve } from 'path';

/**
 * The nearest folder above [from] that holds a package.json: the repository
 * under ts-node, `/app` in the image, which carries `content/` and
 * `contracts/` beside `dist/`.
 */
export function repoRoot(from: string = __dirname): string {
  let dir = from;
  while (!existsSync(resolve(dir, 'package.json'))) {
    const up = dirname(dir);
    if (up === dir) throw new Error(`package.json not found above ${from}`);
    dir = up;
  }
  return dir;
}
