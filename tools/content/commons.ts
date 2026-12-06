/**
 * Wikimedia Commons, as the content tools use it: one file's licence and
 * author, a search for freely licensed pictures, and the bytes of one upload.
 * Requests are spaced and back off when Wikimedia asks them to (HTTP 429).
 */
import { createHash } from 'crypto';

export const UA = 'LammaContentTool/1.0 (github.com/MahmoudAbuzeed/Lamma)';
const API = 'https://commons.wikimedia.org/w/api.php';

/** Licences a catalogue picture may carry (content/README.md). */
const FREE = /^(public domain|pd\b|cc0|cc[\s-]*by(?:[\s-]*sa)?[\s-]*\d)/i;
/** Licences that forbid what Lamma does with a picture: changing it, or using it commercially. */
const UNFREE = /\b(nc|nd)\b|non-?commercial|no-?deriv/i;

export const isFreeLicense = (license: string) =>
  FREE.test(license.trim()) && !UNFREE.test(license);

export const strip = (html: string) =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A GET that waits between requests and backs off when Wikimedia asks it to (HTTP 429). */
export async function politeFetch(url: URL | string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    await sleep(attempt === 0 ? 400 : 2000 * 2 ** attempt);
    const res = await fetch(url, { headers: { 'user-agent': UA } });
    if (res.status !== 429 || attempt >= 5) return res;
  }
}

export interface CommonsFile {
  /** "File:Flag of Peru.svg" */
  title: string;
  /** A rendering of the upload, at most `width` wide. */
  url: string;
  /** The file's description page, which states the licence. */
  page: string;
  license: string;
  author: string;
  /** The upload's timestamp: it names the version the renditions come from. */
  version: string;
  sha1: string;
  width: number;
  height: number;
  mime: string;
}

interface ImageInfo {
  url: string;
  thumburl?: string;
  descriptionurl: string;
  timestamp: string;
  sha1: string;
  width: number;
  height: number;
  mime: string;
  extmetadata?: Record<string, { value: string }>;
}

interface Pages {
  query?: {
    pages?: Record<
      string,
      { title: string; missing?: string; imageinfo?: ImageInfo[] }
    >;
  };
}

async function api(params: Record<string, string>): Promise<Pages> {
  const q = new URL(API);
  q.search = new URLSearchParams({ format: 'json', ...params }).toString();
  const res = await politeFetch(q);
  if (!res.ok) throw new Error(`Commons: HTTP ${res.status}`);
  return (await res.json()) as Pages;
}

function fileOf(title: string, info: ImageInfo): CommonsFile {
  const meta = info.extmetadata ?? {};
  return {
    title,
    url: info.thumburl ?? info.url,
    page: info.descriptionurl,
    license: strip(meta.LicenseShortName?.value ?? ''),
    author: strip(meta.Artist?.value ?? ''),
    version: info.timestamp,
    sha1: info.sha1,
    width: info.width,
    height: info.height,
    mime: info.mime,
  };
}

const INFO = 'url|extmetadata|timestamp|sha1|size|mime';

/** The current upload of one file, rendered at most `width` wide. */
export async function commonsFile(
  title: string,
  width = 1600,
): Promise<CommonsFile> {
  const body = await api({
    action: 'query',
    titles: title,
    prop: 'imageinfo',
    iiprop: INFO,
    iiurlwidth: String(width),
  });
  const page = Object.values(body.query?.pages ?? {})[0];
  const info = page?.imageinfo?.[0];
  if (!info) throw new Error(`Commons ${title}: no such file`);
  return fileOf(page.title, info);
}

/**
 * The upload of `title` whose sha1 is `sha1`, rendered at most `width` wide:
 * a picture keeps showing what was checked even after someone uploads a new
 * version of the file.
 */
export async function commonsVersion(
  title: string,
  sha1: string,
  width: number,
): Promise<CommonsFile> {
  const body = await api({
    action: 'query',
    titles: title,
    prop: 'imageinfo',
    iiprop: INFO,
    iilimit: '50',
    iiurlwidth: String(width),
  });
  const page = Object.values(body.query?.pages ?? {})[0];
  const info = page?.imageinfo?.find((i) => i.sha1 === sha1);
  if (!info) throw new Error(`Commons ${title}: no upload with sha1 ${sha1}`);
  return fileOf(page.title, info);
}

/**
 * Freely licensed pictures for a search, best first: at least `minWidth`
 * wide (or a drawing), never a PDF, a video or a sound.
 */
export async function searchPictures(
  search: string,
  opts: { limit?: number; minWidth?: number; width?: number } = {},
): Promise<CommonsFile[]> {
  const body = await api({
    action: 'query',
    generator: 'search',
    gsrsearch: `${search} filetype:bitmap|drawing`,
    gsrnamespace: '6',
    gsrlimit: String(Math.max(5, (opts.limit ?? 3) * 3)),
    prop: 'imageinfo',
    iiprop: INFO,
    iiurlwidth: String(opts.width ?? 800),
  });
  const pages = Object.values(body.query?.pages ?? {}) as Array<{
    title: string;
    index?: number;
    imageinfo?: ImageInfo[];
  }>;
  return pages
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .flatMap((p) => (p.imageinfo?.[0] ? [fileOf(p.title, p.imageinfo[0])] : []))
    .filter(
      (f) =>
        isFreeLicense(f.license) &&
        /^image\/(jpeg|png|webp|svg\+xml|gif)$/.test(f.mime) &&
        (f.mime === 'image/svg+xml' || f.width >= (opts.minWidth ?? 800)),
    )
    .slice(0, opts.limit ?? 3);
}

export async function download(url: string): Promise<Buffer> {
  const res = await politeFetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** The credit players see for a file whose licence asks for one. */
export const commonsCredit = (author: string, license: string) =>
  `${author || 'Wikimedia Commons'}, ${license}, Wikimedia Commons`;

export const sha1Hex = (buf: Buffer) =>
  createHash('sha1').update(buf).digest('hex');
