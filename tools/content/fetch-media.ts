/**
 * Makes the renditions for the catalogue's pictures: for every entry in
 * content/catalog/<slug>/media.json without renditions (or all, with --force),
 * downloads the source and writes content/media/<assetId>/{1600,800,thumb}.webp
 * plus meta.json, the same sizes and quality as MediaService.processImage.
 *
 * An entry may name a Commons file instead of a URL ("commons": "File:…"): the
 * URL, licence, author and credit then come from Commons and are written back
 * into media.json, so the seed never needs the network.
 *
 *   npx ts-node -P tsconfig.seed.json tools/content/fetch-media.ts [--force] [slug…]
 */
import { createHash } from 'crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'fs';
import { resolve } from 'path';
import sharp from 'sharp';
import {
  CATALOG_DIR,
  CATALOG_MEDIA_DIR,
  CatalogMedia,
  catalogAssetId,
  creditRequired,
  loadCatalog,
  readRenditionMeta,
  RenditionMeta,
} from '../../src/catalog/catalog';

const ROOT = resolve(__dirname, '../..');
const UA = 'LammaContentTool/1.0 (github.com/MahmoudAbuzeed/Lamma)';
const BUDGET_MB = 25;

interface CommonsInfo {
  url: string;
  page: string;
  license: string;
  author: string;
}

const strip = (html: string) =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A GET that waits between requests and backs off when Wikimedia asks it to (HTTP 429). */
async function politeFetch(url: URL | string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    await sleep(attempt === 0 ? 400 : 2000 * 2 ** attempt);
    const res = await fetch(url, { headers: { 'user-agent': UA } });
    if (res.status !== 429 || attempt >= 5) return res;
  }
}

async function commonsInfo(title: string): Promise<CommonsInfo> {
  const q = new URL('https://commons.wikimedia.org/w/api.php');
  q.search = new URLSearchParams({
    action: 'query',
    titles: title,
    prop: 'imageinfo',
    iiprop: 'url|extmetadata',
    iiurlwidth: '1600',
    format: 'json',
  }).toString();
  const res = await politeFetch(q);
  if (!res.ok) throw new Error(`Commons ${title}: HTTP ${res.status}`);
  const body = (await res.json()) as {
    query: {
      pages: Record<
        string,
        {
          missing?: string;
          imageinfo?: Array<{
            url: string;
            thumburl?: string;
            descriptionurl: string;
            extmetadata: Record<string, { value: string }>;
          }>;
        }
      >;
    };
  };
  const page = Object.values(body.query.pages)[0];
  const info = page?.imageinfo?.[0];
  if (!info) throw new Error(`Commons ${title}: no such file`);
  const meta = info.extmetadata;
  return {
    url: info.thumburl ?? info.url,
    page: info.descriptionurl,
    license: strip(meta.LicenseShortName?.value ?? ''),
    author: strip(meta.Artist?.value ?? ''),
  };
}

async function download(url: string): Promise<Buffer> {
  const res = await politeFetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function renditions(
  original: Buffer,
  dir: string,
): Promise<RenditionMeta> {
  mkdirSync(dir, { recursive: true });
  const bytes = {} as RenditionMeta['bytes'];
  let width = 0;
  let height = 0;
  for (const tier of [1600, 800]) {
    const { data, info } = await sharp(original, {
      failOn: 'none',
      density: 300,
    })
      .rotate()
      .resize({
        width: tier,
        height: tier,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    writeFileSync(resolve(dir, `${tier}.webp`), data);
    bytes[String(tier) as '1600' | '800'] = data.length;
    if (tier === 1600) ({ width, height } = info);
  }
  const thumb = await sharp(original, { failOn: 'none', density: 300 })
    .rotate()
    .resize({ width: 200, height: 200, fit: 'cover' })
    .webp({ quality: 70 })
    .toBuffer();
  writeFileSync(resolve(dir, 'thumb.webp'), thumb);
  bytes.thumb = thumb.length;
  const sha256 = createHash('sha256').update(original).digest('hex');
  const meta: RenditionMeta = { width, height, bytes, sha256 };
  writeFileSync(
    resolve(dir, 'meta.json'),
    JSON.stringify(meta, null, 2) + '\n',
  );
  return meta;
}

function folderBytes(dir: string): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = resolve(dir, e.name);
    total += e.isDirectory() ? folderBytes(p) : statSync(p).size;
  }
  return total;
}

async function main() {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const only = args.filter((a) => !a.startsWith('--'));
  const entries = loadCatalog(ROOT).filter(
    (e) => !only.length || only.includes(e.slug),
  );
  let made = 0;
  for (const entry of entries) {
    if (!entry.media.length) continue;
    const media: CatalogMedia[] = entry.media.map((m) => ({ ...m }));
    const save = () =>
      writeFileSync(
        resolve(ROOT, CATALOG_DIR, entry.slug, 'media.json'),
        JSON.stringify(media, null, 2) + '\n',
      );
    for (const [i, m] of entry.media.entries()) {
      const next = media[i];
      if (m.commons && (force || !m.source || !m.license)) {
        const info = await commonsInfo(m.commons);
        next.source = info.url;
        next.page = info.page;
        next.license = info.license;
        next.author = info.author;
        if (creditRequired(info.license) && !m.credit)
          next.credit = `${info.author || 'Wikimedia Commons'}, ${info.license}, Wikimedia Commons`;
        save();
      }
      const assetId = catalogAssetId(entry.slug, m.id);
      if (!force && readRenditionMeta(ROOT, assetId)) continue;
      const meta = await renditions(
        await download(next.source),
        resolve(ROOT, CATALOG_MEDIA_DIR, assetId),
      );
      made += 1;
      console.log(`${assetId}: ${meta.width}×${meta.height}, ${next.license}`);
    }
  }
  const mb = folderBytes(resolve(ROOT, CATALOG_MEDIA_DIR)) / 1e6;
  console.log(
    `${made} pictures processed; content/media is ${mb.toFixed(1)} MB`,
  );
  if (mb > BUDGET_MB)
    console.warn(`Over the ${BUDGET_MB} MB budget for committed pictures.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
