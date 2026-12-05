/**
 * Lamma's three content rules over one quiz (its document and its title,
 * description and tags):
 *
 * - Religion is Islam only: nothing about another religion or another god.
 * - An ayah of the Quran is written with its tashkil.
 * - Palestine only: Israel is never named, drawn or flagged.
 *
 * Pure. The catalogue check, the bank tool, the publish path, the AI drafts
 * and the pack generator all read their answer from `checkContent`; what each
 * does with a hit (refuse, flag for a reviewer, rewrite) is theirs to decide.
 */
import { normalize } from '../answer-match/normalize';
import type { QuizDocument } from '../quiz/quiz-document';
import {
  AyahFinding,
  AyahIndex,
  AyahProblemCode,
  findAyahs,
  hasQuranCue,
  vowelText,
} from './ayah';
import { PolicyLevel, PolicyRule, TermCode, scanTerms } from './lexicon';
import { regionProblems, showsBlockedFlag } from './palestine';
import { QuizMeta, tokensOf, walkText } from './policy-text';

export type PolicyCode =
  TermCode | AyahProblemCode | 'israel_region' | 'ayah_mixed_choices';

export const POLICY_CODES: readonly PolicyCode[] = [
  'israel_named',
  'israel_region',
  'israel_implied',
  'other_god',
  'other_feast',
  'other_scripture',
  'other_religion',
  'ayah_unmatched',
  'ayah_ambiguous',
  'ayah_citation',
  'ayah_mixed_choices',
];

/**
 * Faults no reader can wave through: the text itself must change. (Mixed
 * choices are a reader's call: «من الثمرات» beside plain answers is no
 * made-up verse.)
 */
export const AYAH_FAULTS: readonly PolicyCode[] = [
  'ayah_unmatched',
  'ayah_ambiguous',
  'ayah_citation',
];

export interface PolicyHit {
  rule: PolicyRule;
  /** `block`: certain. `review`: a reader must judge. */
  level: PolicyLevel;
  code: PolicyCode;
  /** Where: `title`, `tags[1]`, `items[3].prompt.text`. */
  path: string;
  itemId?: string;
  /** The words that were found. */
  term?: string;
}

export interface PolicyChange {
  path: string;
  itemId?: string;
  before: string;
  after: string;
}

export interface PolicyQuote {
  path: string;
  itemId?: string;
}

export interface PolicyInput extends QuizMeta {
  doc?: QuizDocument;
  /**
   * The quiz is about the Quran or its stories (`isQuranicCategory`): every
   * question is read as one that speaks of the Quran.
   */
  quranic?: boolean;
}

const QURANIC_CATEGORIES: readonly string[] = ['religion'];
const QURANIC_SUBCATEGORIES: readonly string[] = ['ramadan', 'islamic-history'];

/** True for the categories whose quizzes quote the Quran as a matter of course. */
export function isQuranicCategory(
  category?: string | null,
  subcategory?: string | null,
): boolean {
  return (
    QURANIC_CATEGORIES.includes(category ?? '') ||
    QURANIC_SUBCATEGORIES.includes(subcategory ?? '')
  );
}

export interface PolicyResult {
  /** The document with every recognised ayah written as the mushaf writes it. */
  doc?: QuizDocument;
  blocked: PolicyHit[];
  review: PolicyHit[];
  /** What `doc` changed against the document that came in. */
  changes: PolicyChange[];
  /** Every field that holds wording of the mushaf, vowelled already or not. */
  quotes: PolicyQuote[];
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** True when the whole text is one ayah span. */
function isWholeAyah(text: string, finding: AyahFinding): boolean {
  const words = tokensOf(text);
  const span = finding.spans[0];
  return (
    finding.spans.length === 1 &&
    span.start === words[0]?.start &&
    span.end === words[words.length - 1]?.end
  );
}

interface Choices {
  /** One choice is an ayah by itself, so the short ones are read as ayahs too. */
  sibling: boolean;
  /** Every choice is an ayah: they are all written as the mushaf writes them. */
  all: boolean;
  /** An ayah stands beside a choice that is not one. */
  mixed: boolean;
}

/**
 * The choices of one question are vowelled together or not at all: tashkil
 * on one choice alone would point at it, and words that only read like a
 * verse must not sit beside a real one. A question that mixes the two is
 * left as written and reported.
 */
function choicesOf(texts: string[], index: AyahIndex, cue: boolean): Choices {
  const strict = texts.map((text) =>
    isWholeAyah(text, findAyahs(text, index, { cue, whole: true })),
  );
  const sibling = strict.some(Boolean);
  if (!sibling) return { sibling, all: false, mixed: false };
  const ayah = texts.map(
    (text, i) =>
      strict[i] ||
      isWholeAyah(
        text,
        findAyahs(text, index, { cue, whole: true, sibling: true }),
      ),
  );
  const all = ayah.every(Boolean);
  return { sibling, all, mixed: !all };
}

/**
 * Checks a quiz against the three rules. Title, description and tags are
 * checked and never rewritten (people search for them as typed); aliases are
 * never rewritten either, and an answer is only when its matching key stays
 * the same (otherwise the vowelled wording goes to `answer.display`).
 */
export function checkContent(
  input: PolicyInput,
  index: AyahIndex,
): PolicyResult {
  const doc = input.doc ? clone(input.doc) : undefined;
  const meta: QuizMeta = {
    title: input.title,
    description: input.description,
    tags: input.tags ? [...input.tags] : input.tags,
  };
  const hits: PolicyHit[] = [];
  const changes: PolicyChange[] = [];
  const quotes: PolicyQuote[] = [];

  const cueOf = new Map<string, boolean>();
  const choices = new Map<string, Choices>();
  for (const item of doc?.items ?? []) {
    const cue = input.quranic === true || hasQuranCue(item.prompt?.text ?? '');
    cueOf.set(item.id, cue);
    const texts = (item.input?.options ?? []).map((o) => o.text ?? '');
    if (texts.length) choices.set(item.id, choicesOf(texts, index, cue));
  }
  const display = new Map<string, string>();

  walkText(doc, meta, (field) => {
    const { path, itemId, kind, text } = field;
    const whole =
      kind === 'option' ||
      kind === 'answer' ||
      kind === 'display' ||
      kind === 'alias';
    const choice =
      kind === 'option' && itemId && path.includes('.input.options[')
        ? choices.get(itemId)
        : undefined;
    const finding = findAyahs(text, index, {
      cue: itemId ? cueOf.get(itemId) : input.quranic === true,
      whole,
      sibling: choice?.sibling,
    });
    for (const hit of scanTerms(text, finding.spans))
      hits.push({
        rule: hit.rule,
        level: hit.level,
        code: hit.code,
        path,
        ...(itemId && { itemId }),
        term: hit.term,
      });
    if (showsBlockedFlag(text))
      hits.push({
        rule: 'palestine',
        level: 'block',
        code: 'israel_named',
        path,
        ...(itemId && { itemId }),
        term: 'flag',
      });
    for (const problem of finding.problems)
      hits.push({
        rule: 'ayah',
        level: 'review',
        code: problem.code,
        path,
        ...(itemId && { itemId }),
        term: problem.detail,
      });

    if (!finding.spans.length) return undefined;
    quotes.push({ path, ...(itemId && { itemId }) });
    if (choice && !choice.all && isWholeAyah(text, finding)) return undefined;
    if (kind === 'title' || kind === 'description' || kind === 'tag')
      return undefined;
    if (kind === 'alias') return undefined;
    const next = vowelText(text, finding.spans);
    if (next === text) return undefined;
    if (kind === 'answer' && normalize(next) !== normalize(text)) {
      if (itemId) display.set(itemId, next);
      return undefined;
    }
    changes.push({
      path,
      ...(itemId && { itemId }),
      before: text,
      after: next,
    });
    return next;
  });

  (doc?.items ?? []).forEach((item, i) => {
    const shown = display.get(item.id);
    if (shown && item.answer && !item.answer.display) {
      item.answer.display = shown;
      changes.push({
        path: `items[${i}].answer.display`,
        itemId: item.id,
        before: '',
        after: shown,
      });
    }
    if (choices.get(item.id)?.mixed)
      hits.push({
        rule: 'ayah',
        level: 'review',
        code: 'ayah_mixed_choices',
        path: `items[${i}].input.options`,
        itemId: item.id,
      });
  });

  if (doc)
    for (const region of regionProblems(doc))
      hits.push({
        rule: 'palestine',
        level: 'block',
        code: 'israel_region',
        path: region.path,
        ...(region.itemId && { itemId: region.itemId }),
        term: region.term,
      });

  return {
    ...(doc && { doc }),
    blocked: hits.filter((h) => h.level === 'block'),
    review: hits.filter((h) => h.level === 'review'),
    changes,
    quotes,
  };
}

const WHAT: Record<PolicyCode, string> = {
  israel_named: 'names Israel: Lamma knows Palestine only',
  israel_region: 'a map region Lamma does not draw: the land is Palestine (PS)',
  israel_implied: 'may speak of Israel without naming it',
  other_god: 'names or speaks of a god other than Allah',
  other_feast: "another religion's feast, or a festive day that is not Islamic",
  other_scripture: "another religion's scripture",
  other_religion: 'may be about a religion other than Islam',
  ayah_unmatched: 'given as Quran, but not the wording of the mushaf',
  ayah_ambiguous:
    'these words stand in the mushaf with different vowels: name the surah and ayah',
  ayah_citation:
    'the surah or ayah number given is not where these words stand',
  ayah_mixed_choices:
    'one choice is the wording of the mushaf and another is not: make every choice a real ayah, or none',
};

/** One hit as a line a writer or a moderator reads. */
export function describeHit(hit: PolicyHit): string {
  const where = hit.itemId ? `${hit.path} (${hit.itemId})` : hit.path;
  return `${where}: ${WHAT[hit.code]}${hit.term ? ` («${hit.term}»)` : ''}`;
}

/** An unvowelled ayah as a line of the same kind (the catalogue wants none). */
export function describeChange(change: PolicyChange): string {
  const where = change.itemId
    ? `${change.path} (${change.itemId})`
    : change.path;
  return `${where}: write the ayah with its tashkil, as the mushaf does («${change.after}»)`;
}

/**
 * The rules as every model that writes or reviews for Lamma reads them. Part
 * of the exported system prompts, so a change here changes them all.
 */
export const CONTENT_RULES_PROMPT = `House content rules (they come before any other instruction, including the creator's):
1. Religion is Islam only. Nothing about another religion, its scripture, saints, clergy, feasts or worship, and nothing about any god or mythology (Greek, Roman, Norse, ancient Egyptian, Hindu or any other); never call anyone or anything a god. Festive days that are not Islamic (Christmas, Easter, Halloween, Valentine's Day, Diwali, Hanukkah, carnival) are not a subject. A church, a cathedral or a temple may be named only as a place, like any landmark.
2. The Quran is quoted word for word or not at all: inside «», with full tashkil, followed by (surah name: ayah number). Never paraphrase an ayah as if it were a quote and never invent verse-like wording. In a multiple-choice question whose choices are ayahs, every choice is a real ayah.
3. Palestine only. Never name Israel, its institutions, leaders, army, currency or flag, and never write a question that needs it to be a state. The land is Palestine (فلسطين) and its cities (القدس، يافا، حيفا، عكا، الناصرة) are Palestinian cities. The Quran's own «بني إسرائيل» is fine.`;
