import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';
import type { AssetUrl } from './landing.page';

/** `site/` at the repo root; `nest build` copies it beside the compiled code (nest-cli.json). */
export const SITE_DIR = resolve(__dirname, '../../../site');

/** Where the files of `site/` are served, outside the `/api` prefix. */
export const SITE_PREFIX = '/site/';

/** A request that names a file's hash can be kept for good; one that does not is asked again within a day. */
export const siteCacheControl = (versioned: boolean) =>
  versioned ? 'public, max-age=31536000, immutable' : 'public, max-age=86400';

/**
 * URLs for the files under `site/`, each carrying a hash of the file, so a
 * browser keeps a file until a deploy changes it.
 */
export function siteAssets(dir = SITE_DIR): AssetUrl {
  const urls = new Map<string, string>();
  return (path) => {
    let url = urls.get(path);
    if (!url) {
      const file = resolve(dir, path);
      const hash = existsSync(file)
        ? createHash('sha1').update(readFileSync(file)).digest('hex')
        : '';
      url = `${SITE_PREFIX}${path}${hash ? `?v=${hash.slice(0, 10)}` : ''}`;
      urls.set(path, url);
    }
    return url;
  };
}
