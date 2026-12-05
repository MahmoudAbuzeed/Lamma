/**
 * Builds the catalogue's topics (question banks) from batches of
 * multiple-choice questions. Writers and checkers work from the briefs this
 * tool makes and leave JSON files in the work folder `.data/bank` (ignored by
 * git); only `assemble` writes into `content/catalog`.
 *
 *   npx ts-node -P tsconfig.seed.json tools/content/build-bank.ts <command> [options] [slug…]
 *
 *   briefs          a writer's brief per subtopic            (--per 55)
 *   topup           briefs for more questions where a topic is under --target
 *   prepare-check   checkers' inputs and briefs for questions not checked yet (--chunk 100)
 *   prepare-strict  a second check of what passed, for topics marked `strict` (--chunk 60, --force)
 *   prepare-policy  a reading against the content rules of what passed (--chunk 80)
 *   assemble        content/catalog/<slug>/quiz.json for topics with --min questions (--out dir)
 *   sample          kept questions to read                   (--n 10, --seed text)
 *
 * `topup` takes --sub <n> for one subtopic only and --per <k> for a fixed
 * number of questions a brief.
 *
 * A question is kept when a checker who did not see the key picked the same
 * option and was sure, nobody flagged it, and the reviewer who saw the key
 * agreed. Its id is a hash of its text, so a topic can grow without the ids
 * of its older questions moving.
 *
 * The content rules (src/content-policy) come last: a question that breaks
 * one for certain is dropped, one with a sign a reader must judge waits for
 * that reading, and every ayah is written as the mushaf writes it.
 */
import { createHash } from 'crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'fs';
import { dirname, resolve } from 'path';
import { normalize } from '../../src/answer-match/normalize';
import {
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

const ROOT = resolve(__dirname, '../..');
const WORK = resolve(ROOT, '.data/bank');
const MANIFEST = resolve(ROOT, 'content/bank/topics.json');
const KEPT = resolve(ROOT, POLICY_KEPT_PATH);
const MAX_ITEMS = 500;
const LETTERS = ['A', 'B', 'C', 'D'] as const;
type Level = 'EASY' | 'MEDIUM' | 'HARD';
const LEVELS: Level[] = ['EASY', 'MEDIUM', 'HARD'];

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
  subtopics: Record<string, string>;
}

interface Manifest {
  lang: string;
  drawCount: number;
  /** Questions a reader found wrong after the checks, by id, with the reason. */
  exclude?: Record<string, string>;
  topics: Topic[];
}

interface Question {
  id: string;
  slug: string;
  /** 1-based index of the subtopic in the manifest. */
  sub: number;
  q: string;
  right: string;
  wrong: string[];
  level: Level;
  fact: string;
}

interface Verdict {
  agree: boolean;
  sure: boolean;
  flag: string;
  keyOk: boolean;
  factOk: boolean;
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

// ─── Reading what writers left ──────────────────────────────────────

const OPEN_ENDED = /(كل|جميع)\s+ما\s+(سبق|ذكر)|لا\s+شي[ءئ]?\s+مما\s+(سبق|ذكر)/;
const DATED = /الحالي|حاليا|حتى\s+ال[آا]ن|لحد\s+دلوقتي|دلوقتي/;

const LEVEL_OF: Record<string, Level> = {
  easy: 'EASY',
  medium: 'MEDIUM',
  hard: 'HARD',
};

/** The question ready for the catalogue, or why it cannot be used. */
function clean(raw: unknown, slug: string, sub: number): Question | string {
  if (!raw || typeof raw !== 'object') return 'not an object';
  const r = raw as Record<string, unknown>;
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
  return {
    id: `q${sha(stem).toString('hex').slice(0, 12)}`,
    slug,
    sub,
    q,
    right,
    wrong,
    level,
    fact,
  };
}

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
  for (const file of filesOf(dir, /^(t\d+-)?\d+\.json$/)) {
    out.files += 1;
    const sub = Number(/(\d+)\.json$/.exec(file)![1]);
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

/**
 * Every usable question of every topic, without repeats: the same text,
 * nearly the same answer asked in nearly the same words («سبع» and
 * «سبع رحلات»), or one fact asked from both ends is kept once, in the first
 * topic of the manifest that has it.
 */
function loadAll(manifest: Manifest): {
  bySlug: Map<string, Question[]>;
  loaded: Map<string, Loaded>;
  repeats: Map<string, number>;
} {
  const bySlug = new Map<string, Question[]>();
  const loaded = new Map<string, Loaded>();
  const repeats = new Map<string, number>();
  const ids = new Set<string>();
  const byAnswerWord = new Map<string, Asked[]>();
  const byQuestionWord = new Map<string, Asked[]>();
  for (const topic of manifest.topics) {
    const l = loadRaw(topic.slug);
    loaded.set(topic.slug, l);
    const kept: Question[] = [];
    for (const question of l.questions) {
      if (manifest.exclude?.[question.id]) continue;
      const words = tokens(question.right);
      // A one-character answer («8») has no words: it stands for itself.
      const answer = words.size ? words : new Set([normalize(question.right)]);
      const asked: Asked = {
        text: `${question.q} → ${question.right}`,
        question: tokens(question.q),
        answer,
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
      if (ids.has(question.id) || twin) {
        if (twin && process.env.BANK_SHOW_REPEATS)
          console.error(`${asked.text}\n   = ${twin.text}`);
        repeats.set(topic.slug, (repeats.get(topic.slug) ?? 0) + 1);
        continue;
      }
      ids.add(question.id);
      for (const word of answer)
        byAnswerWord.set(word, [...(byAnswerWord.get(word) ?? []), asked]);
      for (const word of asked.question)
        byQuestionWord.set(word, [...(byQuestionWord.get(word) ?? []), asked]);
      kept.push(question);
    }
    bySlug.set(topic.slug, kept);
  }
  return { bySlug, loaded, repeats };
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

function loadChecks(slug: string): Checked {
  const dir = resolve(WORK, 'check', slug);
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
      out.verdicts.set(row.id, {
        agree: shown >= 0 && row.perm[shown] === 0,
        sure: truthy(b?.sure),
        flag: b ? tidy(b.flag) : 'unchecked',
        keyOk: truthy(r?.key_ok),
        factOk: truthy(r?.fact_ok),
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

const passed = (v: Verdict | undefined) =>
  !!v && v.agree && v.sure && v.flag === '' && v.keyOk;

/** Why a checked question was dropped (the first reason that applies). */
function dropReason(v: Verdict): string {
  if (v.flag === 'unchecked') return 'not answered by the checker';
  if (v.flag) return `flagged ${v.flag}`;
  if (!v.agree) return 'checker picked another option';
  if (!v.sure) return 'checker was not sure';
  return 'reviewer doubted the key';
}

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
   - Religion is Islam only. No question about another religion (its beliefs, scripture, saints, clergy, feasts, worship) and none about any god, goddess or mythology (Greek, Roman, Norse, ancient Egyptian, Hindu or any other). Never call anyone or anything a god («إله», «آلهة», «معبود») and never name one, in a question, an option or the fact. No Christmas, Easter, Halloween, Valentine's Day, Diwali, Hanukkah or carnival. A church, a cathedral or a temple may appear only as a place: where it stands, who built it, how tall it is.
   - Palestine only. Never name Israel, its leaders, army, institutions, currency or language, and never write a question that needs it to be a state: no war called by its name for it, no treaty with it, no line or city it holds. The land is فلسطين and its cities (القدس، يافا، حيفا، عكا، الناصرة) are Palestinian cities. The Quran's «بني إسرائيل» is fine.
   - The Quran is quoted word for word or not at all: inside «», followed by the surah and ayah as (البقرة: 255). Tashkil is added for you. Never put your own retelling of an ayah inside quote marks and never write words that only sound like a verse.`;

function writerBrief(
  topic: Topic,
  sub: number,
  count: number,
  out: string,
  avoid: string[] = [],
  wanted?: Level,
): string {
  const keys = Object.keys(topic.subtopics);
  const scope = topic.subtopics[keys[sub - 1]];
  const others = keys
    .filter((_, i) => i !== sub - 1)
    .map((k) => `- ${topic.subtopics[k]}`)
    .join('\n');
  const easy = Math.round(count * 0.35);
  const hard = Math.round(count * 0.29);
  const mix = wanted
    ? `Most of them ${wanted.toLowerCase()}, the rest spread over the other two levels.`
    : `${easy} easy, ${count - easy - hard} medium, ${hard} hard.`;
  return `You are writing trivia questions for Lamma, an Arabic trivia game played mostly by Egyptians.

Topic: ${topic.title}
Your part of the topic, and nothing outside it: ${scope}

Other writers cover the rest of the topic, so leave these to them:
${others}

Write ${count} multiple-choice questions. ${mix}
Your part is wide. Across its different people, places, dates, works and angles there is room for ${count} questions built on facts you are sure of, so aim for the full ${count} and keep looking for a new angle before you stop. Only when you truly cannot find another fact you are certain of, stop short: a shorter file is better than a guess. Never return an empty file: some names in your part may be unfamiliar, so write about what you know.
- easy: most people who like the topic get it right.
- medium: a fan of the topic knows it.
- hard: only someone who knows the topic well gets it. Still a fact that can be looked up, never a detail nobody could know.

Rules for every question:
1. Facts only, and only facts you are certain of. If you are not sure, write another question instead. A wrong answer key is the worst mistake you can make here.
2. One option is right and three are wrong. The wrong ones are the same kind of thing as the right one (a year among years, a city among cities) and about as long, believable to someone who does not know, clearly wrong to someone who does. Never "all of the above" or "none of the above".
3. Nothing that changes with time: no "current", "latest", "so far", "this season", no records likely to be broken, nothing that happened after 2022.
4. The question does not contain its answer and makes sense on its own.
5. No two questions ask for the same fact. Spread over the whole of your part: different people, places, years and events. Vary the shape too: at most a fifth of the questions may follow one pattern (such as "how many …" or "in which year …").
6. Language: simple, clear Arabic that an Egyptian reads easily. Light Egyptian wording is welcome («مين», «إمتى», «أنهي», «إيه») while names and facts stay standard. Western digits (1990, never ١٩٩٠). Foreign names in the Arabic spelling Egyptians use.
7. A question is at most 140 characters, an option at most 60.
8. No politics of today, nothing sectarian, offensive or sexual.
9. ${HOUSE_RULES}
10. "fact": one short sentence (at most 140 characters) that adds something interesting about the answer and is certainly true. Use "" when you have nothing certain to add.
${topic.strict ? STRICT_RULES : ''}${
    avoid.length
      ? `
These questions are already written. Do not ask for the same facts again:
${avoid.map((q) => `- ${q}`).join('\n')}
`
      : ''
  }
Output: write one UTF-8 JSON file at
${out}
holding a single array of objects and nothing else:
[{"q": "…؟", "right": "…", "wrong": ["…", "…", "…"], "level": "easy", "fact": "…"}]
"level" is "easy", "medium" or "hard". Write the file with one Write call, then reply with only the number of questions in it.
`;
}

function checkerBrief(a: string, b: string, x: string, y: string): string {
  return `You are checking questions for an Arabic trivia game. A wrong answer shown to players is far worse than a good question dropped, so be strict. Work in two steps, in this order.

Step 1: answer without the key.
Read ${a}
It is an array of {"n", "q", "options": {"A", "B", "C", "D"}}. For each question, pick the option you believe is right, from what you know. Write
${x}
as one JSON array with an entry for every question:
[{"n": 1, "pick": "A", "sure": true, "flag": ""}]
- "sure": true only when you know the answer. false when you are guessing, or when it can be argued.
- "flag": "" when the question is fine. Otherwise one of "two_right" (more than one option is right), "none_right", "ambiguous" (not clear what is asked), "dated" (the answer can change with time), "answer_in_question", "offensive", "policy" (it is about a religion other than Islam, a god or a myth, or a feast that is not Islamic; it names Israel or needs it to be a state; or it sets a real ayah of the Quran beside made-up wording that sounds like one).
Do not open any other file before this one is written.

Step 2: review with the key.
Read ${b}
It holds the same questions with the option the author marked as right ("key") and a "fact" shown to players after they answer. Write
${y}
as one JSON array with an entry for every question:
[{"n": 1, "key_ok": true, "fact_ok": true}]
- "key_ok": false when the marked option is wrong, when you are not confident it is right, or when another option is right too.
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
The test: what must the player know to answer? If it is something about another religion, a god or a myth, the question goes. If it is a place, a date, a builder, a number, it stays.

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
  drops: Map<string, number>;
  factsDropped: number;
  /** Kept questions with a sign a reader let stand, and why. */
  let: Map<string, Let>;
}

function stateOf(manifest: Manifest): Map<string, TopicState> {
  const { bySlug } = loadAll(manifest);
  const out = new Map<string, TopicState>();
  for (const topic of manifest.topics) {
    const checks = loadChecks(topic.slug);
    const strict = topic.strict ? loadStrict(topic.slug) : null;
    const state: TopicState = {
      topic,
      kept: [],
      waiting: [],
      unread: [],
      drops: new Map(),
      factsDropped: 0,
      let: new Map(),
    };
    out.set(topic.slug, state);
    if (topic.retired) continue;
    const drop = (why: string) =>
      state.drops.set(why, (state.drops.get(why) ?? 0) + 1);
    const sound: Question[] = [];
    for (const question of bySlug.get(topic.slug) ?? []) {
      const verdict = checks.verdicts.get(question.id);
      if (!verdict) {
        state.waiting.push(question);
        continue;
      }
      if (!passed(verdict)) {
        drop(dropReason(verdict));
        continue;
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
      sound.push(factOk ? question : { ...question, fact: '' });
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

function topup(manifest: Manifest, args: Args): void {
  const target = Number(args.options.target ?? 340);
  for (const key of ['target', 'sub', 'per'])
    if (args.options[key] && !/^\d+$/.test(args.options[key]))
      throw new Error(`--${key} takes a number, not «${args.options[key]}»`);
  const states = stateOf(manifest);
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
    const round =
      1 +
      Math.max(
        0,
        ...filesOf(dir, /^t\d+-\d+\.json$/).map((f) =>
          Number(/^t(\d+)-/.exec(f)![1]),
        ),
        ...filesOf(resolve(WORK, 'jobs/w', topic.slug), /^t\d+-\d+\.md$/).map(
          (f) => Number(/^t(\d+)-/.exec(f)![1]),
        ),
      );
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
        writerBrief(
          topic,
          i + 1,
          per,
          resolve(dir, `${name}.json`),
          written.filter((w) => w.sub === i + 1).map((w) => w.q),
          short,
        ),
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
      (q) => !checks.verdicts.has(q.id) && !checks.pending.has(q.id),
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
        checkerBrief(at('a'), at('b'), at('x'), at('y')),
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

/** At most MAX_ITEMS, trimmed from the fullest level so the mix stays even. */
function capped(kept: Question[]): Question[] {
  const byLevel = new Map(
    LEVELS.map((level) => [level, kept.filter((k) => k.level === level)]),
  );
  let extra = kept.length - MAX_ITEMS;
  while (extra > 0) {
    const fullest = LEVELS.reduce((a, b) =>
      byLevel.get(a)!.length >= byLevel.get(b)!.length ? a : b,
    );
    byLevel.get(fullest)!.pop();
    extra -= 1;
  }
  return LEVELS.flatMap((level) => byLevel.get(level)!);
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
    prompt: { kind: 'text', text: question.q },
    input: {
      kind: 'mcq',
      options,
      correctOptionId: options[order.indexOf(0)].id,
    },
    difficulty: question.level,
    ...(question.fact && { explanation: question.fact }),
  };
}

/** The questions a topic ships, in the order of its file. */
const shippedOf = (kept: Question[]) =>
  capped([...kept].sort((a, b) => a.id.localeCompare(b.id))).sort((a, b) =>
    a.id.localeCompare(b.id),
  );

function quizFile(manifest: Manifest, topic: Topic, kept: Question[]): string {
  // Every ayah as the mushaf writes it.
  const items = checkContent(
    { doc: docOf(shippedOf(kept)), quranic: quranic(topic) },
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
  const min = Number(args.options.min ?? 300);
  const outDir = resolve(ROOT, args.options.out ?? 'content/catalog');
  const { loaded, repeats } = loadAll(manifest);
  const states = stateOf(manifest);
  const report: Record<string, unknown>[] = [];
  const keptList: KeptList = {};
  let shipped = 0;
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
    const levels = LEVELS.map(
      (level) => whole.kept.filter((k) => k.level === level).length,
    );
    const ships = !topic.into && !whole.waiting && whole.kept.length >= min;
    if (ships) {
      write(
        resolve(outDir, topic.slug, 'quiz.json'),
        quizFile(manifest, topic, whole.kept),
      );
      shipped += 1;
      total += Math.min(whole.kept.length, MAX_ITEMS);
      keptList[topic.slug] = {};
      if (namedSigns.length)
        keptList[topic.slug][POLICY_KEPT_QUIZ] = {
          hits: namedSigns.map(policyKey),
          why: topic.kept!.trim(),
        };
      for (const question of shippedOf(whole.kept)) {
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
      ships: topic.into ? 0 : whole.kept.length,
      levels: levels.join('/'),
      factsDropped: state.factsDropped,
      ok: ships,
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
    const where = into ? `→ ${into}` : `(${String(r.levels)})`;
    console.log(
      `${mark} ${String(r.slug).padEnd(34)} ${String(into ? r.kept : r.ships).padStart(3)} ${where}  written ${String(r.written)}  waiting ${String(r.waiting)}`,
    );
  }
  console.log(
    `${shipped} topics, ${total} questions → ${outDir}; details in ${resolve(WORK, 'report.json')}`,
  );
}

function sample(manifest: Manifest, args: Args): void {
  const n = Number(args.options.n ?? 10);
  const seed = args.options.seed ?? 'read';
  const states = stateOf(manifest);
  for (const topic of chosen(manifest, args.slugs)) {
    if (topic.into) continue;
    const kept = shipping(manifest, states, topic).kept.sort((a, b) =>
      sha(`${seed}:${a.id}`).compare(sha(`${seed}:${b.id}`)),
    );
    console.log(`\n## ${topic.slug} (${kept.length})`);
    for (const q of kept.slice(0, n))
      console.log(
        `[${q.level[0]}] ${q.q}\n    ✓ ${q.right}  ✗ ${q.wrong.join(' | ')}${q.fact ? `\n    → ${q.fact}` : ''}`,
      );
  }
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const manifest = loadManifest();
  const commands: Record<string, (m: Manifest, a: Args) => void> = {
    briefs,
    topup,
    'prepare-check': prepareCheck,
    'prepare-strict': prepareStrict,
    'prepare-policy': preparePolicy,
    assemble,
    sample,
  };
  const run = commands[args.command];
  if (!run) throw new Error(`Commands: ${Object.keys(commands).join(', ')}`);
  run(manifest, args);
}

main();
