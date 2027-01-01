import { createHash } from 'crypto';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';
import type { Difficulty, QuizFormat } from '@prisma/client';
import { normalize } from '../answer-match/normalize';
import {
  AYAH_FAULTS,
  type PolicyHit,
  checkContent,
  describeChange,
  describeHit,
  isQuranicCategory,
} from '../content-policy/content-policy';
import { quranIndex } from '../content-policy/quran-corpus';
import { GAME_TAG_PREFIX, gameByKey } from '../games/games';
import { gameSet, setTag } from '../games/sets';
import { levelOfContent, type DifficultyLevel } from '../mode/difficulty';
import { roundDocument, TOPIC_TAG } from '../quiz/bank-draw';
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
/**
 * A question bank's pictures are only ever shown inside a question, so they
 * have no large rendition. Their files live in the media bucket, not in git
 * (`tools/content/media-bucket.ts`); media.json keeps their record.
 */
export const BUCKET_RENDITIONS = ['800', 'thumb'] as const;
/** The most of each level of a bank that may be picture questions. */
export const BANK_MAX_PICTURE_SHARE = 0.15;
/** Items a JSON schema check of a bank takes at a time (the schema caps a document at 500). */
const BANK_SCHEMA_CHUNK = 100;

export type CatalogStatus =
  | 'LAB'
  | 'CURATOR_PICK'
  | 'EDITOR_PICK'
  | 'FEATURED'
  /** A game's pack (`game`), opened from the games shelf and on no list. */
  | 'UNLISTED';
const STATUSES: CatalogStatus[] = [
  'LAB',
  'CURATOR_PICK',
  'EDITOR_PICK',
  'FEATURED',
];
const LANGS = ['ar-EG', 'ar', 'en'];
/** The formats a party renders in full; a party pack must be one of these. */
const PARTY_FORMATS: QuizFormat[] = ['CLASSIC', 'MULTIPLE_CHOICE'];
/** Questions a round of a question bank may hold. */
export const BANK_DRAW_RANGE = { min: 5, max: 20 } as const;
/**
 * The Daily Dose and AI packs pick quizzes of up to this many questions; a
 * bank must be larger, since neither plays a quiz a round at a time.
 */
export const BANK_MIN_POOL = 31;
/** The least share of a bank each level (easy, medium, hard) holds. */
export const BANK_MIN_LEVEL_SHARE = 0.1;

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
  /**
   * Makes the quiz a question bank ("topic"): `doc.items` is its pool and a
   * play is one round of this many questions (`src/quiz/bank-draw.ts`).
   */
  drawCount?: number;
  /**
   * The game this is the pack of (`src/games/games.ts`). It needs `drawCount`
   * and status UNLISTED, and plays by its game's mode only.
   */
  game?: string;
  /** With `game`: this pack is one of its extra sets (`src/games/sets.ts`), not its own. */
  set?: string;
  /** Initial premium flag. Later changes belong to the admin. */
  premium?: boolean;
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
  /** A bank picture: the Commons upload the renditions are made from (its timestamp). */
  version?: string;
  /** A bank picture: the sha1 Commons gives for that upload. */
  sha1?: string;
  /** A bank picture: the size of its 800 rendition, written by the media tool. */
  width?: number;
  height?: number;
  bytes?: Partial<Record<Rendition, number>>;
  /**
   * A bank picture whose renditions are in git (`content/media/<assetId>`), so
   * the seed stores them: one that no upload to the media bucket has brought.
   */
  inRepo?: boolean;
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

/** A bank picture's asset id, from its Commons file: one flag serves every bank that asks it. */
export const bucketAssetId = (commons: string) =>
  `cat-commons-${createHash('sha1').update(commons).digest('hex').slice(0, 10)}`;

/** The asset id of a picture in this quiz. */
export function mediaAssetId(
  slug: string,
  file: Pick<CatalogQuizFile, 'drawCount'>,
  m: Pick<CatalogMedia, 'id' | 'commons'>,
): string {
  return file.drawCount != null
    ? bucketAssetId(m.commons ?? m.id)
    : catalogAssetId(slug, m.id);
}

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

/** One quiz under `<root>/content/catalog`; null when its folder has no quiz.json. */
export function loadCatalogEntry(
  root: string,
  slug: string,
): CatalogEntry | null {
  const dir = resolve(root, CATALOG_DIR);
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) &&
    existsSync(resolve(dir, slug, 'quiz.json'))
    ? loadEntry(dir, slug)
    : null;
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
        assetId: mediaAssetId(slug, file, m),
        kind: m.kind ?? 'image',
      })),
    }),
  } as QuizDocument;
  // A bank is offered to parties too: a match plays a round of the level the host picks.
  const tags = [
    ...new Set([
      ...(file.tags ?? []),
      ...(file.game
        ? [
            `${GAME_TAG_PREFIX}${file.game}`,
            ...(file.set ? [setTag(file.set)] : []),
          ]
        : file.drawCount != null
          ? [TOPIC_TAG, PARTY_TAG]
          : []),
      `${CATALOG_TAG_PREFIX}${slug}`,
    ]),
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

/**
 * The signs a reader let stand (a church named as a place, a king's name):
 * written by `content:bank assemble` for the banks and by hand for the other
 * quizzes.
 */
export const POLICY_KEPT_PATH = 'content/bank/policy-kept.json';

/** The key of what is kept for a quiz's title, description and tags. */
export const POLICY_KEPT_QUIZ = 'quiz';

export interface PolicyLet {
  /** `code:term`, as `policyKey` writes a hit. */
  hits: string[];
  why: string;
}

/** slug → item id (or `quiz`) → what a reader let stand there. */
export type PolicyKept = Record<string, Record<string, PolicyLet>>;

export const policyKey = (hit: Pick<PolicyHit, 'code' | 'term'>) =>
  `${hit.code}:${hit.term ?? ''}`;

export function loadPolicyKept(root: string): PolicyKept {
  const path = resolve(root, POLICY_KEPT_PATH);
  return existsSync(path)
    ? (JSON.parse(readFileSync(path, 'utf8')) as PolicyKept)
    : {};
}

interface PolicyReading {
  problems: string[];
  /** Every sign for a reader's judgement, by where it is (`policyKey`s). */
  signs: Map<string, string[]>;
}

function readPolicy(
  entry: CatalogEntry,
  kept: PolicyKept[string] = {},
): PolicyReading {
  const { file, doc } = entry;
  const result = checkContent(
    {
      doc,
      title: file.title,
      description: file.description,
      tags: file.tags,
      quranic: isQuranicCategory(file.category, file.subcategory),
    },
    quranIndex(),
  );
  const problems = result.blocked.map(describeHit);
  const signs = new Map<string, string[]>();
  for (const hit of result.review) {
    if (AYAH_FAULTS.includes(hit.code)) {
      problems.push(describeHit(hit));
      continue;
    }
    const where = hit.itemId ?? POLICY_KEPT_QUIZ;
    signs.set(where, [...(signs.get(where) ?? []), policyKey(hit)]);
    if (!kept[where]?.hits.includes(policyKey(hit)))
      problems.push(
        `${describeHit(hit)}: reword it, or have a reader keep it in ${POLICY_KEPT_PATH}`,
      );
  }
  for (const change of result.changes) problems.push(describeChange(change));
  return { problems, signs };
}

/**
 * What Lamma's content rules (`src/content-policy`) hold against a quiz:
 * anything certain, an ayah not written as the mushaf writes it, and a sign
 * for a reader's judgement that no reader has let stand.
 */
export function policyProblems(
  entry: CatalogEntry,
  kept?: PolicyKept[string],
): string[] {
  return readPolicy(entry, kept).problems;
}

/**
 * Entries of the kept list that keep nothing: a quiz or an item that is
 * gone, or a sign that is no longer found. A stale entry would let the same
 * words back in unread. Approvals for documented item exclusions remain in
 * the file, but cannot authorize that item returning to the catalogue.
 */
export function stalePolicyKept(
  entries: CatalogEntry[],
  kept: PolicyKept,
  excluded: Record<string, Record<string, string>> = {},
): string[] {
  const bySlug = new Map(entries.map((e) => [e.slug, e]));
  const out: string[] = [];
  for (const [slug, items] of Object.entries(kept)) {
    const entry = bySlug.get(slug);
    if (!entry) {
      out.push(`${slug}: not in the catalogue`);
      continue;
    }
    const { signs } = readPolicy(entry, items);
    const present = new Set(entry.doc.items.map((item) => item.id));
    for (const [where, kept] of Object.entries(items)) {
      const exclusion = excluded[slug]?.[where]?.trim();
      if (exclusion && present.has(where))
        out.push(`${slug}: ${where} is excluded but still in the catalogue`);
      const found = signs.get(where) ?? [];
      for (const key of new Set(kept.hits))
        if (!(exclusion && !present.has(where)) && !found.includes(key))
          out.push(`${slug}: ${where} no longer has «${key}»`);
      if (!kept.why?.trim())
        out.push(`${slug}: ${where} is kept without a why`);
    }
  }
  return out;
}

export interface CatalogCheckOptions {
  /** What readers let stand in this quiz; read from `POLICY_KEPT_PATH` when absent. */
  kept?: PolicyKept[string];
  /**
   * Reads the content rules on these questions only (with the title,
   * description and tags): the rest of a quiz read before is unchanged, and
   * reading a pool of thousands takes most of a second.
   */
  policyItems?: readonly string[];
}

export function catalogProblems(
  entry: CatalogEntry,
  root: string,
  schemaErrors: (doc: unknown) => string[],
  opts: CatalogCheckOptions = {},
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
  if (!STATUSES.includes(file.status) && !file.game)
    add(`unknown status ${file.status}`);
  if (file.premium !== undefined && typeof file.premium !== 'boolean')
    add('premium must be true or false');
  if (file.doc?.format !== file.format) add('doc.format differs from format');
  if ((file.doc as { media?: unknown })?.media)
    add('doc.media comes from media.json; remove it from quiz.json');

  for (const e of file.drawCount != null
    ? bankSchemaErrors(doc, schemaErrors)
    : schemaErrors(doc))
    add(`schema ${e}`);
  for (const e of validateDocumentSemantics(doc)) add(e);
  for (const id of promptsThatAreAnswers(doc))
    add(`item ${id} shows its own answer as its prompt; give a clue instead`);
  const policyItems = opts.policyItems && new Set(opts.policyItems);
  const read = policyItems
    ? {
        ...entry,
        doc: { ...doc, items: doc.items.filter((i) => policyItems.has(i.id)) },
      }
    : entry;
  for (const p of policyProblems(read, opts.kept ?? loadPolicyKept(root)[slug]))
    add(p);

  const ids = new Set<string>();
  for (const m of media) {
    if (ids.has(m.id)) add(`media ${m.id} listed twice`);
    ids.add(m.id);
    if (!m.source) add(`media ${m.id} has no source`);
    if (!m.license?.trim()) add(`media ${m.id} has no licence`);
    else if (creditRequired(m.license) && !attributionOf(m))
      add(`media ${m.id} (${m.license}) needs a credit or an author`);
    if (file.drawCount != null) {
      for (const p of bucketRecordProblems(m)) add(`media ${m.id} ${p}`);
      if (m.inRepo)
        for (const r of BUCKET_RENDITIONS)
          if (!existsSync(renditionPath(root, mediaAssetId(slug, file, m), r)))
            add(`media ${m.id} is missing ${r}.webp`);
      continue;
    }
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
  if (file.game) for (const p of gamePackProblems(entry)) add(p);
  else if (file.drawCount != null) for (const p of bankProblems(entry)) add(p);
  else if ((file.tags ?? []).includes(TOPIC_TAG))
    add(`only a question bank (drawCount) carries the ${TOPIC_TAG} tag`);
  return out;
}

/**
 * The JSON schema caps a document at 500 items and 100 pictures, since the
 * app receives whole documents. A bank's pool never reaches the app (it gets
 * a round of at most 20), so a bank is checked a slice at a time, each slice
 * with its own pictures; error paths point into the whole pool.
 */
export function bankSchemaErrors(
  doc: QuizDocument,
  schemaErrors: (doc: unknown) => string[],
): string[] {
  const items = doc.items ?? [];
  if (items.length <= BANK_SCHEMA_CHUNK) return schemaErrors(doc);
  const out = new Set<string>();
  for (let start = 0; start < items.length; start += BANK_SCHEMA_CHUNK) {
    const slice = roundDocument(
      doc,
      items.slice(start, start + BANK_SCHEMA_CHUNK).map((i) => i.id),
    );
    for (const e of schemaErrors(slice))
      out.add(
        e.replace(/^\/items\/(\d+)/, (_, n: string) => `/items/${start + +n}`),
      );
  }
  return [...out];
}

/** What a bank picture's record in media.json lacks; its files are in the media bucket. */
export function bucketRecordProblems(m: CatalogMedia): string[] {
  const out: string[] = [];
  if (!m.commons) out.push('must name its Wikimedia Commons file');
  if (!m.version || !m.sha1)
    out.push(
      'has no Commons version and sha1 (content:bank assemble writes them)',
    );
  if (!m.width || !m.height || !m.bytes?.['800'] || !m.bytes?.thumb)
    out.push('has no renditions (run content:media build)');
  if (!m.alt?.trim()) out.push('has no alt: say what the picture shows');
  return out;
}

/** A question's words with its emoji: `normalize` drops them, and in an emoji riddle they are the question. */
function askedBy(text: string): string {
  const emoji =
    text.match(/\p{Extended_Pictographic}|\p{Regional_Indicator}/gu) ?? [];
  return `${normalize(text)}${emoji.join('')}`;
}

/**
 * What keeps a quiz with `drawCount` from being a question bank: a pool of
 * multiple-choice questions, large enough and of mixed difficulty, that a
 * round can be drawn from. A question may show a picture; its options are
 * text.
 */
export function bankProblems(entry: CatalogEntry): string[] {
  const { file, media, doc } = entry;
  const out: string[] = [];
  const items = doc.items ?? [];
  const n = file.drawCount;
  if (
    !Number.isInteger(n) ||
    n! < BANK_DRAW_RANGE.min ||
    n! > BANK_DRAW_RANGE.max
  )
    out.push(
      `drawCount must be an integer from ${BANK_DRAW_RANGE.min} to ${BANK_DRAW_RANGE.max}`,
    );
  if (file.format !== 'MULTIPLE_CHOICE')
    out.push('a question bank must be MULTIPLE_CHOICE');
  if (doc.settings?.shuffleItems)
    out.push(
      'a question bank must not set shuffleItems: a round is asked easy to hard',
    );
  if (items.length < BANK_MIN_POOL)
    out.push(`a question bank needs at least ${BANK_MIN_POOL} questions`);

  const levels: Record<DifficultyLevel, number> = {
    EASY: 0,
    MEDIUM: 0,
    HARD: 0,
  };
  const pictured: Record<DifficultyLevel, number> = {
    EASY: 0,
    MEDIUM: 0,
    HARD: 0,
  };
  const prompts = new Map<string, string>();
  const shown = new Map<string, string>();
  for (const item of items) {
    const picture = item.prompt?.kind === 'image' && !!item.prompt.mediaId;
    if (item.input?.kind !== 'mcq')
      out.push(`item ${item.id}: a question bank asks mcq questions only`);
    if (
      (!textOnly(item) && !picture) ||
      item.mediaId ||
      item.input?.options?.some((o) => o.mediaId)
    )
      out.push(
        `item ${item.id}: a bank question is text, or a picture with text options`,
      );
    if (item.extra) out.push(`item ${item.id}: a question bank has no extras`);
    if (!item.difficulty) out.push(`item ${item.id} has no difficulty`);
    else {
      levels[levelOfContent(item.difficulty)] += 1;
      if (picture) pictured[levelOfContent(item.difficulty)] += 1;
    }
    // A picture question's words («the flag of which country?») repeat by
    // design: it is the same question when it shows the same picture.
    if (picture) {
      const twin = shown.get(item.prompt.mediaId!);
      if (twin) out.push(`item ${item.id} shows the same picture as ${twin}`);
      else shown.set(item.prompt.mediaId!, item.id);
      continue;
    }
    const prompt = askedBy(item.prompt?.text ?? '');
    const twin = prompts.get(prompt);
    if (twin) out.push(`item ${item.id} asks the same question as ${twin}`);
    else prompts.set(prompt, item.id);
  }
  // A premium pack is one hand-picked pool of mixed levels; a round short of a
  // level is filled from the nearest one (LEVEL_FALLBACK).
  for (const [level, count] of Object.entries(levels))
    if (!file.premium && count < items.length * BANK_MIN_LEVEL_SHARE)
      out.push(
        `a question bank keeps at least ${BANK_MIN_LEVEL_SHARE * 100}% of its questions ${level}; it has ${count} of ${items.length}`,
      );
  for (const level of Object.keys(levels) as DifficultyLevel[])
    if (pictured[level] > levels[level] * BANK_MAX_PICTURE_SHARE)
      out.push(
        `at most ${BANK_MAX_PICTURE_SHARE * 100}% of a bank's ${level} questions show a picture; it has ${pictured[level]} of ${levels[level]}`,
      );
  // doc.media is built from media.json in its order.
  (doc.media ?? []).forEach((ref, i) => {
    if (!shown.has(ref.id))
      out.push(`media ${media[i]?.id ?? ref.id} is not shown by any question`);
  });
  return out;
}

/**
 * What keeps a pack from being the one its game deals rounds from: every
 * question is a picture, shown once, answered the way the game asks for.
 */
export function gamePackProblems(entry: CatalogEntry): string[] {
  const { file, media, doc } = entry;
  const game = gameByKey(file.game ?? '');
  if (!game) return [`unknown game ${file.game}`];
  const out: string[] = [];
  if (file.set && !gameSet(game.key, file.set))
    out.push(`${game.key} has no set ${file.set}`);
  if (file.set && file.premium !== true) out.push('a set of a game is premium');
  const items = doc.items ?? [];
  const n = file.drawCount;
  if (
    !Number.isInteger(n) ||
    n! < BANK_DRAW_RANGE.min ||
    n! > BANK_DRAW_RANGE.max
  )
    out.push(
      `drawCount must be an integer from ${BANK_DRAW_RANGE.min} to ${BANK_DRAW_RANGE.max}`,
    );
  if (file.status !== 'UNLISTED')
    out.push('a game pack is UNLISTED: it opens from the games shelf');
  if (file.format !== game.format)
    out.push(`the pack of ${game.key} must be ${game.format}`);
  if (items.length < BANK_MIN_POOL)
    out.push(`a game pack needs at least ${BANK_MIN_POOL} questions`);
  const input = game.format === 'MAP' ? 'point_map' : 'mcq';
  const shown = new Map<string, string>();
  for (const item of items) {
    if (item.input?.kind !== input)
      out.push(`item ${item.id}: ${game.key} asks ${input} questions only`);
    if (item.input?.options?.some((o) => o.mediaId))
      out.push(`item ${item.id}: the options of a game are words`);
    if (!item.difficulty) out.push(`item ${item.id} has no difficulty`);
    if (item.extra) out.push(`item ${item.id}: a game pack has no extras`);
    const picture = item.prompt?.kind === 'image' && item.prompt.mediaId;
    if (!picture) {
      out.push(`item ${item.id} shows no picture`);
      continue;
    }
    const twin = shown.get(picture);
    if (twin) out.push(`item ${item.id} shows the same picture as ${twin}`);
    else shown.set(picture, item.id);
  }
  (doc.media ?? []).forEach((ref, i) => {
    if (!shown.has(ref.id))
      out.push(`media ${media[i]?.id ?? ref.id} is not shown by any question`);
  });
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
  // A picture pack (every question a picture) is one on purpose; any other
  // pack keeps half its questions as text, which the finale prefers.
  const texts = items.filter(textOnly).length;
  if (texts > 0 && texts * 2 < items.length)
    out.push(
      'a party pack keeps at least half its items without a picture, or is all pictures',
    );
  return out;
}
