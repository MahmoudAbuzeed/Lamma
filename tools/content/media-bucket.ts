/**
 * The pictures of the question banks. They are too many for git, so
 * media.json keeps each one's record (its Commons file, the upload's version
 * and sha1, licence, credit, alt) and this tool makes the files and puts them
 * in the media store. The seed only writes their rows.
 *
 *   npm run content:media -- build  [slug…]   renditions from the exact Commons upload
 *                                             → .data/catalog-media, and their size into media.json
 *   npm run content:media -- upload [slug…]   into the media store the environment names:
 *                                             the local folder by default, the bucket with
 *                                             MEDIA_DRIVER=s3 and S3_BUCKET (run by the owner)
 *
 * Run `upload` against the bucket before deploying a catalogue that names new pictures.
 * `CONTENT_ROOT` points the tool at another checkout (its content/ and .data/).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import sharp from 'sharp';
import {
  BUCKET_RENDITIONS,
  CATALOG_DIR,
  CatalogEntry,
  CatalogMedia,
  loadCatalog,
  mediaAssetId,
  renditionKey,
} from '../../src/catalog/catalog';
import { storageFromSettings } from '../../src/media/storage';
import { commonsVersion, download } from './commons';

const ROOT = resolve(process.env.CONTENT_ROOT ?? resolve(__dirname, '../..'));
const CACHE = resolve(ROOT, '.data/catalog-media');

type BucketRendition = (typeof BUCKET_RENDITIONS)[number];

const fileOf = (assetId: string, r: BucketRendition) =>
  resolve(CACHE, assetId, `${r}.webp`);

/** The 800 rendition and the thumbnail, as `MediaService.processImage` makes them. */
async function render(original: Buffer) {
  const { data: large, info } = await sharp(original, {
    failOn: 'none',
    density: 300,
  })
    .rotate()
    .resize({
      width: 800,
      height: 800,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: 82 })
    .toBuffer({ resolveWithObject: true });
  const thumb = await sharp(original, { failOn: 'none', density: 300 })
    .rotate()
    .resize({ width: 200, height: 200, fit: 'cover' })
    .webp({ quality: 70 })
    .toBuffer();
  return { large, thumb, width: info.width, height: info.height };
}

function banksOf(slugs: string[]): CatalogEntry[] {
  return loadCatalog(ROOT).filter(
    (e) =>
      e.file.drawCount != null &&
      e.media.length > 0 &&
      (!slugs.length || slugs.includes(e.slug)),
  );
}

const built = (assetId: string, m: CatalogMedia) =>
  BUCKET_RENDITIONS.every(
    (r) =>
      existsSync(fileOf(assetId, r)) &&
      readFileSync(fileOf(assetId, r)).length === m.bytes?.[r],
  );

async function build(slugs: string[]) {
  let made = 0;
  let failed = 0;
  for (const entry of banksOf(slugs)) {
    const media = entry.media.map((m) => ({ ...m }));
    let changed = false;
    for (const m of media) {
      const assetId = mediaAssetId(entry.slug, entry.file, m);
      if (built(assetId, m)) continue;
      if (!m.commons || !m.sha1) {
        console.error(`${entry.slug} ${m.id}: no Commons file and sha1`);
        failed += 1;
        continue;
      }
      try {
        const file = await commonsVersion(m.commons, m.sha1, 1600);
        const out = await render(await download(file.url));
        mkdirSync(resolve(CACHE, assetId), { recursive: true });
        writeFileSync(fileOf(assetId, '800'), out.large);
        writeFileSync(fileOf(assetId, 'thumb'), out.thumb);
        m.width = out.width;
        m.height = out.height;
        m.bytes = { '800': out.large.length, thumb: out.thumb.length };
        changed = true;
        made += 1;
      } catch (err) {
        console.error(`${entry.slug} ${m.id}: ${(err as Error).message}`);
        failed += 1;
      }
    }
    if (changed)
      writeFileSync(
        resolve(ROOT, CATALOG_DIR, entry.slug, 'media.json'),
        `${JSON.stringify(media, null, 2)}\n`,
      );
  }
  console.log(`${made} pictures rendered into ${CACHE}; ${failed} failed`);
  if (failed) process.exitCode = 1;
}

async function upload(slugs: string[]) {
  const storage = storageFromSettings((key) => process.env[key]);
  if (!storage) throw new Error('No media store: set MEDIA_DRIVER and S3_*');
  await storage.init();
  const done = new Set<string>();
  let put = 0;
  let kept = 0;
  let missing = 0;
  for (const entry of banksOf(slugs))
    for (const m of entry.media) {
      const assetId = mediaAssetId(entry.slug, entry.file, m);
      if (done.has(assetId)) continue;
      done.add(assetId);
      if (!built(assetId, m)) {
        console.error(`${entry.slug} ${m.id}: not built (run build first)`);
        missing += 1;
        continue;
      }
      for (const r of BUCKET_RENDITIONS) {
        const key = renditionKey(assetId, r);
        if ((await storage.head(key))?.size === m.bytes?.[r]) {
          kept += 1;
          continue;
        }
        await storage.put(key, readFileSync(fileOf(assetId, r)), 'image/webp');
        put += 1;
      }
    }
  console.log(
    `${storage.kind}: ${put} files put, ${kept} already there, ${missing} pictures not built`,
  );
  if (missing) process.exitCode = 1;
}

async function main() {
  const [command, ...slugs] = process.argv.slice(2);
  if (command === 'build') return build(slugs);
  if (command === 'upload') return upload(slugs);
  throw new Error('Commands: build, upload');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
