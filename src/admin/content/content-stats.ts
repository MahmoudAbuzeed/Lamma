import type { QuizFormat, QuizStatus } from '@prisma/client';
import {
  DIFFICULTY_LEVELS,
  isDifficultyLevel,
  type DifficultyLevel,
} from '../../mode/difficulty';

/**
 * How much content Lamma holds and how it divides: the catalogue (content/catalog
 * as players get it, with the admins' changes) by category, topic, level,
 * language, format and answer type, and the published quizzes outside it.
 * Pure: the service reads the rows, this adds them up.
 */

export type LevelCounts = Record<DifficultyLevel, number>;

/** A catalogue quiz players can get (published, not removed). */
export interface CatalogQuizRow {
  id: string;
  title: string;
  slug: string;
  lang: string;
  format: QuizFormat;
  status: QuizStatus;
  drawCount: number | null;
  categoryId: string | null;
  subcategoryId: string | null;
  plays: number;
}

/** The questions of one quiz's published version that share a level, an answer type and having a picture. */
export interface ItemGroupRow {
  quizId: string;
  /** The question's difficulty, or its quiz's when it has none. */
  level: string;
  /** `input.kind`; empty when the question names none. */
  kind: string;
  picture: boolean;
  n: number;
}

/** Admins' changes to one catalogue quiz (CatalogQuestionEdit rows). */
export interface EditCountRow {
  slug: string;
  removed: boolean;
  n: number;
}

export interface TaxonRow {
  id: string;
  slug: string;
  nameAr: string;
  nameEn: string;
}

export interface CategoryRow extends TaxonRow {
  subcategories: TaxonRow[];
}

/** Who made a published quiz outside the catalogue. */
export type QuizSource = 'house' | 'ai' | 'players';
export const QUIZ_SOURCES: readonly QuizSource[] = ['house', 'ai', 'players'];

/** Published quizzes outside the catalogue that share a status, a source and being AI-made. */
export interface OutsideRow {
  status: QuizStatus;
  source: QuizSource;
  aiMade: boolean;
  quizzes: number;
  questions: number;
}

export interface Count {
  quizzes: number;
  questions: number;
}

export interface Tally extends Count {
  /** Of the quizzes, the question banks («topics»): a play is a round drawn from the pool. */
  topics: number;
  levels: LevelCounts;
}

export interface CatalogQuizStats {
  id: string;
  title: string;
  slug: string;
  lang: string;
  format: QuizFormat;
  status: QuizStatus;
  /** A question bank; `drawCount` questions a round. */
  topic: boolean;
  drawCount: number | null;
  categoryId: string | null;
  subcategoryId: string | null;
  /** Questions players get. */
  questions: number;
  levels: LevelCounts;
  /** Questions that show a picture. */
  pictures: number;
  /** Questions an admin rewrote. */
  edited: number;
  /** Questions an admin took out (not among `questions`). */
  removed: number;
  plays: number;
}

export interface SubcategoryStats extends TaxonRow, Tally {}

export interface CategoryStats extends Omit<TaxonRow, 'id'>, Tally {
  /** Null for the quizzes filed under no category. */
  id: string | null;
  subcategories: Array<Omit<SubcategoryStats, 'id'> & { id: string | null }>;
}

export interface ContentStats {
  catalog: Tally & {
    /** The question banks, and the other quizzes, which are played whole. */
    topicBanks: Count;
    fixedQuizzes: Count;
    pictures: number;
    edited: number;
    removed: number;
    byLanguage: Array<Count & { lang: string }>;
    byFormat: Array<Count & { format: QuizFormat }>;
    byAnswerType: Array<{ kind: string; questions: number }>;
    byCategory: CategoryStats[];
    /** Most questions first. */
    byQuiz: CatalogQuizStats[];
  };
  /** Published quizzes outside the catalogue: house packs, AI packs, players' quizzes. */
  outsideCatalog: Count & {
    aiMade: Count;
    bySource: Array<Count & { source: QuizSource }>;
    byStatus: Array<Count & { status: QuizStatus }>;
  };
}

const noLevels = (): LevelCounts => ({ EASY: 0, MEDIUM: 0, HARD: 0 });

const noTally = (): Tally => ({
  quizzes: 0,
  topics: 0,
  questions: 0,
  levels: noLevels(),
});

/** Expert content plays as hard; a level the rows cannot name counts as medium. */
export function levelOf(raw: string): DifficultyLevel {
  if (isDifficultyLevel(raw)) return raw;
  return raw === 'EXPERT' ? 'HARD' : 'MEDIUM';
}

function addQuiz(into: Tally, quiz: CatalogQuizStats): void {
  into.quizzes++;
  if (quiz.topic) into.topics++;
  into.questions += quiz.questions;
  for (const l of DIFFICULTY_LEVELS) into.levels[l] += quiz.levels[l];
}

/** Most questions first, then by [key]. */
const byQuestions =
  <T extends { questions: number }>(key: (row: T) => string) =>
  (a: T, b: T) =>
    b.questions - a.questions || key(a).localeCompare(key(b));

export function contentStats(input: {
  quizzes: CatalogQuizRow[];
  items: ItemGroupRow[];
  edits: EditCountRow[];
  categories: CategoryRow[];
  outside: OutsideRow[];
}): ContentStats {
  const perQuiz = new Map<string, CatalogQuizStats>();
  const bySlug = new Map<string, CatalogQuizStats>();
  for (const q of input.quizzes) {
    const stats: CatalogQuizStats = {
      id: q.id,
      title: q.title,
      slug: q.slug,
      lang: q.lang,
      format: q.format,
      status: q.status,
      topic: q.drawCount != null,
      drawCount: q.drawCount,
      categoryId: q.categoryId,
      subcategoryId: q.subcategoryId,
      questions: 0,
      levels: noLevels(),
      pictures: 0,
      edited: 0,
      removed: 0,
      plays: q.plays,
    };
    perQuiz.set(q.id, stats);
    bySlug.set(q.slug, stats);
  }

  const answerTypes = new Map<string, { questions: number }>();
  for (const row of input.items) {
    const quiz = perQuiz.get(row.quizId);
    if (!quiz) continue;
    quiz.questions += row.n;
    quiz.levels[levelOf(row.level)] += row.n;
    if (row.picture) quiz.pictures += row.n;
    const kind = row.kind || 'other';
    answerTypes.set(kind, {
      questions: (answerTypes.get(kind)?.questions ?? 0) + row.n,
    });
  }

  for (const e of input.edits) {
    const quiz = bySlug.get(e.slug);
    if (!quiz) continue;
    if (e.removed) quiz.removed += e.n;
    else quiz.edited += e.n;
  }

  const byQuiz = [...perQuiz.values()].sort(
    (a, b) => b.questions - a.questions || a.title.localeCompare(b.title),
  );

  const total = noTally();
  const topicBanks: Count = { quizzes: 0, questions: 0 };
  const fixedQuizzes: Count = { quizzes: 0, questions: 0 };
  const languages = new Map<string, Count>();
  const formats = new Map<QuizFormat, Count>();
  let pictures = 0;
  let edited = 0;
  let removed = 0;
  const count = <K>(map: Map<K, Count>, key: K, quiz: CatalogQuizStats) => {
    const c = map.get(key) ?? { quizzes: 0, questions: 0 };
    c.quizzes++;
    c.questions += quiz.questions;
    map.set(key, c);
  };
  for (const quiz of byQuiz) {
    addQuiz(total, quiz);
    const kind = quiz.topic ? topicBanks : fixedQuizzes;
    kind.quizzes++;
    kind.questions += quiz.questions;
    count(languages, quiz.lang, quiz);
    count(formats, quiz.format, quiz);
    pictures += quiz.pictures;
    edited += quiz.edited;
    removed += quiz.removed;
  }

  return {
    catalog: {
      ...total,
      topicBanks,
      fixedQuizzes,
      pictures,
      edited,
      removed,
      byLanguage: [...languages]
        .map(([lang, c]) => ({ lang, ...c }))
        .sort(byQuestions((r) => r.lang)),
      byFormat: [...formats]
        .map(([format, c]) => ({ format, ...c }))
        .sort(byQuestions((r) => r.format)),
      byAnswerType: [...answerTypes]
        .map(([kind, c]) => ({ kind, ...c }))
        .sort(byQuestions((r) => r.kind)),
      byCategory: categoriesOf(input.categories, byQuiz),
      byQuiz,
    },
    outsideCatalog: outsideOf(input.outside),
  };
}

/**
 * Every category in its order, empty ones too (a gap is worth seeing), each
 * with its subcategories. A quiz filed under no category, or under one the
 * taxonomy no longer has, is counted in a last row with a null id.
 */
function categoriesOf(
  categories: CategoryRow[],
  quizzes: CatalogQuizStats[],
): CategoryStats[] {
  const rows = categories.map((c): CategoryStats => ({
    id: c.id,
    slug: c.slug,
    nameAr: c.nameAr,
    nameEn: c.nameEn,
    ...noTally(),
    subcategories: c.subcategories.map((s) => ({ ...s, ...noTally() })),
  }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const none: CategoryStats = {
    id: null,
    slug: '',
    nameAr: 'بدون قسم',
    nameEn: 'No category',
    ...noTally(),
    subcategories: [],
  };
  for (const quiz of quizzes) {
    const category = (quiz.categoryId && byId.get(quiz.categoryId)) || none;
    addQuiz(category, quiz);
    let sub = category.subcategories.find(
      (s) => s.id !== null && s.id === quiz.subcategoryId,
    );
    if (!sub && category !== none) {
      sub = category.subcategories.find((s) => s.id === null);
      if (!sub) {
        sub = {
          id: null,
          slug: '',
          nameAr: 'بدون قسم فرعي',
          nameEn: 'No subcategory',
          ...noTally(),
        };
        category.subcategories.push(sub);
      }
    }
    if (sub) addQuiz(sub, quiz);
  }
  return none.quizzes > 0 ? [...rows, none] : rows;
}

function outsideOf(rows: OutsideRow[]): ContentStats['outsideCatalog'] {
  const total: Count = { quizzes: 0, questions: 0 };
  const aiMade: Count = { quizzes: 0, questions: 0 };
  const sources = new Map<QuizSource, Count>(
    QUIZ_SOURCES.map((s) => [s, { quizzes: 0, questions: 0 }]),
  );
  const statuses = new Map<QuizStatus, Count>();
  for (const r of rows) {
    for (const c of [
      total,
      sources.get(r.source)!,
      ...(r.aiMade ? [aiMade] : []),
    ]) {
      c.quizzes += r.quizzes;
      c.questions += r.questions;
    }
    const s = statuses.get(r.status) ?? { quizzes: 0, questions: 0 };
    s.quizzes += r.quizzes;
    s.questions += r.questions;
    statuses.set(r.status, s);
  }
  return {
    ...total,
    aiMade,
    bySource: QUIZ_SOURCES.map((source) => ({
      source,
      ...sources.get(source)!,
    })),
    byStatus: [...statuses.entries()]
      .sort(([a, x], [b, y]) => y.quizzes - x.quizzes || a.localeCompare(b))
      .map(([status, c]) => ({ status, ...c })),
  };
}
