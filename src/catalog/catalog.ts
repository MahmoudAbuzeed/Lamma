import { createHash } from 'crypto';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';
import type { Difficulty, QuizFormat } from '@prisma/client';
import { normalize } from '../answer-match/normalize';
import { QuizDocument, validateDocumentSemantics } from '../quiz/quiz-document';

/**
 * The launch catalogue: real quizzes kept as files under `content/`, seeded
 * the same way into every database (local, CI and production) by
 * `prisma/seed-catalog.ts`.
 *
 *   content/catalog/<slug>/quiz.json   the quiz: metadata plus its document, without `media`
 *   content/catalog/<slug>/media.json  its pictures: where each came from, licence, credit
 *   content/media/<assetId>/           the processed renditions (tools/content/fetch-media.ts)
 */
export const CATALOG_DIR = 'content/catalog';
export const CATALOG_MEDIA_DIR = 'content/media';
/** Every catalogue quiz carries `catalog:<slug>`; the seed finds it again by this tag. */
export const CATALOG_TAG_PREFIX = 'catalog:';
/** Quizzes offered first when a party picks what to play. */
export const PARTY_TAG = 'party';
/** Renditions, as the upload pipeline makes them (`MediaService.processImage`). */
export const CATALOG_RENDITIONS = ['1600', '800', 'thumb'] as const;
export type Rendition = (typeof CATALOG_RENDITIONS)[number];

export type CatalogStatus = 'LAB' | 'CURATOR_PICK' | 'EDITOR_PICK' | 'FEATURED';
const STATUSES: CatalogStatus[] = [
  'LAB',
  'CURATOR_PICK',
  'EDITOR_PICK',
  'FEATURED',
];
const LANGS = ['ar-EG', 'ar', 'en'];
/** The formats a party renders in full; a party pack must be one of these. */
const PARTY_FORMATS: QuizFormat[] = ['CLASSIC', 'MULTIPLE_CHOICE'];

export interface CatalogQuizFile {
  title: string;
  description?: string;
  lang: string;
  format: QuizFormat;
  category: string;
  subcategory?: string;
  tags?: string[];
  difficulty: Difficulty;
  status: CatalogStatus;
  /** The media `id` used as the quiz cover. */
  cover?: string;
  /** Where the facts come from, for reviewers; never shown to players. */
  sources?: string[];
  doc: Omit<QuizDocument, 'media'>;
}

export interface CatalogMedia {
  /**
   * The id quiz.json uses (`prompt.mediaId`, `image.mediaId`, …). Readable for
   * authors; players get `p1`, `p2`… instead.
   */
  id: string;
  kind?: 'image';
  /**
   * A Wikimedia Commons file ("File:Flag of Egypt.svg"). The media tool reads
   * its URL, licence and author from Commons and fills the fields below.
   */
  commons?: string;
  /** The file the renditions were made from. */
  source: string;
  /** The page that states the licence (a Commons file page, an Unsplash photo page). */
  page?: string;
  license: string;
  author?: string;
  /** The credit players see; required when the licence asks for attribution. */
  credit?: string;
  /** What the picture shows, for reviewers; never sent to players (it names the answer). */
  alt?: string;
}

/** What `tools/content/fetch-media.ts` writes next to the renditions. */
export interface RenditionMeta {
  width: number;
  height: number;
  bytes: Record<Rendition, number>;
  sha256: string;
}

export interface CatalogEntry {
  slug: string;
  file: CatalogQuizFile;
  media: CatalogMedia[];
  /** The document with `media` filled in from media.json. */
  doc: QuizDocument;
  tags: string[];
}

/**
 * A picture's asset id. It travels to players with the question (in
 * `preload` and the file URL), so it is a hash, never the author's id like
 * `flag-jp` that would name the answer.
 */
export const catalogAssetId = (slug: string, mediaId: string) =>
  `cat-${slug}-${createHash('sha1').update(mediaId).digest('hex').slice(0, 10)}`;

/** Every `mediaId` in a document, renamed by [rename] (unknown ids are left for validation). */
function renameMedia(value: unknown, rename: Map<string, string>): unknown {
  if (Array.isArray(value)) return value.map((v) => renameMedia(v, rename));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        k === 'mediaId' && typeof v === 'string'
          ? (rename.get(v) ?? v)
          : renameMedia(v, rename),
      ]),
    );
  return value;
}

export const renditionKey = (assetId: string, r: Rendition) =>
  `catalog/${assetId}/${r}.webp`;

/** CC BY and CC BY-SA ask for attribution; public domain, CC0, Unsplash and Pexels do not. */
export function creditRequired(license: string): boolean {
  return /^cc[\s-]*by/i.test(license.trim());
}

/** The credit stored on the asset (max 200, as `MediaAsset.attribution` on upload). */
export function attributionOf(m: CatalogMedia): string | null {
  const text =
    m.credit?.trim() ||
    (creditRequired(m.license) && m.author ? `${m.author}, ${m.license}` : '');
  return text ? text.slice(0, 200) : null;
}

/** Every quiz under `<root>/content/catalog`, sorted by slug. */
export function loadCatalog(root: string): CatalogEntry[] {
  const dir = resolve(root, CATALOG_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
    .map((slug) => loadEntry(dir, slug));
}

function loadEntry(dir: string, slug: string): CatalogEntry {
  const file = JSON.parse(
    readFileSync(resolve(dir, slug, 'quiz.json'), 'utf8'),
  ) as CatalogQuizFile;
  const mediaPath = resolve(dir, slug, 'media.json');
  const media = existsSync(mediaPath)
    ? (JSON.parse(readFileSync(mediaPath, 'utf8')) as CatalogMedia[])
    : [];
  // Players see the document before they answer: pictures go by neutral ids
  // and without their alt text, which names what they show.
  const rename = new Map(media.map((m, i) => [m.id, `p${i + 1}`]));
  const doc = {
    ...(renameMedia(file.doc, rename) as object),
    ...(media.length > 0 && {
      media: media.map((m) => ({
        id: rename.get(m.id)!,
        assetId: catalogAssetId(slug, m.id),
        kind: m.kind ?? 'image',
      })),
    }),
  } as QuizDocument;
  const tags = [
    ...new Set([...(file.tags ?? []), `${CATALOG_TAG_PREFIX}${slug}`]),
  ];
  return { slug, file, media, doc, tags };
}

export function readRenditionMeta(
  root: string,
  assetId: string,
): RenditionMeta | null {
  const p = resolve(root, CATALOG_MEDIA_DIR, assetId, 'meta.json');
  return existsSync(p)
    ? (JSON.parse(readFileSync(p, 'utf8')) as RenditionMeta)
    : null;
}

export function renditionPath(root: string, assetId: string, r: Rendition) {
  return resolve(root, CATALOG_MEDIA_DIR, assetId, `${r}.webp`);
}

/** The prompt of an item carries no picture or sound (a party finale prefers these). */
function textOnly(item: QuizDocument['items'][number]): boolean {
  return (
    !item.prompt.mediaId &&
    !item.mediaId &&
    (item.prompt.kind === 'text' || item.prompt.kind === 'emoji')
  );
}

/**
 * Everything wrong with one catalogue quiz, as "slug: problem" lines; empty
 * when it can be seeded. `schemaErrors` runs the JSON schema (the seed and the
 * spec pass `JsonSchemaService.validate`).
 */
/**
 * Items whose prompt reads as the answer a player picks on screen (its
 * CLICKABLE chip or its right multiple-choice option): the list becomes the key.
 */
export function promptsThatAreAnswers(doc: QuizDocument): string[] {
  const pool = new Map((doc.pool ?? []).map((o) => [o.id, o.text]));
  const out: string[] = [];
  for (const item of doc.items ?? []) {
    const prompt = item.prompt?.text ? normalize(item.prompt.text) : '';
    if (!prompt) continue;
    const picked = [
      item.poolOptionId ? pool.get(item.poolOptionId) : undefined,
      item.input?.options?.find((o) => o.id === item.input.correctOptionId)
        ?.text,
    ];
    if (picked.some((text) => text && normalize(text) === prompt))
      out.push(item.id);
  }
  return out;
}

export function catalogProblems(
  entry: CatalogEntry,
  root: string,
  schemaErrors: (doc: unknown) => string[],
): string[] {
  const { slug, file, media, doc } = entry;
  const out: string[] = [];
  const add = (p: string) => out.push(`${slug}: ${p}`);

  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug))
    add('folder name must be kebab-case');
  if (!file.title?.trim()) add('missing title');
  if (/[\u0660-\u0669\u06F0-\u06F9]/.test(file.title ?? ''))
    add('write the title with Western digits, as the app does');
  if (!LANGS.includes(file.lang)) add(`unknown lang ${file.lang}`);
  if (!STATUSES.includes(file.status)) add(`unknown status ${file.status}`);
  if (file.doc?.format !== file.format) add('doc.format differs from format');
  if ((file.doc as { media?: unknown })?.media)
    add('doc.media comes from media.json; remove it from quiz.json');

  for (const e of schemaErrors(doc)) add(`schema ${e}`);
  for (const e of validateDocumentSemantics(doc)) add(e);
  for (const id of promptsThatAreAnswers(doc))
    add(`item ${id} shows its own answer as its prompt; give a clue instead`);

  const ids = new Set<string>();
  for (const m of media) {
    if (ids.has(m.id)) add(`media ${m.id} listed twice`);
    ids.add(m.id);
    if (!m.source) add(`media ${m.id} has no source`);
    if (!m.license?.trim()) add(`media ${m.id} has no licence`);
    else if (creditRequired(m.license) && !attributionOf(m))
      add(`media ${m.id} (${m.license}) needs a credit or an author`);
    const assetId = catalogAssetId(slug, m.id);
    if (!readRenditionMeta(root, assetId))
      add(`media ${m.id} has no renditions (run tools/content/fetch-media.ts)`);
    else
      for (const r of CATALOG_RENDITIONS)
        if (!existsSync(renditionPath(root, assetId, r)))
          add(`media ${m.id} is missing ${r}.webp`);
  }
  if (file.cover && !ids.has(file.cover))
    add(`cover ${file.cover} is not in media.json`);

  if (entry.tags.includes(PARTY_TAG))
    for (const p of partyPackProblems(file.format, doc, file.difficulty))
      add(p);
  return out;
}

/**
 * What keeps a quiz tagged `party` from being a starter pack for parties:
 * the catalogue checks it, and so does the admin pack editor.
 */
export function partyPackProblems(
  format: QuizFormat,
  doc: QuizDocument,
  difficulty?: string | null,
): string[] {
  const out: string[] = [];
  if (!PARTY_FORMATS.includes(format))
    out.push(`a party pack must be ${PARTY_FORMATS.join(' or ')}`);
  if (format === 'CLASSIC' && doc.settings?.layout !== 'paged')
    out.push(
      "a CLASSIC party pack asks its questions one at a time (settings.layout 'paged')",
    );
  const items = doc.items ?? [];
  const levels = new Set(items.map((i) => i.difficulty ?? difficulty));
  if (levels.size < 2) out.push('a party pack needs items of mixed difficulty');
  if (items.filter(textOnly).length * 2 < items.length)
    out.push('a party pack keeps at least half its items without a picture');
  return out;
}
