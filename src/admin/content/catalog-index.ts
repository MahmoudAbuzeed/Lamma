import { Injectable } from '@nestjs/common';
import {
  Prisma,
  type Difficulty,
  type QuizFormat,
  type QuizStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CATALOG_TAG_PREFIX } from '../../catalog/catalog';
import { mediaIdsOf } from '../../catalog/question-edits';
import type { DifficultyLevel } from '../../mode/difficulty';
import type { Item } from '../../quiz/quiz-document';
import { levelOf } from './content-stats';
import { foldSearch, itemText } from './question-search';

/** A quiz carries the catalogue's `catalog:<slug>` tag. */
export const IS_CATALOG = Prisma.sql`EXISTS (SELECT 1 FROM unnest(q.tags) AS t WHERE t LIKE ${`${CATALOG_TAG_PREFIX}%`})`;

/** What players can get: published and not removed. */
export const LIVE = Prisma.sql`q.status <> 'REMOVED' AND q."publishedVersion" > 0`;

/** Quizzes whose documents are read in one query while building: a bank is up to 1.6 MB. */
const BATCH = 8;

/** One question of a published catalogue document, as searching and counting need it. */
export interface IndexedQuestion {
  id: string;
  /** Its place in the published document. */
  index: number;
  /** Its difficulty, or its quiz's; expert counts as hard. */
  level: DifficultyLevel;
  /** `input.kind`; empty when it names none. */
  kind: string;
  picture: boolean;
  /** Every text of it, folded as `foldSearch` folds a search. */
  text: string;
}

export interface CatalogQuizMeta {
  id: string;
  title: string;
  slug: string;
  lang: string;
  format: QuizFormat;
  status: QuizStatus;
  drawCount: number | null;
  difficulty: Difficulty;
  categoryId: string | null;
  subcategoryId: string | null;
  plays: number;
  publishedVersion: number;
}

export interface IndexedQuiz extends CatalogQuizMeta {
  questions: IndexedQuestion[];
}

/** The questions of a published document ([items]), indexed. */
export function indexQuestions(
  items: unknown,
  quizDifficulty: Difficulty,
): IndexedQuestion[] {
  if (!Array.isArray(items)) return [];
  return items.map((raw, index): IndexedQuestion => {
    const item = (raw ?? {}) as Partial<Item>;
    return {
      id: typeof item.id === 'string' ? item.id : '',
      index,
      level: levelOf(item.difficulty ?? quizDifficulty),
      kind: typeof item.input?.kind === 'string' ? item.input.kind : '',
      picture: mediaIdsOf(item).length > 0,
      text: foldSearch(itemText(item)),
    };
  });
}

const byTitle = (a: CatalogQuizMeta, b: CatalogQuizMeta) =>
  a.title.localeCompare(b.title, 'ar') || a.id.localeCompare(b.id);

/**
 * The launch catalogue's published questions, held in memory for the admin
 * pages: searching and counting 39k questions in SQL folds every text again
 * on each request (about 300 ms of database time), while here it takes a
 * few milliseconds. A quiz's questions are kept per published version: each
 * read checks the versions (one small query) and reads again only the
 * documents published since, so an admin's change or a deploy's seed shows
 * at once, on every instance. Only what searching and counting need is kept
 * (about 15 MB); the questions shown are read from the database (`items`).
 */
@Injectable()
export class CatalogIndex {
  private readonly held = new Map<
    string,
    { version: number; questions: IndexedQuestion[] }
  >();
  private building: Promise<void> | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** Every catalogue quiz players can get, by title, with its questions. */
  async quizzes(): Promise<IndexedQuiz[]> {
    const rows = await this.prisma.$queryRaw<CatalogQuizMeta[]>`
      SELECT q.id, q.title, q.lang, q.format, q.status, q."drawCount", q.difficulty,
        q."categoryId", q."subcategoryId", q.plays, q."publishedVersion",
        (SELECT substr(t, ${CATALOG_TAG_PREFIX.length + 1}::int) FROM unnest(q.tags) AS t
          WHERE t LIKE ${`${CATALOG_TAG_PREFIX}%`} LIMIT 1) AS slug
      FROM "Quiz" q
      WHERE ${LIVE} AND ${IS_CATALOG}`;
    // A build started by another request covers what was stale then: wait
    // for it, then build what is still missing.
    for (let round = 0; round < 4; round++) {
      const stale = rows.filter(
        (r) => this.held.get(r.id)?.version !== r.publishedVersion,
      );
      if (!stale.length) break;
      if (!this.building)
        this.building = this.build(stale).finally(() => {
          this.building = null;
        });
      await this.building;
    }
    const live = new Set(rows.map((r) => r.id));
    for (const id of this.held.keys()) if (!live.has(id)) this.held.delete(id);
    return rows
      .map((r) => ({ ...r, questions: this.held.get(r.id)?.questions ?? [] }))
      .sort(byTitle);
  }

  /** The questions at [refs] (a quiz, the version indexed, a place), by `quizId/index`. */
  async items(
    refs: Array<{ quizId: string; version: number; index: number }>,
  ): Promise<Map<string, Item>> {
    if (!refs.length) return new Map();
    const rows = await this.prisma.$queryRaw<
      Array<{ quizId: string; index: number; item: Item | null }>
    >`
      WITH wanted AS (
        SELECT * FROM unnest(${refs.map((r) => r.quizId)}::text[],
          ${refs.map((r) => r.version)}::int[], ${refs.map((r) => r.index)}::int[])
          AS w("quizId", version, idx)
      ), docs AS MATERIALIZED (
        SELECT v."quizId", v.version, v.doc->'items' AS items
        FROM "QuizVersion" v
        WHERE (v."quizId", v.version) IN (SELECT DISTINCT "quizId", version FROM wanted)
      )
      SELECT w."quizId", w.idx AS "index", d.items->w.idx AS item
      FROM wanted w JOIN docs d ON d."quizId" = w."quizId" AND d.version = w.version`;
    return new Map(
      rows
        .filter((r) => r.item)
        .map((r) => [`${r.quizId}/${r.index}`, r.item as Item]),
    );
  }

  private async build(stale: CatalogQuizMeta[]): Promise<void> {
    for (let i = 0; i < stale.length; i += BATCH) {
      const batch = stale.slice(i, i + BATCH);
      const docs = await this.prisma.$queryRaw<
        Array<{ quizId: string; version: number; items: unknown }>
      >`
        SELECT v."quizId", v.version, v.doc->'items' AS items
        FROM "QuizVersion" v
        WHERE (v."quizId", v.version) IN (
          SELECT * FROM unnest(${batch.map((q) => q.id)}::text[],
            ${batch.map((q) => q.publishedVersion)}::int[]))`;
      const meta = new Map(batch.map((q) => [q.id, q]));
      for (const d of docs) {
        const quiz = meta.get(d.quizId);
        if (!quiz) continue;
        this.held.set(d.quizId, {
          version: d.version,
          questions: indexQuestions(d.items, quiz.difficulty),
        });
      }
      // A version with no row (deleted under us) is held empty, not read forever.
      for (const q of batch)
        if (this.held.get(q.id)?.version !== q.publishedVersion)
          this.held.set(q.id, { version: q.publishedVersion, questions: [] });
    }
  }
}
