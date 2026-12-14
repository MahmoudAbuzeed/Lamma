/**
 * Builds the catalogue's topics (question banks) from batches of
 * multiple-choice questions. Writers and checkers work from the briefs this
 * tool makes and leave JSON files in the work folder `.data/bank` (ignored by
 * git; `BANK_WORK` names another); only `assemble` writes into `content/catalog`.
 *
 *   npx ts-node -P tsconfig.seed.json tools/content/build-bank.ts <command> [options] [slug…]
 *
 *   briefs              a writer's brief per subtopic            (--per 55)
 *   topup               briefs for more questions: each level to --per-level N,
 *                       or the whole topic to --target
 *   prepare-check       checkers' inputs and briefs for questions not checked yet (--chunk 100)
 *   prepare-strict      a second check of what passed, for topics marked `strict` (--chunk 60, --force)
 *   prepare-level       how many players would know each kept question that has no such reading (--chunk 150)
 *   prepare-policy      a reading against the content rules of what passed (--chunk 80)
 *   prepare-repeats     readers who mark questions asking one fact, over all topics (--chunk 150)
 *   image-briefs        picture questions for topics with `pictures`, to --per-level N × share
 *   fetch-candidates    up to three free Commons pictures per picture question, and a sheet to look at
 *   prepare-image-check checkers who look at the pictures (--chunk 15)
 *   assemble            content/catalog/<slug>/ for topics with --min questions
 *                       (--per-level N trims new questions, --out dir, --no-new-pictures)
 *   sample              kept questions to read                   (--n 10, --level hard, --seed text)
 *   backup              the work folder into ~/Backups/lamma-bank (--label name)
 *
 * `topup` takes --sub <n> for one subtopic only and --per <k> for a fixed
 * number of questions a brief; with --per-level, --headroom <x> asks for x
 * times each level's gap (1.3 by default) where many fall as repeats.
 *
 * A question is kept when a checker who did not see the key picked the same
 * option and was sure, nobody flagged it, and the reviewer who saw the key
 * agreed. Its id is a hash of its text, so a topic can grow without the ids
 * of its older questions moving. A question that ships is never dropped to
 * make room: only a reader's `exclude` takes it out.
 *
 * Its level is the writer's, unless the checker's sense of how many players
 * know the answer lies two levels away: then it is the checker's when that is
 * harder, and one level easier than the writer's when that is easier.
 *
 * The content rules (src/content-policy) come last: a question that breaks
 * one for certain is dropped, one with a sign a reader must judge waits for
 * that reading, and every ayah is written as the mushaf writes it.
 */
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { homedir } from 'os';
import { dirname, resolve } from 'path';
import sharp from 'sharp';
import {
  assertBankIdsPreserved,
  assertUniqueBankOwners,
  bankExclusion,
  bankOwner,
  BankOwners,
  ownsBankItem,
  registerBankOwner,
  shippedQuestionsFirst,
} from '../../src/catalog/bank-ownership';
import { normalize } from '../../src/answer-match/normalize';
import {
  BANK_MAX_PICTURE_SHARE,
  CATALOG_DIR,
  CatalogMedia,
  creditRequired,
  POLICY_KEPT_PATH,
  POLICY_KEPT_QUIZ,
  policyKey,
} from '../../src/catalog/catalog';
import {
  AYAH_FAULTS,
  checkContent,
  describeHit,
  isQuranicCategory,
  PolicyHit,
} from '../../src/content-policy/content-policy';
import { quranIndex } from '../../src/content-policy/quran-corpus';
import type { QuizDocument } from '../../src/quiz/quiz-document';
import {
  commonsCredit,
  CommonsFile,
  commonsFile,
  download,
  isFreeLicense,
  searchPictures,
} from './commons';

const ROOT = resolve(__dirname, '../..');
const WORK = resolve(ROOT, process.env.BANK_WORK ?? '.data/bank');
const MANIFEST = resolve(ROOT, 'content/bank/topics.json');
const CATALOG = resolve(ROOT, CATALOG_DIR);
const KEPT = resolve(ROOT, POLICY_KEPT_PATH);
const BACKUPS = resolve(homedir(), 'Backups/lamma-bank');
const LETTERS = ['A', 'B', 'C', 'D'] as const;
type Level = 'EASY' | 'MEDIUM' | 'HARD';
const LEVELS: Level[] = ['EASY', 'MEDIUM', 'HARD'];
/** Written per question kept: about one in eight falls at the checks or as a repeat. */
const HEADROOM = 1.3;
/** Picture questions also fall when no free picture shows the subject clearly. */
const PICTURE_HEADROOM = 1.6;
/** The most questions one writer is asked for; a larger gap takes more rounds. */
const MAX_BRIEF = 60;
/** A writer's run costs about the same for 2 questions as for 20: a small gap goes to fewer subtopics. */
const MIN_BRIEF = 20;
/** The most already-written questions a brief lists for the writer to avoid. */
const MAX_AVOID = 500;
/** A picture question's share of each level when its topic names none. */
const PICTURE_SHARE = 0.1;
/** How many players who like the topic would know the answer, read as a level. */
const KNOWS: Record<string, Level> = {
  most: 'EASY',
  some: 'MEDIUM',
  few: 'HARD',
};

interface Topic {
  slug: string;
  title: string;
  description: string;
  category: string;
  subcategory: string;
  tags: string[];
  status: string;
  strict?: boolean;
  /** Every question is read against the content rules, not only those with a sign. */
  policy?: boolean;
  /**
   * Left the catalogue. Its questions are still loaded, so a twin of one in
   * another topic stays out, but it is never briefed, checked or shipped.
   */
  retired?: boolean;
  /**
   * Why a doubtful word in the title, description or tags stands («أساطير
   * الكرة» are players, not myths). Without it such a word stops `assemble`.
   */
  kept?: string;
  /** The topic that takes this one's questions: for a subject too thin to stand alone. */
  into?: string;
  /**
   * Levels that ran out of new facts: fewer than half of a round's questions
   * survived. `topup` writes no more briefs for them.
   */
  full?: Level[];
  /** Explicit removals from this bank only, including questions folded into it. */
  exclude?: Record<string, string>;
  /** Picture questions: what kinds of picture fit, and their share of each level. */
  pictures?: { kinds: string[]; share?: number };
  subtopics: Record<string, string>;
}

interface Manifest {
  lang: string;
  drawCount: number;
  /** Questions a reader found wrong after the checks, by id, with the reason. */
  exclude?: Record<string, string>;
  topics: Topic[];
}

/** What a picture question shows, as its writer asked for it. */
interface PictureSpec {
  /** What the picture must show, precisely; kept as the picture's alt for reviewers. */
  subject: string;
  /** Words that find such a picture on Wikimedia Commons. */
  search: string;
  /** A Commons file the writer knows ("File:…"), tried first. */
  file?: string;
}

interface Question {
  id: string;
  slug: string;
  /** 1-based index of the subtopic in the manifest; 0 for a picture question. */
  sub: number;
  q: string;
  right: string;
  wrong: string[];
  level: Level;
  fact: string;
  picture?: PictureSpec;
  /** The picture a checker chose for it. */
  media?: CommonsFile;
  /** A reader's sense of its level, when there is one. */
  knows?: Level;
}

interface Verdict {
  agree: boolean;
  sure: boolean;
  flag: string;
  keyOk: boolean;
  factOk: boolean;
  /** The checker's sense of the level, when it was asked. */
  knows?: Level;
  /** For a picture question: the candidate the checker chose, 1-based; 0 for none. */
  candidate?: number;
}

interface MapRow {
  n: number;
  id: string;
  /** Position of each shown option in [right, ...wrong]. */
  perm: number[];
}

// ─── Small helpers ──────────────────────────────────────────────────

const sha = (s: string) => createHash('sha1').update(s).digest();

function readJson<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  let text = readFileSync(path, 'utf8').trim();
  // A batch sometimes arrives wrapped in a Markdown fence.
  text = text.replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '');
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function write(path: string, body: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
}

const writeJson = (path: string, value: unknown) =>
  write(path, `${JSON.stringify(value, null, 1)}\n`);

const westernDigits = (s: string) =>
  s
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

const tidy = (s: unknown) =>
  typeof s === 'string' ? westernDigits(s).replace(/\s+/g, ' ').trim() : '';

/** Normalized, with the article off every word, so «القاهرة» meets «قاهرة». */
const bare = (s: string) =>
  normalize(s)
    .split(' ')
    .map((t) => t.replace(/^ال(?=\S{2,})/, ''))
    .join(' ');

/** A fixed shuffle of 0..n-1 drawn from the bytes of a hash of `seed`. */
function shuffled(n: number, seed: string): number[] {
  const order = Array.from({ length: n }, (_, i) => i);
  const bytes = sha(seed);
  for (let i = n - 1; i > 0; i--) {
    const j = bytes[i % bytes.length] % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

const naturally = (a: string, b: string) =>
  a.localeCompare(b, 'en', { numeric: true });

function filesOf(dir: string, pattern: RegExp): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => pattern.test(f))
    .sort(naturally);
}

function loadManifest(): Manifest {
  const manifest = readJson<Manifest>(MANIFEST);
  if (!manifest) throw new Error(`Cannot read ${MANIFEST}`);
  return manifest;
}

interface Shipped {
  /** Question id → every bank whose quiz.json holds it, after explicit exclusions. */
  ids: BankOwners;
  /** Commons file → the question that shows it. */
  files: Map<string, string>;
  /** Topic → its media.json records, by question id. */
  media: Map<string, Map<string, CatalogMedia>>;
}

let shippedCache: Shipped | null = null;

/** What content/catalog holds now: players may have seen it, so it stays. */
function shipped(manifest: Manifest): Shipped {
  if (shippedCache) return shippedCache;
  const out: Shipped = { ids: new Map(), files: new Map(), media: new Map() };
  for (const topic of manifest.topics) {
    const file = readJson<{ doc?: { items?: { id: string }[] } }>(
      resolve(CATALOG, topic.slug, 'quiz.json'),
    );
    for (const item of file?.doc?.items ?? [])
      if (!bankExclusion(manifest, topic.slug, item.id))
        registerBankOwner(out.ids, item.id, topic.slug);
    const media =
      readJson<CatalogMedia[]>(resolve(CATALOG, topic.slug, 'media.json')) ??
      [];
    out.media.set(topic.slug, new Map(media.map((m) => [m.id, m])));
    for (const m of media) if (m.commons) out.files.set(m.commons, m.id);
  }
  assertUniqueBankOwners(out.ids);
  shippedCache = out;
  return out;
}

// ─── Reading what writers left ──────────────────────────────────────

const OPEN_ENDED = /(كل|جميع)\s+ما\s+(سبق|ذكر)|لا\s+شي[ءئ]?\s+مما\s+(سبق|ذكر)/;
const DATED = /الحالي|حاليا|حتى\s+ال[آا]ن|لحد\s+دلوقتي|دلوقتي/;

const LEVEL_OF: Record<string, Level> = {
  easy: 'EASY',
  medium: 'MEDIUM',
  hard: 'HARD',
};

/**
 * The question ready for the catalogue, or why it cannot be used. A picture
 * question (sub 0) also names what its picture shows; its words («ما اسم هذا
 * المعلم؟») repeat by design, so its id also hashes its answer.
 */
function clean(raw: unknown, slug: string, sub: number): Question | string {
  if (!raw || typeof raw !== 'object') return 'not an object';
  const r = raw as Record<string, unknown>;
  let picture: PictureSpec | undefined;
  if (sub === 0) {
    const subject = tidy(r.subject);
    const search = tidy(r.search);
    const file = tidy(r.file);
    if (!subject || !search) return 'picture without subject or search';
    picture = {
      subject,
      search,
      ...(/^File:.+\.\w+$/i.test(file) && { file }),
    };
  }
  const q = tidy(r.q);
  const right = tidy(r.right);
  const wrong = Array.isArray(r.wrong) ? r.wrong.map(tidy) : [];
  const level = LEVEL_OF[tidy(r.level).toLowerCase()];
  let fact = tidy(r.fact);
  if (q.length < 8 || q.length > 300) return 'question length';
  if (!right || wrong.length !== 3 || wrong.some((w) => !w))
    return 'needs one right and three wrong options';
  const options = [right, ...wrong];
  if (options.some((o) => o.length > 120)) return 'option too long';
  const keys = options.map((o) => normalize(o));
  if (new Set(keys).size !== 4) return 'options repeat';
  if (!level) return 'unknown level';
  if (options.some((o) => OPEN_ENDED.test(o)))
    return 'all or none of the above';
  if (DATED.test(q)) return 'changes with time';
  const stem = normalize(q);
  if (!stem) return 'empty question';
  const answer = bare(right);
  if (answer.length >= 4 && ` ${bare(q)} `.includes(` ${answer} `))
    return 'answer inside the question';
  if (fact.length > 300) fact = '';
  const key = picture ? `pic:${stem}|${answer}` : stem;
  return {
    id: `q${sha(key).toString('hex').slice(0, 12)}`,
    slug,
    sub,
    q,
    right,
    wrong,
    level,
    fact,
    ...(picture && { picture }),
  };
}

const LEVEL_LETTER: Record<Level, string> = {
  EASY: 'e',
  MEDIUM: 'm',
  HARD: 'h',
};

/** A writer's file: `3.json` (first briefs), `t2-3.json`, `t4-3-h.json` (one level), `p1-h-2.json` (pictures). */
const RAW_FILE = /^(?:(?:t\d+-)?(\d+)(?:-[emh])?|p\d+-[emh](?:-\d+)?)\.json$/;

interface Loaded {
  questions: Question[];
  rejected: Map<string, number>;
  badFiles: string[];
  files: number;
}

function loadRaw(slug: string): Loaded {
  const dir = resolve(WORK, 'raw', slug);
  const out: Loaded = {
    questions: [],
    rejected: new Map(),
    badFiles: [],
    files: 0,
  };
  for (const file of filesOf(dir, RAW_FILE)) {
    out.files += 1;
    const sub = Number(RAW_FILE.exec(file)![1] ?? 0);
    const parsed = readJson<unknown>(resolve(dir, file));
    const list = Array.isArray(parsed)
      ? parsed
      : ((parsed as { questions?: unknown[] } | null)?.questions ?? null);
    if (!Array.isArray(list)) {
      out.badFiles.push(`${slug}/${file}`);
      continue;
    }
    for (const raw of list) {
      const cleaned = clean(raw, slug, sub);
      if (typeof cleaned === 'string')
        out.rejected.set(cleaned, (out.rejected.get(cleaned) ?? 0) + 1);
      else out.questions.push(cleaned);
    }
  }
  return out;
}

const FILLER = new Set(
  'ما من في هو هي اي انهي مين كم متي امتي اين فين علي الي عن هل ده دي اللي التي الذي كان كانت تم'.split(
    ' ',
  ),
);

const tokens = (q: string) =>
  new Set(
    bare(q)
      .split(' ')
      .filter((t) => (t.length > 1 || /\d/.test(t)) && !FILLER.has(t)),
  );

/** How much two sets of words share, 0..1. */
function overlap(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const t of a) if (b.has(t)) shared += 1;
  const union = a.size + b.size - shared;
  return union > 0 ? shared / union : 0;
}

/**
 * Two questions that ask the same thing in other words. A bare small number
 * answers many different questions («كام مرة كانت فرنسا وصيفة؟» and the same
 * of Italy), so with one the wording must be nearly the same.
 */
function sameAsk(a: Set<string>, b: Set<string>, bareNumber: boolean): boolean {
  const numbers = (s: Set<string>) =>
    [...s]
      .filter((t) => /\d/.test(t))
      .sort()
      .join(',');
  return numbers(a) === numbers(b) && overlap(a, b) >= (bareNumber ? 0.8 : 0.6);
}

interface Asked {
  text: string;
  question: Set<string>;
  answer: Set<string>;
  published: boolean;
}

/**
 * One fact asked from both ends: «ما عاصمة فرنسا؟ باريس» and «باريس عاصمة أي
 * دولة؟ فرنسا». Each answer stands in the other question and the rest of the
 * two questions agrees: two shared words, or one when both are short. That
 * keeps «برج القاهرة في أي دولة؟ مصر» apart from «ما عاصمة مصر؟ القاهرة».
 */
function mirrored(a: Asked, b: Asked): boolean {
  const within = (words: Set<string>, text: Set<string>) =>
    [...words].every((w) => text.has(w));
  if (!within(a.answer, b.question) || !within(b.answer, a.question))
    return false;
  const shared = [...a.question].filter(
    (w) => b.question.has(w) && !a.answer.has(w) && !b.answer.has(w),
  ).length;
  const short = a.question.size <= 4 && b.question.size <= 4;
  return shared >= 2 || (shared === 1 && short);
}

function indexed<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

interface All {
  bySlug: Map<string, Question[]>;
  loaded: Map<string, Loaded>;
  repeats: Map<string, number>;
}

/**
 * Every usable question of every topic, without repeats: the same text,
 * nearly the same answer asked in nearly the same words («سبع» and
 * «سبع رحلات»), or one fact asked from both ends is kept once, in the first
 * topic of the manifest that has it. A picture question repeats one with the
 * same words and answer; the same picture is caught once checkers chose it.
 * Last, the pairs readers marked as one fact (`prepare-repeats`) lose their
 * newer question, never one that ships.
 */
function loadAll(manifest: Manifest): All {
  const bySlug = new Map<string, Question[]>();
  const loaded = new Map<string, Loaded>();
  const repeats = new Map<string, number>();
  const ids = new Set<string>();
  const byAnswerWord = new Map<string, Asked[]>();
  const byQuestionWord = new Map<string, Asked[]>();
  const ships = shipped(manifest).ids;

  /** Whether the question stays: no other one has its id or asks its fact. */
  const consider = (slug: string, question: Question): boolean => {
    if (bankExclusion(manifest, slug, question.id)) return false;
    const repeat = () => {
      repeats.set(slug, (repeats.get(slug) ?? 0) + 1);
      return false;
    };
    if (question.picture) {
      if (ids.has(question.id)) return repeat();
      ids.add(question.id);
      return true;
    }
    const words = tokens(question.right);
    // A one-character answer («8») has no words: it stands for itself.
    const answer = words.size ? words : new Set([normalize(question.right)]);
    const asked: Asked = {
      text: `${question.q} → ${question.right}`,
      question: tokens(question.q),
      answer,
      published: ownsBankItem(ships, bankOwner(manifest, slug), question.id),
    };
    const twin =
      [...answer]
        .flatMap((word) => byAnswerWord.get(word) ?? [])
        .find(
          (other) =>
            overlap(answer, other.answer) >= 0.5 &&
            sameAsk(
              asked.question,
              other.question,
              /^\d{1,2}$/.test(normalize(question.right)),
            ),
        ) ??
      (byQuestionWord.get([...answer][0]) ?? []).find((other) =>
        mirrored(asked, other),
      );
    // Heuristic similarity cannot silently remove an existing published ID.
    // Confirmed legacy repeats need explicit exclusions, as reader pairs do.
    const publishedTwin = asked.published && twin?.published;
    if (ids.has(question.id) || (twin && !publishedTwin)) {
      if (twin && process.env.BANK_SHOW_REPEATS)
        console.error(`${asked.text}\n   = ${twin.text}`);
      return repeat();
    }
    ids.add(question.id);
    for (const word of answer) indexed(byAnswerWord, word, asked);
    for (const word of asked.question) indexed(byQuestionWord, word, asked);
    return true;
  };

  for (const topic of manifest.topics)
    loaded.set(topic.slug, loadRaw(topic.slug));
  const keep = new Set<Question>();
  // What ships is read first, so a new question that repeats it is the one
  // left out, whichever topic each belongs to.
  for (const question of shippedQuestionsFirst(
    manifest,
    manifest.topics.flatMap((topic) => loaded.get(topic.slug)!.questions),
    ships,
  ))
    if (consider(question.slug, question)) keep.add(question);
  for (const topic of manifest.topics)
    bySlug.set(
      topic.slug,
      loaded.get(topic.slug)!.questions.filter((q) => keep.has(q)),
    );

  const order = new Map<string, number>();
  for (const list of bySlug.values())
    for (const q of list) order.set(q.id, order.size);
  const gone = new Set<string>();
  for (const [a, b] of loadRepeatPairs()) {
    if (!order.has(a) || !order.has(b)) continue;
    if (ships.has(a) && ships.has(b)) continue;
    const newer = ships.has(a)
      ? b
      : ships.has(b)
        ? a
        : order.get(a)! > order.get(b)!
          ? a
          : b;
    gone.add(newer);
  }
  if (gone.size)
    for (const [slug, list] of bySlug) {
      const left = list.filter((q) => !gone.has(q.id));
      if (left.length === list.length) continue;
      repeats.set(slug, (repeats.get(slug) ?? 0) + list.length - left.length);
      bySlug.set(slug, left);
    }
  return { bySlug, loaded, repeats };
}

/** Pairs of question ids a reader marked as asking one fact (`repeats/<n>.out.json`). */
function loadRepeatPairs(): [string, string][] {
  const dir = resolve(WORK, 'repeats');
  const pairs: [string, string][] = [];
  for (const file of filesOf(dir, /^\d+\.map\.json$/)) {
    const j = Number(file.split('.')[0]);
    const rows = readJson<Record<string, unknown>[]>(
      resolve(dir, `${j}.out.json`),
    );
    if (!Array.isArray(rows)) continue;
    const idOf = new Map(
      (readJson<{ n: number; id: string }[]>(resolve(dir, file)) ?? []).map(
        (r) => [r.n, r.id],
      ),
    );
    for (const row of rows) {
      const a = idOf.get(Number(row.n));
      const b = idOf.get(Number(row.same_as));
      if (a && b && a !== b) pairs.push([a, b]);
    }
  }
  return pairs;
}

// ─── Checks ─────────────────────────────────────────────────────────

const truthy = (v: unknown) => v === true || v === 'true';

interface Checked {
  verdicts: Map<string, Verdict>;
  /** Ids handed to a checker whose answer is not back yet. */
  pending: Set<string>;
  pendingChunks: number[];
  nextChunk: number;
}

/** The checks of a topic's text questions (`check/`) or of its picture questions (`img-check/`). */
function loadChecks(slug: string, folder = 'check'): Checked {
  const dir = resolve(WORK, folder, slug);
  const out: Checked = {
    verdicts: new Map(),
    pending: new Set(),
    pendingChunks: [],
    nextChunk: 1,
  };
  for (const file of filesOf(dir, /^\d+\.map\.json$/)) {
    const j = Number(file.split('.')[0]);
    out.nextChunk = Math.max(out.nextChunk, j + 1);
    const map = readJson<MapRow[]>(resolve(dir, file)) ?? [];
    const blind = readJson<Record<string, unknown>[]>(
      resolve(dir, `${j}.x.json`),
    );
    const review = readJson<Record<string, unknown>[]>(
      resolve(dir, `${j}.y.json`),
    );
    if (!Array.isArray(blind) || !Array.isArray(review)) {
      out.pendingChunks.push(j);
      for (const row of map) out.pending.add(row.id);
      continue;
    }
    const blindByN = new Map(blind.map((b) => [Number(b.n), b]));
    const reviewByN = new Map(review.map((r) => [Number(r.n), r]));
    for (const row of map) {
      const b = blindByN.get(row.n);
      const r = reviewByN.get(row.n);
      const letter = tidy(b?.pick).toUpperCase();
      const shown = LETTERS.indexOf(letter as (typeof LETTERS)[number]);
      const knows = KNOWS[tidy(b?.knows).toLowerCase()];
      out.verdicts.set(row.id, {
        agree: shown >= 0 && row.perm[shown] === 0,
        sure: truthy(b?.sure),
        flag: b ? tidy(b.flag) : 'unchecked',
        keyOk: truthy(r?.key_ok),
        factOk: truthy(r?.fact_ok),
        ...(knows && { knows }),
        ...(b?.candidate !== undefined && {
          candidate: Number(b.candidate) || 0,
        }),
      });
    }
  }
  return out;
}

interface StrictRow {
  ok: boolean;
  factOk: boolean;
}

interface Readings<T> {
  verdicts: Map<string, T>;
  /** Ids handed to a reader whose answer is not back yet. */
  pending: Set<string>;
  pendingChunks: number[];
  nextChunk: number;
}

/** The answers of a reading that follows the checks (`<folder>/<slug>/<n>.out.json`). */
function loadReadings<T>(
  folder: string,
  slug: string,
  rowOf: (row: Record<string, unknown> | undefined) => T,
): Readings<T> {
  const dir = resolve(WORK, folder, slug);
  const verdicts = new Map<string, T>();
  const pending = new Set<string>();
  const pendingChunks: number[] = [];
  let nextChunk = 1;
  for (const file of filesOf(dir, /^\d+\.map\.json$/)) {
    const j = Number(file.split('.')[0]);
    nextChunk = Math.max(nextChunk, j + 1);
    const map = readJson<MapRow[]>(resolve(dir, file)) ?? [];
    const rows = readJson<Record<string, unknown>[]>(
      resolve(dir, `${j}.out.json`),
    );
    if (!Array.isArray(rows)) {
      pendingChunks.push(j);
      for (const row of map) pending.add(row.id);
      continue;
    }
    const byN = new Map(rows.map((r) => [Number(r.n), r]));
    for (const row of map) verdicts.set(row.id, rowOf(byN.get(row.n)));
  }
  return { verdicts, pending, pendingChunks, nextChunk };
}

const loadStrict = (slug: string) =>
  loadReadings<StrictRow>('strict', slug, (r) => ({
    ok: truthy(r?.ok),
    factOk: truthy(r?.fact_ok),
  }));

interface PolicyRow {
  ok: boolean;
  factOk: boolean;
  /** `religion`, `palestine` or `ayah` when the question goes. */
  rule: string;
  why: string;
}

const loadPolicy = (slug: string) =>
  loadReadings<PolicyRow>('policy', slug, (r) => ({
    ok: truthy(r?.ok),
    factOk: r?.fact_ok === undefined ? true : truthy(r.fact_ok),
    rule: tidy(r?.rule),
    why: tidy(r?.why),
  }));

/** A reader's sense of how many players know the answer (`level/<slug>/<n>.out.json`). */
const loadLevels = (slug: string) =>
  loadReadings<Level | undefined>(
    'level',
    slug,
    (r) => KNOWS[tidy(r?.knows).toLowerCase()],
  );

/**
 * The level a question is played at: the writer's, unless a reader who
 * judged how many players know the answer put it two levels away. Readers
 * overrate what most players know, so a reader makes a question at most one
 * level easier: HARD read as EASY plays as MEDIUM.
 */
function calibrated(writer: Level, reader: Level | undefined): Level {
  if (!reader) return writer;
  const w = LEVELS.indexOf(writer);
  const r = LEVELS.indexOf(reader);
  if (r - w >= 2) return reader;
  if (w - r >= 2) return LEVELS[w - 1];
  return writer;
}

const passed = (v: Verdict | undefined) =>
  !!v && v.agree && v.sure && v.flag === '' && v.keyOk && v.candidate !== 0;

/** Why a checked question was dropped (the first reason that applies). */
function dropReason(v: Verdict): string {
  if (v.flag === 'unchecked') return 'not answered by the checker';
  if (v.flag) return `flagged ${v.flag}`;
  if (v.candidate === 0) return 'no usable picture';
  if (!v.agree) return 'checker picked another option';
  if (!v.sure) return 'checker was not sure';
  return 'reviewer doubted the key';
}

/** Candidate pictures per picture question (`img/<slug>/candidates.json`). */
type Candidates = Record<string, CommonsFile[]>;

const candidatesPath = (slug: string) =>
  resolve(WORK, 'img', slug, 'candidates.json');

const sheetPath = (slug: string, id: string) =>
  resolve(WORK, 'img', slug, `${id}.jpg`);

const loadCandidates = (slug: string): Candidates =>
  readJson<Candidates>(candidatesPath(slug)) ?? {};

function chunksOf<T>(list: T[], max: number): T[][] {
  if (!list.length) return [];
  const count = Math.ceil(list.length / max);
  const size = Math.ceil(list.length / count);
  return Array.from({ length: count }, (_, i) =>
    list.slice(i * size, (i + 1) * size),
  );
}

function shownOptions(question: Question): {
  perm: number[];
  options: Record<string, string>;
  keyLetter: string;
} {
  const all = [question.right, ...question.wrong];
  const perm = shuffled(4, `check:${question.id}`);
  const options: Record<string, string> = {};
  perm.forEach((from, shown) => (options[LETTERS[shown]] = all[from]));
  return { perm, options, keyLetter: LETTERS[perm.indexOf(0)] };
}

// ─── Briefs ─────────────────────────────────────────────────────────

const STRICT_RULES = `
This topic is religious, so the bar is higher:
- Only what the Quran states plainly or what the well-known sources of the seerah agree on.
- Nothing the schools of thought differ on, no rulings (fiqh), no grading of hadith.
- Counts of verses and the order of surahs follow the Hafs mushaf printed in Egypt.
- Write in standard Arabic here, not colloquial. Never retell a verse in your own words in a way that could change its meaning: name the story, or quote the well-known wording exactly.
- The four options of a question are all real ayahs or none of them is. Never set a real ayah beside words you made up to sound like one: ask for the surah, the prophet, the place or the number instead.
- Respectful wording; the usual short honorifics are enough.`;

const HOUSE_RULES = `House rules, with no exceptions:
   - Religion is Islam only. No question about another religion (its beliefs, scripture, saints, clergy, feasts, worship, religious art or symbols) and none about any god, goddess or mythology (Greek, Roman, Norse, ancient Egyptian, Hindu or any other). Never call anyone or anything a god («إله», «آلهة», «معبود») and never name one, in a question, an option or the fact. No Christmas, Easter, Halloween, Valentine's Day, Diwali, Hanukkah or carnival. A church, a cathedral or a temple may appear only as a place: where it stands, who built it, how tall it is.
   - Palestine only. Never name Israel, its leaders, army, institutions, currency or language, and never write a question that needs it to be a state: no war called by its name for it, no treaty with it, no line or city it holds. The land is فلسطين and its cities (القدس، يافا، حيفا، عكا، الناصرة) are Palestinian cities. The Quran's «بني إسرائيل» is fine.
   - The Quran is quoted word for word or not at all: inside «», followed by the surah and ayah as (البقرة: 255). Tashkil is added for you. Never put your own retelling of an ayah inside quote marks and never write words that only sound like a verse.`;

const LEVEL_RULES = `- easy: most people who like the topic get it right: the famous name, the main event, the best-known fact. Still a real question with believable wrong options, never a childish one that anybody answers without knowing the topic.
- medium: a regular fan of the topic knows it. A casual player has to think, and at least two of the options look possible to them.
- hard: a well-read fan knows it: a year, a number, a lesser-known name, a detail of a famous event, the second or third of something rather than the first. The wrong options are close (neighbouring years, people of the same era, cities of the same country), so a guess rarely lands. Still a fact anyone can look up: never a trick, never a figure nobody keeps in mind (an exact attendance, a minor statistic).`;

interface WriterOptions {
  /** Questions already written for this part, one line each, for the writer to avoid. */
  avoid?: string[];
  /** Most of the questions at this level, the rest spread over the others. */
  wanted?: Level;
  /** Every question at this level. */
  only?: Level;
  /** Kept questions of the topic at `only`, to show what it means here. */
  examples?: Question[];
}

const ENTERTAINMENT_RULES = `Lamma is an entertainment game. Where the topic allows, include a mix of amusing real facts, unexpected everyday details and playful questions in natural Egyptian-readable Arabic. Aim for roughly one in five questions to have that appeal when certain facts support it. Let the fact provide the humour; never invent a story, use a rumour or force a joke to reach a quota. Keep the assigned difficulty and believable same-kind options. Never use joke answers, imaginary anatomy or impossible mechanisms as wrong choices. If the question narrows a category, all four choices must fit it: a bird-of-prey question must not put one eagle beside a duck, canary and pigeon. Avoid a defining word in an answer that simply repeats the clue. A short surprising detail in "fact" is welcome. Avoid ridicule, stereotypes and jokes about religion, tragedy or suffering; keep religious topics respectful.`;

function writerBrief(
  topic: Topic,
  sub: number,
  count: number,
  out: string,
  opts: WriterOptions = {},
): string {
  const { avoid = [], wanted, only, examples = [] } = opts;
  const keys = Object.keys(topic.subtopics);
  const scope = topic.subtopics[keys[sub - 1]];
  const others = keys
    .filter((_, i) => i !== sub - 1)
    .map((k) => `- ${topic.subtopics[k]}`)
    .join('\n');
  const easy = Math.round(count * 0.35);
  const hard = Math.round(count * 0.29);
  const mix = only
    ? `Every one of them ${only.toLowerCase()}: the topic has enough easier questions, and players who pick ${only.toLowerCase()} get only these.`
    : wanted
      ? `Most of them ${wanted.toLowerCase()}, the rest spread over the other two levels.`
      : `${easy} easy, ${count - easy - hard} medium, ${hard} hard.`;
  const shown = examples.length
    ? `
Questions of this topic that readers judged ${only!.toLowerCase()}. Write at this level, about other facts:
${examples.map((e) => `- ${e.q} → ${e.right}`).join('\n')}
`
    : '';
  return `You are writing trivia questions for Lamma, an Arabic trivia game played mostly by Egyptians.
This brief is self-contained. Do not read old memories, run logs or other jobs' outputs. Previous questions you need to avoid are included in this brief.

Topic: ${topic.title}
Your part of the topic, and nothing outside it: ${scope}

Other writers cover the rest of the topic, so leave these to them:
${others}

Write ${count} multiple-choice questions. ${mix}
Your part is wide. Across its different people, places, dates, works and angles there is room for ${count} questions built on facts you are sure of, so aim for the full ${count} and keep looking for a new angle before you stop. Only when you truly cannot find another fact you are certain of, stop short: a shorter file is better than a guess. Never return an empty file: some names in your part may be unfamiliar, so write about what you know.
${LEVEL_RULES}
${shown}
Rules for every question:
1. Facts only, and only facts you are certain of. If you are not sure, write another question instead. A wrong answer key is the worst mistake you can make here.
2. One option is right and three are wrong. The wrong ones are the same kind of thing as the right one (a year among years, a city among cities) and about as long, believable to someone who does not know, clearly wrong to someone who does. Never "all of the above" or "none of the above". No giveaway: no wrong option that is absurd or of another kind, no wording that points at the answer.
3. Nothing that changes with time: no "current", "latest", "so far", "this season", no records likely to be broken, nothing that happened after 2022.
4. The question does not contain its answer and makes sense on its own.
5. No two questions ask for the same fact. Spread over the whole of your part: different people, places, years and events. Vary the shape too: at most a fifth of the questions may follow one pattern (such as "how many …" or "in which year …").
6. Language: simple, clear Arabic that an Egyptian reads easily. Light Egyptian wording is welcome («مين», «إمتى», «أنهي», «إيه») while names and facts stay standard. Western digits (1990, never ١٩٩٠). Foreign names in the Arabic spelling Egyptians use.
7. A question is at most 140 characters, an option at most 60.
8. No politics of today, nothing sectarian, offensive or sexual.
9. ${HOUSE_RULES}
10. "fact": one short sentence (at most 140 characters) that adds something interesting about the answer and is certainly true. Use "" when you have nothing certain to add.
11. ${ENTERTAINMENT_RULES}
${topic.strict ? STRICT_RULES : ''}${
    avoid.length
      ? `
These questions are already written. Do not ask for the same facts again, in other words or from the other end:
${avoid.map((q) => `- ${q}`).join('\n')}
`
      : ''
  }
Output: write one UTF-8 JSON file at
${out}
holding a single array of objects and nothing else:
[{"q": "…؟", "right": "…", "wrong": ["…", "…", "…"], "level": "${only ? only.toLowerCase() : 'easy'}", "fact": "…"}]
"level" is "easy", "medium" or "hard". Write the file with one Write call, then reply with only the number of questions in it.
`;
}

const KNOWS_RULE = (topic: string) =>
  `"knows": of Egyptian players who like «${topic}», how many would pick the right option: "most", "some" or "few". Judge the players, not yourself.`;

function checkerBrief(
  topic: Topic,
  a: string,
  b: string,
  x: string,
  y: string,
): string {
  return `You are checking questions for an Arabic trivia game. A wrong answer shown to players is far worse than a good question dropped, so be strict. Work in two steps, in this order.
This brief is self-contained. Do not read memories, run logs, the catalogue or other jobs' inputs or outputs. Use this brief and its specified input files.

Step 1: answer without the key.
For an auditable order, read the input files with separate shell cat calls and write each output using its literal path. Finish the blind file before reading the key; never rewrite the blind file after seeing the key.
Read ${a}
It is an array of {"n", "q", "options": {"A", "B", "C", "D"}}. For each question, pick the option you believe is right, from what you know. Write
${x}
as one JSON array with an entry for every question:
[{"n": 1, "pick": "A", "sure": true, "flag": "", "knows": "some"}]
- "sure": true only when you know the answer. false when you are guessing, or when it can be argued.
- ${KNOWS_RULE(topic.title)}
- "flag": "" when the question is fine. Otherwise one of "two_right" (more than one option is right), "none_right", "ambiguous" (not clear what is asked), "dated" (the answer can change with time), "answer_in_question", "offensive", "policy" (it is about a religion other than Islam, including religious art or symbols, a god or a myth, or a feast that is not Islamic; it names Israel or needs it to be a state; or it sets a real ayah of the Quran beside made-up wording that sounds like one).
Do not open any other file before this one is written.

Step 2: review with the key.
Read ${b}
It holds the same questions with the option the author marked as right ("key") and a "fact" shown to players after they answer. Write
${y}
as one JSON array with an entry for every question:
[{"n": 1, "key_ok": true, "fact_ok": true}]
- "key_ok": false when the marked option is wrong, when you are not confident it is right, or when another option is right too.
- Also set "key_ok" false when any wrong option is absurd, of a different kind or a giveaway. All three wrong options must be believable to someone who does not know the fact; playful wording does not excuse joke answers. For example, reject "a magnet in its belly" as an explanation of how a fly sticks to a surface. Keep the humour in the true fact.
- Also set "key_ok" false if the question clearly falls outside the topic «${topic.title}» and its parts: ${Object.values(topic.subtopics).join('; ')}. A true fact from an unrelated topic does not belong in this bank.
- "fact_ok": false when the fact is wrong, doubtful, can change with time or does not fit the question. true for an empty fact.

Reply with only the number of questions you checked.
`;
}

function strictBrief(topic: Topic, input: string, out: string): string {
  return `You are the last reviewer of questions on a religious topic («${topic.title}») for an Arabic trivia game played by Muslims of different schools. A mistake here offends players, so drop anything you would not put your name to.

Read ${input}
It is an array of {"n", "q", "options": {"A", "B", "C", "D"}, "key", "fact"}: "key" is the option marked as right, "fact" is shown after the answer.

Write ${out}
as one JSON array with an entry for every question:
[{"n": 1, "ok": true, "fact_ok": true}]
- "ok": true only when the marked option is certainly right, no other option can be defended, the wording is respectful, and the point is one the Quran states plainly or the well-known sources agree on. false for anything scholars differ on, any ruling (fiqh), any retelling of a verse that changes its meaning, any ayah quoted with a word wrong or missing, any option made up to sound like a verse beside a real one, and anything you are not sure of. Counts of verses and the order of surahs are judged by the Hafs mushaf printed in Egypt.
- "fact_ok": true only when the fact is certainly right by the same standard. true for an empty fact.

Reply with only the number of questions you reviewed.
`;
}

function policyBrief(topic: Topic, input: string, out: string): string {
  return `You are reading questions of Lamma, an Arabic trivia game, against its three content rules. They are the owner's rules and they are not up for debate: apply them as written. The topic is «${topic.title}».

Rule 1. Religion is Islam only.
Goes: a question whose subject is another religion (its beliefs, scripture, saints, clergy, feasts, worship, religious art or symbols), or any god, goddess or mythology (Greek, Roman, Norse, ancient Egyptian, Mesopotamian, Hindu or any other), or a festive day that is not Islamic (Christmas, Easter, Halloween, Valentine's Day, Diwali, Hanukkah, carnival, Thanksgiving). Goes too: any wording, in the question, an option or the fact, that calls anyone or anything other than Allah a god («إله», «آلهة», «إلهة», «معبود») or that names such a god, even as a wrong option.
Stays: a plain fact of place, history, art or science that only passes by a religious word. Where a cathedral, a temple or a monastery stands, who built it, when, how tall it is. The Vatican as the smallest state. The Crusades as wars. A king's own name (توت عنخ آمون). A planet, a rocket, a ship, a brand or a film that carries an old name, when the question is about the planet or the brand and says nothing of the god. Islam's own telling always stays: the prophets, the Injil and the Torah as books Allah sent down, the People of the Book, the idols of Quraysh when they are called «صنم/أصنام».
The test: apply the prohibited-subject rule first. A religious artwork remains a prohibited subject when the question asks for its artist, material, date or location: for example the biblical Moses or David sculptures, the Last Supper, or the biblical paintings in the Sistine Chapel. The building-only exception covers geographical and architectural facts about a church or temple. For allowed subjects, plain facts of place, history, art or science stay.

Rule 2. Palestine only.
Goes: anything that names Israel or needs it to be a state, even with the name left out: its leaders and army, its institutions, currency and language (Hebrew as a living state's language), a war called by its name for it (حرب الأيام الستة، حرب يوم الغفران), a line, a city or land it holds (خط بارليف، إيلات), a treaty or talks with it (كامب ديفيد، معاهدة السلام), the prizes given for them.
Stays: Egypt's and the Arabs' own side of the wars of 1948, 1956, 1967 and 1973 when the other side is neither named nor pointed at: the date of the October war, its Egyptian commanders and heroes, the crossing of the canal, the War of Attrition, 1956 told through Britain and France. Palestine, its cities and its history stay. The Quran's «بني إسرائيل» stays.

Rule 3. The Quran is quoted exactly.
A sign "ayah_mixed_choices" means one option is the wording of the mushaf and another is not. Goes: a question that asks what the Quran or a prophet said and whose wrong options are sentences made up to sound like verses or like sacred speech. Stays: a question whose options are plain answers (a place, a number, a thing, a time, a name) where one merely is the Quran's own wording.

Read ${input}
It is an array of {"n", "q", "options": {"A", "B", "C", "D"}, "key", "fact", "signs"}. "signs" lists what a word search found; it finds words, not meaning, so it misses things and it raises false alarms. Judge every question in the file on the whole of its text, with or without signs.

Write ${out}
as one JSON array with an entry for every question, in the same order:
[{"n": 1, "ok": true, "fact_ok": true, "rule": "", "why": ""}]
- "ok": false when the question or any of its options breaks a rule. "rule" is then "religion", "palestine" or "ayah", and "why" says it in a few English words.
- "fact_ok": false when only the fact breaks a rule: the question stays and the fact is dropped.
- When "ok" is true and the question came with signs, "why" says in a few English words why it stays ("where the cathedral stands", "a king's name"). Otherwise "why" is "".
- In doubt, the question goes. A good question lost costs little; one that breaks a rule costs the owner's trust.

Write the file with one Write call, then reply with only two numbers: how many questions you read and how many go.
`;
}

function levelBrief(topic: Topic, input: string, out: string): string {
  return `You are judging how hard trivia questions are for Lamma, an Arabic trivia game played mostly by Egyptians. The topic is «${topic.title}».

Read ${input}
It is an array of {"n", "q", "options": {"A", "B", "C", "D"}, "key"}: "key" is the right option.

Write ${out}
as one JSON array with an entry for every question, in the same order:
[{"n": 1, "knows": "some"}]
- ${KNOWS_RULE(topic.title)}
- "most": the famous name, the main event, the best-known fact; a player who likes the topic gets it without much thought.
- "some": a regular fan knows it; a casual player has to think, and two options look possible.
- "few": a well-read fan knows it: a year, a number, a lesser-known name, a detail.

Write the file with one Write call, then reply with only the number of questions you judged.
`;
}

function repeatsBrief(input: string, out: string): string {
  return `You are looking for repeats in the questions of Lamma, an Arabic trivia game. Two questions repeat when a player who answered one has learnt the answer of the other: the same fact asked in other words, or asked from the other end. Two questions that share an answer but ask different facts do not repeat («ما عاصمة فرنسا؟ باريس» and «في أي مدينة برج إيفل؟ باريس»).

Read ${input}
It is an array of {"group", "n", "q", "right", "topic"}. Questions of one group share their answer; compare every question with the others of its group.

Write ${out}
as one JSON array with an entry for every question that repeats an earlier one of its group, and nothing for the others:
[{"n": 7, "same_as": 3}]
"same_as" is the "n" of the earlier question. Write [] when nothing repeats.

Write the file with one Write call, then reply with only the number of repeats you found.
`;
}

const PICTURE_RULES = `What a picture may show, with no exceptions:
   - Never a living person, and never a person as the subject when the question only asks who it is.
   - Never a copyrighted character, a logo, a crest, a film or game poster, a book cover, a screenshot.
   - Never anything of a religion other than Islam as the subject: no statue or image of a god or goddess, no icon, no religious painting or scene. A church, a cathedral or a temple may be shown only as a building, for where it stands or who built it.
   - Never a depiction of a prophet, a companion or the Prophet's family, in any form.
   - Never nudity or a revealing picture: many paintings and statues have it, so choose another work. No alcohol.
   - Never Israel's flag, map or emblem, nor a map that names Palestine's land otherwise. A map of Palestine names it Palestine.`;

function pictureBrief(
  topic: Topic,
  level: Level,
  count: number,
  kinds: string[],
  out: string,
  avoid: string[],
): string {
  return `You are writing picture questions for Lamma, an Arabic trivia game played mostly by Egyptians. Each question shows one photo or drawing taken from Wikimedia Commons and asks about what it shows. A tool finds the pictures from what you write; a checker then looks at them.

Topic: ${topic.title}
Pictures of: ${kinds.join('; ')}

Write ${count} picture questions, all ${level.toLowerCase()}.
- easy: what most people who like the topic recognise at once (the Eiffel Tower, a lion, the flag of Brazil).
- medium: what a regular fan recognises (the Treasury of Petra, a cheetah rather than a leopard, the flag of Portugal).
- hard: what a well-read fan recognises: a lesser-known landmark, a precise species, the painter of a well-known painting. A hard question may ask one step beyond the name ("in which country is this?"). Its wrong options are close (landmarks of the same region, animals of the same family).

Rules for every question:
1. The picture and the question lead to one answer. Never a subject that looks like many others (a plain beach, a generic tower, a dish that has twins).
2. The answer cannot be read in the picture: avoid subjects whose usual pictures carry their name (signs, captions, labels, shirts).
3. ${PICTURE_RULES}
4. One option is right and three are wrong, of the same kind, believable, clearly wrong to someone who knows. Never "all of the above" or "none of the above".
5. Nothing that changes with time.
6. The question in simple Arabic an Egyptian reads easily, at most 140 characters, and it does not contain its answer. Vary it: «ما اسم هذا المعلم؟»، «في أي مدينة يقع هذا المبنى؟»، «هذا علم أي دولة؟»، «من رسم هذه اللوحة؟»، «ما اسم هذا الحيوان؟». Options at most 60 characters. Western digits.
7. ${HOUSE_RULES}
8. "fact": one short sentence (at most 140 characters) that adds something certainly true about the answer, or "".
   ${ENTERTAINMENT_RULES}
9. Fields for the picture:
   - "subject": in English, exactly what the picture must show ("Colosseum, Rome, exterior by day").
   - "search": English words that find it on Wikimedia Commons ("Colosseum Rome exterior").
   - "file": only when you know an exact Commons file that shows it ("File:Colosseo 2020.jpg"); otherwise leave it out.
${
  avoid.length
    ? `
These are already asked. Do not show the same subject again:
${avoid.map((a) => `- ${a}`).join('\n')}
`
    : ''
}
Output: write one UTF-8 JSON file at
${out}
holding a single array of objects and nothing else:
[{"subject": "…", "search": "…", "q": "…؟", "right": "…", "wrong": ["…", "…", "…"], "level": "${level.toLowerCase()}", "fact": "…"}]
Write the file with one Write call, then reply with only the number of questions in it.
`;
}

function imageCheckerBrief(
  topic: Topic,
  a: string,
  b: string,
  x: string,
  y: string,
): string {
  return `You are checking picture questions for an Arabic trivia game. A wrong answer or an unsuitable picture shown to players is far worse than a good question dropped, so be strict. Work in two steps, in this order.

Step 1: answer without the key.
Read ${a}
It is an array of {"n", "picture", "candidates", "q", "options": {"A", "B", "C", "D"}}. "picture" is an image file: open it with the Read tool. It shows the candidate pictures side by side, numbered 1 to "candidates". For each question:
- Choose the candidate that shows its subject most clearly and breaks no rule below. 0 when none can be used.
- Answer the question from that picture and the options, from what you know.
Write
${x}
as one JSON array with an entry for every question:
[{"n": 1, "candidate": 2, "pick": "A", "sure": true, "flag": "", "knows": "some"}]
- "sure": true only when you know the answer from the picture. false when you are guessing, or when it can be argued.
- ${KNOWS_RULE(topic.title)}
- "flag": "" when the question and the chosen picture are fine. Otherwise one of "unclear" (no candidate shows one clear thing to answer from), "answer_in_picture" (a caption, sign, label or watermark in the picture gives the answer away), "policy" (see below), "two_right", "none_right", "ambiguous", "dated", "offensive".
  When only some candidates break a rule, choose another one: flag only what the chosen candidate, or every candidate, breaks.
- "policy" is any of: ${PICTURE_RULES.replace(/\n\s*- /g, ' ')} Also a question about a religion other than Islam, a god or a myth, a feast that is not Islamic, or one that names Israel or needs it to be a state.
Do not open any other file before this one is written.

Step 2: review with the key.
Read ${b}
It holds the same questions with the option the author marked as right ("key"), what the author meant the picture to show ("subject") and a "fact" shown to players after they answer. Write
${y}
as one JSON array with an entry for every question:
[{"n": 1, "key_ok": true, "fact_ok": true}]
- "key_ok": false when the marked option is wrong for the picture you chose, when you are not confident it is right, or when another option is right too.
- Also set "key_ok" false when any wrong option is absurd, of a different kind or a giveaway. All three wrong options must be believable to someone who does not know the fact; playful wording does not excuse joke answers. Keep the humour in the true fact.
- "fact_ok": false when the fact is wrong, doubtful, can change with time or does not fit the question. true for an empty fact.

Reply with only the number of questions you checked.
`;
}

// ─── Commands ───────────────────────────────────────────────────────

interface Args {
  command: string;
  slugs: string[];
  options: Record<string, string>;
}

function parseArgs(argv: string[]): Args {
  const [command = '', ...rest] = argv;
  const slugs: string[] = [];
  const options: Record<string, string> = {};
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith('--')) slugs.push(rest[i]);
    else if (rest[i] === '--no-new-pictures')
      options['no-new-pictures'] = 'true';
    else if (rest[i + 1] && !rest[i + 1].startsWith('--'))
      options[rest[i].slice(2)] = rest[++i];
    else options[rest[i].slice(2)] = 'true';
  }
  return { command, slugs, options };
}

function chosen(manifest: Manifest, slugs: string[]): Topic[] {
  const unknown = slugs.filter(
    (s) => !manifest.topics.some((t) => t.slug === s),
  );
  if (unknown.length) throw new Error(`Unknown topic: ${unknown.join(', ')}`);
  const live = manifest.topics.filter((t) => !t.retired);
  return slugs.length ? live.filter((t) => slugs.includes(t.slug)) : live;
}

function briefs(manifest: Manifest, args: Args): void {
  const per = Number(args.options.per ?? 55);
  const jobs: Record<string, number[]> = {};
  for (const topic of chosen(manifest, args.slugs)) {
    const subs = Object.keys(topic.subtopics);
    jobs[topic.slug] = [];
    subs.forEach((_, i) => {
      const out = resolve(WORK, 'raw', topic.slug, `${i + 1}.json`);
      if (Array.isArray(readJson(out))) return;
      write(
        resolve(WORK, 'jobs/w', topic.slug, `${i + 1}.md`),
        writerBrief(topic, i + 1, per, out),
      );
      jobs[topic.slug].push(i + 1);
    });
  }
  console.log(JSON.stringify({ root: WORK, jobs }));
}

/** What the content rules find in one question, apart for its fact. */
interface Signs {
  /** Certain, in the question or an option: the question goes. */
  certain: PolicyHit[];
  /** Certain, in the fact: the fact goes. */
  factCertain: PolicyHit[];
  /** For a reader to judge. */
  doubt: PolicyHit[];
  factDoubt: PolicyHit[];
}

const docOf = (questions: Question[]) =>
  ({
    version: 1,
    format: 'MULTIPLE_CHOICE',
    settings: {
      defaultInput: 'mcq',
      allowedInputs: ['mcq'],
      shuffleOptions: true,
    },
    items: questions.map(itemOf),
  }) as unknown as QuizDocument;

const quranic = (topic: Topic) =>
  isQuranicCategory(topic.category, topic.subcategory);

function signsOf(topic: Topic, questions: Question[]): Map<string, Signs> {
  const out = new Map<string, Signs>(
    questions.map((q) => [
      q.id,
      { certain: [], factCertain: [], doubt: [], factDoubt: [] },
    ]),
  );
  const found = checkContent(
    { doc: docOf(questions), quranic: quranic(topic) },
    quranIndex(),
  );
  for (const hit of [...found.blocked, ...found.review]) {
    const signs = out.get(hit.itemId ?? '');
    if (!signs) continue;
    const inFact = hit.path.endsWith('.explanation');
    if (hit.level === 'block' || AYAH_FAULTS.includes(hit.code))
      (inFact ? signs.factCertain : signs.certain).push(hit);
    else (inFact ? signs.factDoubt : signs.doubt).push(hit);
  }
  return out;
}

interface Let {
  hits: string[];
  why: string;
}

interface TopicState {
  topic: Topic;
  kept: Question[];
  /** Usable questions a checker has not answered for yet. */
  waiting: Question[];
  /** Passed the checks; a reader has not judged them against the content rules yet. */
  unread: { question: Question; signs: PolicyHit[] }[];
  /** Passed the checks with no reading of how many players know them. */
  unleveled: Question[];
  drops: Map<string, number>;
  factsDropped: number;
  /** Level changes a reader's sense of the level made: "EASY→HARD" → count. */
  moved: Map<string, number>;
  /** Kept questions with a sign a reader let stand, and why. */
  let: Map<string, Let>;
}

function stateOf(
  manifest: Manifest,
  all: All = loadAll(manifest),
): Map<string, TopicState> {
  const { bySlug } = all;
  const out = new Map<string, TopicState>();
  // A picture shows once in the catalogue: a shipped question keeps its own.
  const fileUsed = new Map(shipped(manifest).files);
  for (const topic of manifest.topics) {
    const checks = loadChecks(topic.slug);
    const imageChecks = loadChecks(topic.slug, 'img-check');
    const candidates = loadCandidates(topic.slug);
    const levels = loadLevels(topic.slug);
    const strict = topic.strict ? loadStrict(topic.slug) : null;
    const state: TopicState = {
      topic,
      kept: [],
      waiting: [],
      unread: [],
      unleveled: [],
      drops: new Map(),
      factsDropped: 0,
      moved: new Map(),
      let: new Map(),
    };
    out.set(topic.slug, state);
    if (topic.retired) continue;
    const drop = (why: string) =>
      state.drops.set(why, (state.drops.get(why) ?? 0) + 1);
    const sound: Question[] = [];
    for (const written of bySlug.get(topic.slug) ?? []) {
      let question = written;
      const verdict = question.picture
        ? imageChecks.verdicts.get(question.id)
        : checks.verdicts.get(question.id);
      if (question.picture && candidates[question.id]?.length === 0) {
        drop('no free picture found');
        continue;
      }
      if (!verdict) {
        state.waiting.push(question);
        continue;
      }
      if (!passed(verdict)) {
        drop(dropReason(verdict));
        continue;
      }
      if (question.picture) {
        const media = candidates[question.id]?.[verdict.candidate! - 1];
        if (!media) {
          drop('chose a picture that is not a candidate');
          continue;
        }
        const owner = fileUsed.get(media.title);
        if (owner && owner !== question.id) {
          drop('shows a picture another question shows');
          continue;
        }
        fileUsed.set(media.title, question.id);
        question = { ...question, media };
      }
      let factOk = verdict.factOk;
      if (strict) {
        const second = strict.verdicts.get(question.id);
        if (!second) {
          state.waiting.push(question);
          continue;
        }
        if (!second.ok) {
          drop('second reviewer said no');
          continue;
        }
        factOk = factOk && second.factOk;
      }
      if (question.fact && !factOk) state.factsDropped += 1;
      const knows = levels.verdicts.get(question.id) ?? verdict.knows;
      if (!knows && !levels.pending.has(question.id))
        state.unleveled.push(question);
      const level = calibrated(question.level, knows);
      if (level !== question.level) {
        const move = `${question.level}→${level}`;
        state.moved.set(move, (state.moved.get(move) ?? 0) + 1);
      }
      sound.push({
        ...question,
        level,
        ...(knows && { knows }),
        ...(!factOk && { fact: '' }),
      });
    }

    const signs = signsOf(topic, sound);
    const readings = loadPolicy(topic.slug);
    for (const passedChecks of sound) {
      let question = passedChecks;
      const found = signs.get(question.id)!;
      if (found.certain.length) {
        drop(`content rule: ${found.certain[0].code}`);
        continue;
      }
      if (question.fact && found.factCertain.length) {
        question = { ...question, fact: '' };
        state.factsDropped += 1;
      }
      let doubt = question.fact
        ? [...found.doubt, ...found.factDoubt]
        : found.doubt;
      if (topic.policy || doubt.length) {
        const reading = readings.verdicts.get(question.id);
        if (!reading) {
          state.unread.push({ question, signs: doubt });
          continue;
        }
        if (!reading.ok) {
          drop(
            `content rule: reader said no (${reading.rule || 'no rule given'})`,
          );
          continue;
        }
        if (question.fact && !reading.factOk) {
          question = { ...question, fact: '' };
          state.factsDropped += 1;
          doubt = found.doubt;
        }
        if (doubt.length)
          state.let.set(question.id, {
            hits: doubt.map(policyKey).sort(),
            why: reading.why,
          });
      }
      state.kept.push(question);
    }
  }
  return out;
}

function numberOptions(args: Args, keys: string[]): void {
  for (const key of keys)
    if (args.options[key] && !/^\d+$/.test(args.options[key]))
      throw new Error(`--${key} takes a number, not «${args.options[key]}»`);
}

/** The next free round number among files named `<letter><round>-…` in these folders. */
function nextRound(letter: string, dirs: string[]): number {
  const pattern = new RegExp(`^${letter}(\\d+)-`);
  let last = 0;
  for (const dir of dirs)
    for (const f of filesOf(dir, pattern))
      last = Math.max(last, Number(pattern.exec(f)![1]));
  return last + 1;
}

/** `count` split into `parts` near-equal shares, the larger first. */
const shares = (count: number, parts: number) =>
  Array.from(
    { length: parts },
    (_, i) => Math.floor(count / parts) + (i < count % parts ? 1 : 0),
  );

/** Three kept questions a reader judged of this level, the same ones on every run. */
function examplesOf(kept: Question[], level: Level): Question[] {
  return kept
    .filter((k) => k.level === level && k.knows === level && !k.picture)
    .sort((a, b) => sha(`example:${a.id}`).compare(sha(`example:${b.id}`)))
    .slice(0, 3);
}

/**
 * Briefs that bring each level of a topic to `perLevel` kept questions: each
 * brief asks one subtopic for one level, the topics folded into it included,
 * with room for what the checks drop. A gap larger than a round of briefs
 * holds is filled by running `topup` again once that round is checked.
 */
function topupLevels(
  manifest: Manifest,
  args: Args,
  states: Map<string, TopicState>,
): void {
  const perLevel = Number(args.options['per-level']);
  const headroom = Number(args.options.headroom ?? HEADROOM);
  if (!(headroom >= 1))
    throw new Error(
      `--headroom takes a number of 1 or more, not «${args.options.headroom}»`,
    );
  const jobs: Record<string, string[]> = {};
  const short: string[] = [];
  for (const topic of chosen(manifest, args.slugs)) {
    if (topic.into) continue;
    const whole = shipping(manifest, states, topic);
    if (whole.waiting)
      throw new Error(`${topic.slug}: check what is written first`);
    const parts = [
      topic,
      ...manifest.topics.filter((t) => t.into === topic.slug && !t.retired),
    ].flatMap((t) =>
      Object.keys(t.subtopics).map((_, i) => ({ topic: t, sub: i + 1 })),
    );
    const rounds = new Map(
      parts.map((p) => [
        p.topic.slug,
        nextRound('t', [
          resolve(WORK, 'raw', p.topic.slug),
          resolve(WORK, 'jobs/w', p.topic.slug),
        ]),
      ]),
    );
    const pictureShare = topic.pictures
      ? (topic.pictures.share ?? PICTURE_SHARE)
      : 0;
    for (const level of LEVELS) {
      if (topic.full?.includes(level)) continue;
      const have = whole.kept.filter(
        (k) => k.level === level && !k.picture,
      ).length;
      const textTarget = Math.round(perLevel * (1 - pictureShare));
      const missing = textTarget - have;
      if (missing <= 0) continue;
      const want = Math.ceil(missing * headroom);
      const used = Math.min(
        parts.length,
        Math.max(1, Math.ceil(want / MIN_BRIEF)),
      );
      const haveIn = (p: (typeof parts)[number]) =>
        whole.kept.filter(
          (k) =>
            k.level === level && k.slug === p.topic.slug && k.sub === p.sub,
        ).length;
      const rank = parts
        .map((p, i) => ({ i, have: haveIn(p) }))
        .sort((a, b) => a.have - b.have || a.i - b.i)
        .map((r) => r.i);
      const spread = shares(want, used);
      const each = parts.map((_, i) => {
        const at = rank.indexOf(i);
        return at < used ? Math.min(spread[at], MAX_BRIEF) : 0;
      });
      if (each.reduce((a, b) => a + b, 0) < want)
        short.push(`${topic.slug} ${level}`);
      const examples = examplesOf(whole.kept, level);
      parts.forEach((part, i) => {
        if (each[i] <= 0) return;
        const dir = resolve(WORK, 'raw', part.topic.slug);
        const name = `t${rounds.get(part.topic.slug)}-${part.sub}-${LEVEL_LETTER[level]}`;
        const written = loadRaw(part.topic.slug).questions.filter(
          (w) => w.sub === part.sub,
        );
        const avoid = [
          ...written.filter((w) => w.level === level),
          ...written.filter((w) => w.level !== level),
        ]
          .slice(0, MAX_AVOID)
          .map((w) => `${w.q} → ${w.right}`);
        write(
          resolve(WORK, 'jobs/w', part.topic.slug, `${name}.md`),
          writerBrief(
            part.topic,
            part.sub,
            each[i],
            resolve(dir, `${name}.json`),
            {
              avoid,
              only: level,
              examples,
            },
          ),
        );
        (jobs[part.topic.slug] ??= []).push(name);
      });
    }
  }
  if (short.length)
    console.error(
      `More than one round is needed for: ${short.join(', ')}. Run topup again once this round is checked.`,
    );
  console.log(JSON.stringify({ root: WORK, jobs }));
}

function topup(manifest: Manifest, args: Args): void {
  const target = Number(args.options.target ?? 340);
  numberOptions(args, ['target', 'sub', 'per', 'per-level']);
  const states = stateOf(manifest);
  if (args.options['per-level']) return topupLevels(manifest, args, states);
  const jobs: Record<string, string[]> = {};
  for (const topic of chosen(manifest, args.slugs)) {
    const state = states.get(topic.slug)!;
    if (state.waiting.length)
      throw new Error(`${topic.slug}: check what is written first`);
    const missing = target - state.kept.length;
    if (missing <= 0 && !args.options.per) continue;
    const subs = Object.keys(topic.subtopics);
    const only = args.options.sub ? Number(args.options.sub) : 0;
    if (only && !(only >= 1 && only <= subs.length))
      throw new Error(`${topic.slug}: no subtopic ${args.options.sub}`);
    const dir = resolve(WORK, 'raw', topic.slug);
    const round = nextRound('t', [dir, resolve(WORK, 'jobs/w', topic.slug)]);
    const per = args.options.per
      ? Number(args.options.per)
      : Math.max(15, Math.ceil((missing * 1.7) / (only ? 1 : subs.length)));
    const counts = LEVELS.map(
      (level) => state.kept.filter((k) => k.level === level).length,
    );
    const short = counts.some((c) => c < state.kept.length * 0.24)
      ? LEVELS[counts.indexOf(Math.min(...counts))]
      : undefined;
    const written = loadRaw(topic.slug).questions;
    jobs[topic.slug] = [];
    subs.forEach((_, i) => {
      if (only && only !== i + 1) return;
      const name = `t${round}-${i + 1}`;
      write(
        resolve(WORK, 'jobs/w', topic.slug, `${name}.md`),
        writerBrief(topic, i + 1, per, resolve(dir, `${name}.json`), {
          avoid: written.filter((w) => w.sub === i + 1).map((w) => w.q),
          wanted: short,
        }),
      );
      jobs[topic.slug].push(name);
    });
  }
  console.log(JSON.stringify({ root: WORK, jobs }));
}

function prepareCheck(manifest: Manifest, args: Args): void {
  const max = Number(args.options.chunk ?? 100);
  const { bySlug, loaded } = loadAll(manifest);
  const jobs: Record<string, number[]> = {};
  for (const topic of chosen(manifest, args.slugs)) {
    const bad = loaded.get(topic.slug)!.badFiles;
    if (bad.length) console.error(`Unreadable batches: ${bad.join(', ')}`);
    const checks = loadChecks(topic.slug);
    const fresh = (bySlug.get(topic.slug) ?? []).filter(
      (q) =>
        !q.picture && !checks.verdicts.has(q.id) && !checks.pending.has(q.id),
    );
    const dir = resolve(WORK, 'check', topic.slug);
    const pending = [...checks.pendingChunks];
    chunksOf(fresh, max).forEach((chunk, i) => {
      const j = checks.nextChunk + i;
      const map: MapRow[] = [];
      const blind: unknown[] = [];
      const review: unknown[] = [];
      chunk.forEach((question, index) => {
        const n = index + 1;
        const { perm, options, keyLetter } = shownOptions(question);
        map.push({ n, id: question.id, perm });
        blind.push({ n, q: question.q, options });
        review.push({
          n,
          q: question.q,
          options,
          key: `${keyLetter}: ${question.right}`,
          fact: question.fact,
        });
      });
      const at = (suffix: string) => resolve(dir, `${j}.${suffix}.json`);
      writeJson(at('map'), map);
      writeJson(at('a'), blind);
      writeJson(at('b'), review);
      write(
        resolve(WORK, 'jobs/c', topic.slug, `${j}.md`),
        checkerBrief(topic, at('a'), at('b'), at('x'), at('y')),
      );
      pending.push(j);
    });
    if (pending.length) jobs[topic.slug] = pending;
  }
  console.log(JSON.stringify({ root: WORK, jobs }));
}

function prepareStrict(manifest: Manifest, args: Args): void {
  const max = Number(args.options.chunk ?? 60);
  const { bySlug } = loadAll(manifest);
  const jobs: Record<string, number[]> = {};
  for (const topic of chosen(manifest, args.slugs)) {
    if (!topic.strict && args.options.force !== 'true') continue;
    const checks = loadChecks(topic.slug);
    const strict = loadStrict(topic.slug);
    const fresh = (bySlug.get(topic.slug) ?? []).filter(
      (q) =>
        passed(checks.verdicts.get(q.id)) &&
        !strict.verdicts.has(q.id) &&
        !strict.pending.has(q.id),
    );
    const dir = resolve(WORK, 'strict', topic.slug);
    const pending = [...strict.pendingChunks];
    chunksOf(fresh, max).forEach((chunk, i) => {
      const j = strict.nextChunk + i;
      const map: MapRow[] = [];
      const rows: unknown[] = [];
      chunk.forEach((question, index) => {
        const n = index + 1;
        const { perm, options, keyLetter } = shownOptions(question);
        map.push({ n, id: question.id, perm });
        rows.push({
          n,
          q: question.q,
          options,
          key: `${keyLetter}: ${question.right}`,
          fact: question.fact,
        });
      });
      writeJson(resolve(dir, `${j}.map.json`), map);
      writeJson(resolve(dir, `${j}.in.json`), rows);
      write(
        resolve(WORK, 'jobs/s', topic.slug, `${j}.md`),
        strictBrief(
          topic,
          resolve(dir, `${j}.in.json`),
          resolve(dir, `${j}.out.json`),
        ),
      );
      pending.push(j);
    });
    if (pending.length) jobs[topic.slug] = pending;
  }
  console.log(JSON.stringify({ root: WORK, jobs }));
}

function preparePolicy(manifest: Manifest, args: Args): void {
  const max = Number(args.options.chunk ?? 80);
  const states = stateOf(manifest);
  const jobs: Record<string, number[]> = {};
  const where = (hit: PolicyHit) =>
    hit.path.includes('.prompt')
      ? 'question'
      : hit.path.includes('.options')
        ? 'options'
        : 'fact';
  for (const topic of chosen(manifest, args.slugs)) {
    const readings = loadPolicy(topic.slug);
    const fresh = states
      .get(topic.slug)!
      .unread.filter((u) => !readings.pending.has(u.question.id));
    const dir = resolve(WORK, 'policy', topic.slug);
    const pending = [...readings.pendingChunks];
    chunksOf(fresh, max).forEach((chunk, i) => {
      const j = readings.nextChunk + i;
      const map: MapRow[] = [];
      const rows: unknown[] = [];
      chunk.forEach(({ question, signs }, index) => {
        const n = index + 1;
        const { perm, options, keyLetter } = shownOptions(question);
        map.push({ n, id: question.id, perm });
        rows.push({
          n,
          q: question.q,
          options,
          key: `${keyLetter}: ${question.right}`,
          fact: question.fact,
          signs: signs.map(
            (hit) =>
              `${hit.code}${hit.term ? ` «${hit.term}»` : ''} (${where(hit)})`,
          ),
        });
      });
      writeJson(resolve(dir, `${j}.map.json`), map);
      writeJson(resolve(dir, `${j}.in.json`), rows);
      write(
        resolve(WORK, 'jobs/p', topic.slug, `${j}.md`),
        policyBrief(
          topic,
          resolve(dir, `${j}.in.json`),
          resolve(dir, `${j}.out.json`),
        ),
      );
      pending.push(j);
    });
    if (pending.length) jobs[topic.slug] = pending;
  }
  console.log(JSON.stringify({ root: WORK, jobs }));
}

/** A row for a reader who sees the key, its options in the order the checkers saw them. */
function keyedRow(question: Question, n: number) {
  const { perm, options, keyLetter } = shownOptions(question);
  return {
    map: { n, id: question.id, perm },
    row: { n, q: question.q, options, key: `${keyLetter}: ${question.right}` },
  };
}

function prepareLevel(manifest: Manifest, args: Args): void {
  const max = Number(args.options.chunk ?? 150);
  const states = stateOf(manifest);
  const jobs: Record<string, number[]> = {};
  for (const topic of chosen(manifest, args.slugs)) {
    const levels = loadLevels(topic.slug);
    const fresh = states.get(topic.slug)!.unleveled.filter((q) => !q.picture);
    const dir = resolve(WORK, 'level', topic.slug);
    const pending = [...levels.pendingChunks];
    chunksOf(fresh, max).forEach((chunk, i) => {
      const j = levels.nextChunk + i;
      const rows = chunk.map((question, index) =>
        keyedRow(question, index + 1),
      );
      writeJson(
        resolve(dir, `${j}.map.json`),
        rows.map((r) => r.map),
      );
      writeJson(
        resolve(dir, `${j}.in.json`),
        rows.map((r) => r.row),
      );
      write(
        resolve(WORK, 'jobs/l', topic.slug, `${j}.md`),
        levelBrief(
          topic,
          resolve(dir, `${j}.in.json`),
          resolve(dir, `${j}.out.json`),
        ),
      );
      pending.push(j);
    });
    if (pending.length) jobs[topic.slug] = pending;
  }
  console.log(JSON.stringify({ root: WORK, jobs }));
}

/**
 * Readers who look for one fact asked twice, across every topic: the
 * questions that passed the checks, grouped by their answer. A group is read
 * again, whole, when a question joins it.
 */
function prepareRepeats(manifest: Manifest, args: Args): void {
  const max = Number(args.options.chunk ?? 150);
  const states = stateOf(manifest);
  const dir = resolve(WORK, 'repeats');
  const read = new Set<string>();
  const pending: number[] = [];
  let next = 1;
  for (const file of filesOf(dir, /^\d+\.map\.json$/)) {
    const j = Number(file.split('.')[0]);
    next = Math.max(next, j + 1);
    for (const row of readJson<{ id: string }[]>(resolve(dir, file)) ?? [])
      read.add(row.id);
    if (!Array.isArray(readJson(resolve(dir, `${j}.out.json`))))
      pending.push(j);
  }
  const wanted = new Set(chosen(manifest, args.slugs).map((t) => t.slug));
  const titles = new Map(manifest.topics.map((t) => [t.slug, t.title]));
  const groups = new Map<string, Question[]>();
  for (const state of states.values())
    for (const q of [...state.kept, ...state.unread.map((u) => u.question)])
      if (!q.picture) indexed(groups, bare(q.right), q);
  const due = [...groups.entries()]
    .filter(
      ([, g]) =>
        g.length > 1 &&
        g.some((q) => !read.has(q.id)) &&
        g.some((q) => wanted.has(q.slug)),
    )
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([, g]) => chunksOf(g, max).filter((slice) => slice.length > 1));
  const chunks: Question[][][] = [];
  let size = max;
  for (const group of due) {
    if (size + group.length > max) {
      chunks.push([]);
      size = 0;
    }
    chunks[chunks.length - 1].push(group);
    size += group.length;
  }
  chunks.forEach((chunk, i) => {
    const j = next + i;
    const map: { n: number; id: string }[] = [];
    const rows: unknown[] = [];
    chunk.forEach((group, g) =>
      group.forEach((q) => {
        const n = map.length + 1;
        map.push({ n, id: q.id });
        rows.push({
          group: g + 1,
          n,
          q: q.q,
          right: q.right,
          topic: titles.get(q.slug),
        });
      }),
    );
    writeJson(resolve(dir, `${j}.map.json`), map);
    writeJson(resolve(dir, `${j}.in.json`), rows);
    write(
      resolve(WORK, 'jobs/r', `${j}.md`),
      repeatsBrief(resolve(dir, `${j}.in.json`), resolve(dir, `${j}.out.json`)),
    );
    pending.push(j);
  });
  console.log(JSON.stringify({ root: WORK, jobs: { repeats: pending } }));
}

/**
 * Briefs for picture questions, for topics with `pictures`: each level up to
 * its share of `--per-level`, one brief per group of picture kinds so that
 * two writers do not pick the same subjects.
 */
function imageBriefs(manifest: Manifest, args: Args): void {
  numberOptions(args, ['per-level']);
  const perLevel = Number(args.options['per-level'] ?? 0);
  if (!perLevel) throw new Error('image-briefs needs --per-level N');
  const states = stateOf(manifest);
  const jobs: Record<string, string[]> = {};
  for (const topic of chosen(manifest, args.slugs)) {
    if (!topic.pictures || topic.into) continue;
    const whole = shipping(manifest, states, topic);
    if (whole.waiting)
      throw new Error(`${topic.slug}: check what is written first`);
    const share = topic.pictures.share ?? PICTURE_SHARE;
    const kinds = topic.pictures.kinds;
    const dir = resolve(WORK, 'raw', topic.slug);
    const round = nextRound('p', [dir, resolve(WORK, 'jobs/i', topic.slug)]);
    const avoid = loadRaw(topic.slug)
      .questions.filter((q) => q.picture)
      .slice(-MAX_AVOID)
      .map((q) => `${q.picture!.subject} → ${q.right}`);
    for (const level of LEVELS) {
      if (topic.full?.includes(level)) continue;
      const have = whole.kept.filter(
        (k) => k.picture && k.level === level,
      ).length;
      const missing = Math.round(perLevel * share) - have;
      if (missing <= 0) continue;
      const want = Math.ceil(missing * PICTURE_HEADROOM);
      const count = Math.min(kinds.length, Math.ceil(want / 30));
      shares(want, count).forEach((n, k) => {
        const name = `p${round}-${LEVEL_LETTER[level]}-${k + 1}`;
        write(
          resolve(WORK, 'jobs/i', topic.slug, `${name}.md`),
          pictureBrief(
            topic,
            level,
            Math.min(n, MAX_BRIEF),
            kinds.filter((_, i) => i % count === k),
            resolve(dir, `${name}.json`),
            avoid,
          ),
        );
        (jobs[topic.slug] ??= []).push(name);
      });
    }
  }
  console.log(JSON.stringify({ root: WORK, jobs }));
}

const usableFile = (f: CommonsFile, minWidth: number) =>
  isFreeLicense(f.license) &&
  /^image\/(jpeg|png|webp|svg\+xml|gif)$/.test(f.mime) &&
  (f.mime === 'image/svg+xml' || f.width >= minWidth);

/** The writer's own file first when it is free, then what a search finds. */
async function candidatesFor(
  spec: PictureSpec,
  limit: number,
): Promise<CommonsFile[]> {
  const out: CommonsFile[] = [];
  if (spec.file)
    try {
      const f = await commonsFile(spec.file, 800);
      if (usableFile(f, 800)) out.push(f);
    } catch {
      // A file the writer misremembered: the search still runs.
    }
  for (const f of await searchPictures(spec.search, {
    limit,
    minWidth: 800,
    width: 800,
  }))
    if (out.length < limit && !out.some((o) => o.title === f.title))
      out.push(f);
  return out;
}

const SHEET_CELL = 600;
const SHEET_LABEL = 56;

/**
 * The candidates side by side, numbered under each, for a checker to look
 * at in one read. Returns the candidates it could draw, in sheet order.
 */
async function writeSheet(
  list: CommonsFile[],
  path: string,
): Promise<CommonsFile[]> {
  const cells: Buffer[] = [];
  const drawn: CommonsFile[] = [];
  for (const f of list)
    try {
      cells.push(
        await sharp(await download(f.url), { failOn: 'none', density: 150 })
          .rotate()
          .resize({
            width: SHEET_CELL,
            height: SHEET_CELL,
            fit: 'contain',
            background: '#ffffff',
          })
          .flatten({ background: '#ffffff' })
          .png()
          .toBuffer(),
      );
      drawn.push(f);
    } catch (err) {
      console.error(`  ${f.title}: ${(err as Error).message}`);
    }
  if (!cells.length) return [];
  const gap = 16;
  const label = (k: number) =>
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${SHEET_CELL}" height="${SHEET_LABEL}"><text x="${SHEET_CELL / 2}" y="42" font-size="40" font-family="sans-serif" font-weight="bold" fill="#ffffff" text-anchor="middle">${k}</text></svg>`,
    );
  mkdirSync(dirname(path), { recursive: true });
  await sharp({
    create: {
      width: cells.length * SHEET_CELL + (cells.length - 1) * gap,
      height: SHEET_CELL + SHEET_LABEL,
      channels: 3,
      background: '#444444',
    },
  })
    .composite(
      cells.flatMap((input, i) => [
        { input, left: i * (SHEET_CELL + gap), top: 0 },
        { input: label(i + 1), left: i * (SHEET_CELL + gap), top: SHEET_CELL },
      ]),
    )
    .jpeg({ quality: 80 })
    .toFile(path);
  return drawn;
}

/**
 * Up to `--limit` freely licensed Commons pictures for every picture question
 * that has none yet, and the sheet a checker looks at. A question with no
 * candidate is kept as such (it is dropped); one whose search failed is
 * tried again on the next run.
 */
async function fetchCandidates(manifest: Manifest, args: Args): Promise<void> {
  numberOptions(args, ['limit']);
  const limit = Math.min(3, Number(args.options.limit ?? 3));
  const { bySlug } = loadAll(manifest);
  let found = 0;
  let none = 0;
  let failed = 0;
  for (const topic of chosen(manifest, args.slugs)) {
    const questions = (bySlug.get(topic.slug) ?? []).filter((q) => q.picture);
    if (!questions.length) continue;
    const candidates = loadCandidates(topic.slug);
    const todo = questions.filter((q) => !candidates[q.id]);
    console.error(`${topic.slug}: ${todo.length} to fetch`);
    for (const [i, question] of todo.entries()) {
      try {
        const list = await writeSheet(
          await candidatesFor(question.picture!, limit),
          sheetPath(topic.slug, question.id),
        );
        candidates[question.id] = list;
        if (list.length) found += 1;
        else none += 1;
      } catch (err) {
        failed += 1;
        console.error(`  ${question.id}: ${(err as Error).message}`);
      }
      if (i % 10 === 9) writeJson(candidatesPath(topic.slug), candidates);
    }
    writeJson(candidatesPath(topic.slug), candidates);
  }
  console.log(
    `${found} questions with candidates, ${none} with none, ${failed} failed (run again for those)`,
  );
}

function prepareImageCheck(manifest: Manifest, args: Args): void {
  const max = Number(args.options.chunk ?? 15);
  const { bySlug } = loadAll(manifest);
  const jobs: Record<string, number[]> = {};
  for (const topic of chosen(manifest, args.slugs)) {
    const candidates = loadCandidates(topic.slug);
    const checks = loadChecks(topic.slug, 'img-check');
    const fresh = (bySlug.get(topic.slug) ?? []).filter(
      (q) =>
        q.picture &&
        candidates[q.id]?.length &&
        !checks.verdicts.has(q.id) &&
        !checks.pending.has(q.id),
    );
    const dir = resolve(WORK, 'img-check', topic.slug);
    const pending = [...checks.pendingChunks];
    chunksOf(fresh, max).forEach((chunk, i) => {
      const j = checks.nextChunk + i;
      const map: MapRow[] = [];
      const blind: unknown[] = [];
      const review: unknown[] = [];
      chunk.forEach((question, index) => {
        const n = index + 1;
        const { perm, options, keyLetter } = shownOptions(question);
        const picture = sheetPath(topic.slug, question.id);
        map.push({ n, id: question.id, perm });
        blind.push({
          n,
          picture,
          candidates: candidates[question.id].length,
          q: question.q,
          options,
        });
        review.push({
          n,
          picture,
          q: question.q,
          options,
          key: `${keyLetter}: ${question.right}`,
          subject: question.picture!.subject,
          fact: question.fact,
        });
      });
      const at = (suffix: string) => resolve(dir, `${j}.${suffix}.json`);
      writeJson(at('map'), map);
      writeJson(at('a'), blind);
      writeJson(at('b'), review);
      write(
        resolve(WORK, 'jobs/ic', topic.slug, `${j}.md`),
        imageCheckerBrief(topic, at('a'), at('b'), at('x'), at('y')),
      );
      pending.push(j);
    });
    if (pending.length) jobs[topic.slug] = pending;
  }
  console.log(JSON.stringify({ root: WORK, jobs }));
}

function itemOf(question: Question) {
  const all = [question.right, ...question.wrong];
  const order = shuffled(4, `item:${question.id}`);
  const options = order.map((from, shown) => ({
    id: `${question.id}${'abcd'[shown]}`,
    text: all[from],
  }));
  return {
    id: question.id,
    prompt: question.picture
      ? { kind: 'image', mediaId: question.id, text: question.q }
      : { kind: 'text', text: question.q },
    input: {
      kind: 'mcq',
      options,
      correctOptionId: options[order.indexOf(0)].id,
    },
    difficulty: question.level,
    ...(question.fact && { explanation: question.fact }),
  };
}

const byId = (a: Question, b: Question) => a.id.localeCompare(b.id);

const overPictured = (list: Question[]) =>
  list.filter((q) => q.picture).length > list.length * BANK_MAX_PICTURE_SHARE;

/**
 * The questions a topic ships, in id order. Every kept question that ships
 * now stays; new ones fill each level up to `perLevel` (all of them without
 * it), and new pictures stop at their share of the level.
 */
function shipList(
  slug: string,
  kept: Question[],
  ships: BankOwners,
  perLevel?: number,
  noNewPictures = false,
): Question[] {
  const out: Question[] = [];
  for (const level of LEVELS) {
    const all = kept.filter((k) => k.level === level).sort(byId);
    const taken = all.filter((k) => ownsBankItem(ships, slug, k.id));
    const fresh = all.filter(
      (k) => !ownsBankItem(ships, slug, k.id) && !(noNewPictures && k.picture),
    );
    const size = perLevel
      ? Math.max(taken.length, Math.min(perLevel, taken.length + fresh.length))
      : taken.length + fresh.length;
    let pictures = taken.filter((q) => q.picture).length;
    for (const q of fresh) {
      if (taken.length >= size) break;
      if (q.picture && pictures + 1 > size * BANK_MAX_PICTURE_SHARE) continue;
      if (q.picture) pictures += 1;
      taken.push(q);
    }
    while (overPictured(taken)) {
      let last = taken.length - 1;
      while (
        last >= 0 &&
        !(taken[last].picture && !ownsBankItem(ships, slug, taken[last].id))
      )
        last -= 1;
      if (last < 0)
        throw new Error(
          `${slug}: its shipped ${level} questions are more than ${BANK_MAX_PICTURE_SHARE * 100}% pictures`,
        );
      taken.splice(last, 1);
    }
    out.push(...taken);
  }
  return out.sort(byId);
}

/** media.json of a topic: one record per picture question, its rendition sizes kept while the upload is the same. */
function mediaFile(
  list: Question[],
  before: Map<string, CatalogMedia>,
): CatalogMedia[] {
  return list.flatMap((q) => {
    if (!q.picture || !q.media) return [];
    const m = q.media;
    const old = before.get(q.id);
    const same = old?.commons === m.title && old.sha1 === m.sha1;
    return [
      {
        id: q.id,
        commons: m.title,
        source: m.page,
        page: m.page,
        license: m.license,
        ...(m.author && { author: m.author }),
        ...(creditRequired(m.license) && {
          credit: commonsCredit(m.author, m.license),
        }),
        alt: q.picture.subject,
        version: m.version,
        sha1: m.sha1,
        ...(same &&
          old.width && {
            width: old.width,
            height: old.height,
            bytes: old.bytes,
          }),
      },
    ];
  });
}

function quizFile(manifest: Manifest, topic: Topic, list: Question[]): string {
  // Every ayah as the mushaf writes it.
  const items = checkContent(
    { doc: docOf(list), quranic: quranic(topic) },
    quranIndex(),
  ).doc!.items;
  const head = {
    title: topic.title,
    description: topic.description,
    lang: manifest.lang,
    format: 'MULTIPLE_CHOICE',
    category: topic.category,
    subcategory: topic.subcategory,
    tags: topic.tags,
    difficulty: 'MEDIUM',
    status: topic.status,
    drawCount: manifest.drawCount,
    doc: {
      version: 1,
      format: 'MULTIPLE_CHOICE',
      settings: {
        defaultInput: 'mcq',
        allowedInputs: ['mcq'],
        shuffleOptions: true,
      },
      items: '@items@',
    },
  };
  // One question per line: a diff of a topic shows the questions that changed.
  const lines = items.map((i) => `      ${JSON.stringify(i)}`).join(',\n');
  return `${JSON.stringify(head, null, 2).replace('"@items@"', `[\n${lines}\n    ]`)}\n`;
}

/**
 * What a topic ships with: its own kept questions and those of every topic
 * folded into it (`into`). A folded topic ships nothing itself.
 */
function shipping(
  manifest: Manifest,
  states: Map<string, TopicState>,
  topic: Topic,
): { kept: Question[]; waiting: number; let: Map<string, Let> } {
  const parts = [
    topic,
    ...manifest.topics.filter((t) => t.into === topic.slug && !t.retired),
  ].map((t) => states.get(t.slug)!);
  return {
    kept: parts.flatMap((p) => p.kept),
    waiting: parts.reduce(
      (sum, p) => sum + p.waiting.length + p.unread.length,
      0,
    ),
    let: new Map(parts.flatMap((p) => [...p.let])),
  };
}

type KeptList = Record<string, Record<string, Let>>;

/**
 * The kept list: for each quiz of the catalogue, the questions that carry a
 * sign a reader judged and let stand. The catalogue check fails on a sign
 * that is not in it. Topics written here replace their own part; the parts of
 * hand-made quizzes are kept as they are.
 */
function writeKept(path: string, shipped: KeptList, manifest: Manifest): void {
  const before = readJson<KeptList>(KEPT) ?? {};
  const banks = new Set(manifest.topics.map((t) => t.slug));
  const all: KeptList = {};
  for (const [slug, part] of Object.entries(before))
    if (!banks.has(slug) || !(slug in shipped)) all[slug] = part;
  for (const topic of manifest.topics)
    if (topic.retired) delete all[topic.slug];
  Object.assign(all, shipped);
  const slugs = Object.keys(all)
    .filter((slug) => Object.keys(all[slug]).length)
    .sort();
  const body = slugs
    .map((slug) => {
      const lines = Object.keys(all[slug])
        .sort()
        .map(
          (id) => `    ${JSON.stringify(id)}: ${JSON.stringify(all[slug][id])}`,
        );
      return `  ${JSON.stringify(slug)}: {\n${lines.join(',\n')}\n  }`;
    })
    .join(',\n');
  write(path, `{\n${body}\n}\n`);
}

function assemble(manifest: Manifest, args: Args): void {
  numberOptions(args, ['min', 'per-level']);
  const min = Number(args.options.min ?? 300);
  const perLevel = args.options['per-level']
    ? Number(args.options['per-level'])
    : undefined;
  const outDir = resolve(ROOT, args.options.out ?? 'content/catalog');
  const all = loadAll(manifest);
  const { loaded, repeats } = all;
  const states = stateOf(manifest, all);
  const ships = shipped(manifest);
  const report: Record<string, unknown>[] = [];
  const keptList: KeptList = {};
  let topics = 0;
  let total = 0;
  for (const topic of chosen(manifest, args.slugs)) {
    const state = states.get(topic.slug)!;
    // A topic folded into another ships under that one's name, not its own.
    const named = checkContent(
      topic.into
        ? {}
        : {
            title: topic.title,
            description: topic.description,
            tags: topic.tags,
          },
      quranIndex(),
    );
    const namedFaults = [
      ...named.blocked,
      ...named.review.filter((h) => AYAH_FAULTS.includes(h.code)),
    ];
    if (namedFaults.length)
      throw new Error(
        `${topic.slug}: ${namedFaults.map(describeHit).join('; ')}`,
      );
    const namedSigns = named.review.filter(
      (h) => !AYAH_FAULTS.includes(h.code),
    );
    if (namedSigns.length && !topic.kept?.trim())
      throw new Error(
        `${topic.slug}: ${namedSigns.map(describeHit).join('; ')}. Reword it, or say why it stands in the topic's "kept"`,
      );
    const raw = loaded.get(topic.slug)!;
    const rejected = [...raw.rejected.values()].reduce((a, b) => a + b, 0);
    const whole = shipping(manifest, states, topic);
    const ok = !topic.into && !whole.waiting && whole.kept.length >= min;
    const list = ok
      ? shipList(
          topic.slug,
          whole.kept,
          ships.ids,
          perLevel,
          args.options['no-new-pictures'] === 'true',
        )
      : whole.kept;
    if (ok && list.length < min)
      throw new Error(
        `${topic.slug}: only ${list.length} questions can ship; minimum is ${min}`,
      );
    const count = (pick: (q: Question) => boolean) =>
      LEVELS.map(
        (level) => list.filter((q) => q.level === level && pick(q)).length,
      ).join('/');
    const listed = new Set(list.map((q) => q.id));
    const left = [...ships.ids]
      .filter(
        ([id, owners]) =>
          owners.has(topic.slug) &&
          !listed.has(id) &&
          !bankExclusion(manifest, topic.slug, id),
      )
      .map(([id]) => id);
    if (ok) {
      assertBankIdsPreserved(manifest, ships.ids, topic.slug, listed);
      write(
        resolve(outDir, topic.slug, 'quiz.json'),
        quizFile(manifest, topic, list),
      );
      const media = mediaFile(list, ships.media.get(topic.slug) ?? new Map());
      const mediaPath = resolve(outDir, topic.slug, 'media.json');
      if (media.length) write(mediaPath, `${JSON.stringify(media, null, 2)}\n`);
      else if (existsSync(mediaPath)) rmSync(mediaPath);
      topics += 1;
      total += list.length;
      keptList[topic.slug] = {};
      if (namedSigns.length)
        keptList[topic.slug][POLICY_KEPT_QUIZ] = {
          hits: namedSigns.map(policyKey),
          why: topic.kept!.trim(),
        };
      for (const question of list) {
        const entry = whole.let.get(question.id);
        if (!entry) continue;
        if (!entry.why.trim())
          throw new Error(
            `${topic.slug}: ${question.id} («${question.q}») was let stand with no reason: add "why" to its verdict in ${resolve(WORK, 'policy', topic.slug)}`,
          );
        keptList[topic.slug][question.id] = entry;
      }
    }
    report.push({
      slug: topic.slug,
      ...(topic.into && { into: topic.into }),
      written: raw.questions.length + rejected,
      unusable: rejected,
      repeats: repeats.get(topic.slug) ?? 0,
      waiting: whole.waiting,
      unread: state.unread.length,
      dropped: Object.fromEntries(state.drops),
      kept: state.kept.length,
      ships: topic.into ? 0 : list.length,
      levels: count(() => true),
      pictures: count((q) => !!q.picture),
      ...(state.moved.size && { moved: Object.fromEntries(state.moved) }),
      ...(state.unleveled.length && { unleveled: state.unleveled.length }),
      ...(left.length && { left }),
      factsDropped: state.factsDropped,
      ok,
      ...(raw.badFiles.length && { badFiles: raw.badFiles }),
    });
  }
  writeJson(resolve(WORK, 'report.json'), report);
  writeKept(
    args.options.out ? `${outDir}.policy-kept.json` : KEPT,
    keptList,
    manifest,
  );
  for (const r of report) {
    const into = typeof r.into === 'string' ? r.into : '';
    const mark = into ? 'part ' : r.ok ? 'ok   ' : 'SHORT';
    const where = into
      ? `→ ${into}`
      : `(${String(r.levels)}; pictures ${String(r.pictures)})`;
    const left = Array.isArray(r.left)
      ? `  SHIPPED BUT LEFT OUT ${r.left.length}`
      : '';
    console.log(
      `${mark} ${String(r.slug).padEnd(34)} ${String(into ? r.kept : r.ships).padStart(4)} ${where}  written ${String(r.written)}  waiting ${String(r.waiting)}${left}`,
    );
  }
  console.log(
    `${topics} topics, ${total} questions → ${outDir}; details in ${resolve(WORK, 'report.json')}`,
  );
}

function sample(manifest: Manifest, args: Args): void {
  const n = Number(args.options.n ?? 10);
  const seed = args.options.seed ?? 'read';
  const level = args.options.level
    ? LEVEL_OF[args.options.level.toLowerCase()]
    : undefined;
  if (args.options.level && !level)
    throw new Error('--level is easy, medium or hard');
  const pictures = args.options.pictures === 'true';
  const states = stateOf(manifest);
  for (const topic of chosen(manifest, args.slugs)) {
    if (topic.into) continue;
    const kept = shipping(manifest, states, topic)
      .kept.filter(
        (q) => (!level || q.level === level) && (!pictures || q.picture),
      )
      .sort((a, b) => sha(`${seed}:${a.id}`).compare(sha(`${seed}:${b.id}`)));
    console.log(`\n## ${topic.slug} (${kept.length})`);
    for (const q of kept.slice(0, n)) {
      const shows = q.picture
        ? `\n    ▣ ${q.picture.subject}: ${q.media?.title ?? '?'}\n      ${sheetPath(q.slug, q.id)}`
        : '';
      console.log(
        `[${q.level[0]}] ${q.q}${shows}\n    ✓ ${q.right}  ✗ ${q.wrong.join(' | ')}${q.fact ? `\n    → ${q.fact}` : ''}`,
      );
    }
  }
}

/** The work folder, the only copy of what writers and checkers left, without the picture previews. */
function backup(_: Manifest, args: Args): void {
  const label = (
    args.options.label ?? new Date().toISOString().replace(/[:.]/g, '-')
  ).replace(/[^\w.-]/g, '-');
  const file = resolve(BACKUPS, `${label}.tgz`);
  if (existsSync(file))
    throw new Error(`${file} exists: choose another --label`);
  mkdirSync(BACKUPS, { recursive: true });
  execFileSync(
    'tar',
    ['-czf', file, '--exclude', 'bank/img', '-C', dirname(WORK), 'bank'],
    { stdio: 'inherit' },
  );
  console.log(file);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const manifest = loadManifest();
  const commands: Record<
    string,
    (m: Manifest, a: Args) => void | Promise<void>
  > = {
    briefs,
    topup,
    'prepare-check': prepareCheck,
    'prepare-strict': prepareStrict,
    'prepare-level': prepareLevel,
    'prepare-policy': preparePolicy,
    'prepare-repeats': prepareRepeats,
    'image-briefs': imageBriefs,
    'fetch-candidates': fetchCandidates,
    'prepare-image-check': prepareImageCheck,
    assemble,
    sample,
    backup,
  };
  const run = commands[args.command];
  if (!run) throw new Error(`Commands: ${Object.keys(commands).join(', ')}`);
  await run(manifest, args);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
