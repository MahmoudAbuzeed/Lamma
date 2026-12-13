import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, QuizFormat } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../audit/audit.service';
import { MediaService } from '../../media/media.service';
import { JsonSchemaService } from '../../common/schema/json-schema.service';
import { searchTerm } from '../../common/utils/search-term';
import { coded } from '../../i18n';
import {
  CATALOG_TAG_PREFIX,
  catalogProblems,
  policyKey,
  type CatalogEntry,
  type PolicyKept,
} from '../../catalog/catalog';
import {
  CATALOG_TX,
  catalogDocFields,
  lockCatalogSlug,
  publishCatalogVersion,
  publishedCatalogDoc,
  stableJson,
} from '../../catalog/catalog-publish';
import {
  applyQuestionEdits,
  chooseSeedEntry,
  keptWithEdits,
  mediaIdsOf,
  toStoredItem,
  type QuestionEdit,
} from '../../catalog/question-edits';
import {
  AYAH_FAULTS,
  checkContent,
  isQuranicCategory,
  type PolicyHit,
} from '../../content-policy/content-policy';
import { violationOf } from '../../content-policy/policy-report';
import { quranIndex } from '../../content-policy/quran-corpus';
import { contentDifficultiesFor } from '../../mode/difficulty';
import type { Item, QuizDocument } from '../../quiz/quiz-document';
import { catalogSlugOf } from './admin-quiz.service';
import { CatalogFiles } from './catalog-files';
import {
  CatalogIndex,
  type IndexedQuestion,
  type IndexedQuiz,
} from './catalog-index';
import { foldSearch, itemText } from './question-search';
import type {
  AdminQuestionSearchQuery,
  QuestionState,
} from './dto/admin-question.dto';

const PAGE = 30;
const MAX_ITEM_ID = 80;

const EDIT_INCLUDE = {
  editedBy: { select: { id: true, name: true } },
} satisfies Prisma.CatalogQuestionEditInclude;

type EditRow = Prisma.CatalogQuestionEditGetPayload<{
  include: typeof EDIT_INCLUDE;
}>;

type Media = QuizDocument['media'];

export interface PictureView {
  /** The `mediaId` the question names. */
  id: string;
  assetId: string;
  url: string | null;
}

export interface QuestionView {
  quizId: string;
  quizTitle: string;
  slug: string;
  format: QuizFormat;
  bank: boolean;
  /** Its place in the published document; null for a question taken out. */
  index: number | null;
  /** As players get it; a removed question as the files have it. */
  item: Item;
  /** Every picture the question names. */
  pictures: PictureView[];
  edit: {
    removed: boolean;
    reason: string | null;
    policyKept: string[];
    /** The question as the files have it, its pictures named by asset id. */
    original: unknown;
    editedAt: Date;
    editedBy: { id: string; name: string } | null;
    /**
     * The edit is kept but not applied: the files changed since, and the
     * seed set it aside (its words are now another question's). Rewrite or
     * undo it.
     */
    setAside: boolean;
  } | null;
}

interface CatalogQuiz {
  id: string;
  title: string;
  format: QuizFormat;
  drawCount: number | null;
  slug: string;
}

type Change =
  | {
      kind: 'edit';
      item: Record<string, unknown>;
      keep?: boolean;
      reason?: string;
    }
  | { kind: 'remove'; reason?: string }
  | { kind: 'restore' };

interface LiveRow {
  quizId: string;
  quizTitle: string;
  slug: string;
  format: QuizFormat;
  drawCount: number | null;
  item: Item;
  index: number;
}

const asEdit = (row: {
  itemId: string;
  removed: boolean;
  item: unknown;
  policyKept: string[];
}): QuestionEdit => ({
  itemId: row.itemId,
  removed: row.removed,
  item: row.item,
  policyKept: row.policyKept,
});

/**
 * Catalogue questions as admins find, rewrite and take out. The files under
 * content/catalog never change here: each change is a `CatalogQuestionEdit`
 * row, applied over the files right away (the quiz's next version is
 * published) and again by the seed on every start.
 */
@Injectable()
export class AdminQuestionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly media: MediaService,
    private readonly schema: JsonSchemaService,
    private readonly files: CatalogFiles,
    private readonly index: CatalogIndex,
  ) {}

  // ─── Search ───────────────────────────────────────────────────────

  async search(query: AdminQuestionSearchQuery) {
    const state: QuestionState = query.state ?? 'all';
    const page = query.page ?? 0;
    const result =
      state === 'removed'
        ? await this.searchRemoved(query, page)
        : await this.searchLive(query, state, page);
    return { ...result, page, pageSize: PAGE };
  }

  /**
   * The questions players get, from the in-memory index (filtered and paged
   * there); only the page's questions are read from their documents.
   */
  private async searchLive(
    query: AdminQuestionSearchQuery,
    state: QuestionState,
    page: number,
  ) {
    const term = searchTerm(query.q, 200);
    const folded = term ? foldSearch(term) : '';
    const [quizzes, edited] = await Promise.all([
      this.index.quizzes(),
      state === 'edited' ? this.editedKeys() : null,
    ]);
    const found: Array<{ quiz: IndexedQuiz; question: IndexedQuestion }> = [];
    for (const quiz of quizzes) {
      if (query.quizId && quiz.id !== query.quizId) continue;
      for (const question of quiz.questions) {
        if (query.difficulty && question.level !== query.difficulty) continue;
        if (edited && !edited.has(`${quiz.slug}/${question.id}`)) continue;
        if (term && question.id !== term && !question.text.includes(folded))
          continue;
        found.push({ quiz, question });
      }
    }
    const pageRows = found.slice(page * PAGE, (page + 1) * PAGE);
    const items = await this.index.items(
      pageRows.map((r) => ({
        quizId: r.quiz.id,
        version: r.quiz.publishedVersion,
        index: r.question.index,
      })),
    );
    const rows: LiveRow[] = [];
    for (const { quiz, question } of pageRows) {
      const item = items.get(`${quiz.id}/${question.index}`);
      if (item)
        rows.push({
          quizId: quiz.id,
          quizTitle: quiz.title,
          slug: quiz.slug,
          format: quiz.format,
          drawCount: quiz.drawCount,
          item,
          index: question.index,
        });
    }

    const [edits, media] = await Promise.all([
      this.editsFor(rows.map((r) => ({ slug: r.slug, itemId: r.item.id }))),
      this.publishedMedia([
        ...new Set(
          rows.filter((r) => mediaIdsOf(r.item).length).map((r) => r.quizId),
        ),
      ]),
    ]);
    const pictures = await this.picturesFor(
      rows.map((r) => ({ item: r.item, media: media.get(r.quizId) })),
    );
    return {
      items: rows.map((r, i): QuestionView => {
        const edit = edits.get(`${r.slug}/${r.item.id}`);
        return {
          quizId: r.quizId,
          quizTitle: r.quizTitle,
          slug: r.slug,
          format: r.format,
          bank: r.drawCount != null,
          index: r.index,
          item: r.item,
          pictures: pictures[i],
          edit: edit ? this.editView(edit, r.item, media.get(r.quizId)) : null,
        };
      }),
      total: found.length,
    };
  }

  /** `slug/itemId` of every question an admin rewrote (a few hundred at most). */
  private async editedKeys(): Promise<Set<string>> {
    const rows = await this.prisma.catalogQuestionEdit.findMany({
      where: { removed: false },
      select: { slug: true, itemId: true },
    });
    return new Set(rows.map((r) => `${r.slug}/${r.itemId}`));
  }

  /** Questions taken out: a few hundred rows at most, filtered here. */
  private async searchRemoved(query: AdminQuestionSearchQuery, page: number) {
    let slug: string | undefined;
    if (query.quizId) {
      const quiz = await this.prisma.quiz.findUnique({
        where: { id: query.quizId },
        select: { tags: true },
      });
      slug = (quiz && catalogSlugOf(quiz.tags)) ?? undefined;
      if (!slug) return { items: [], total: 0 };
    }
    const rows = await this.prisma.catalogQuestionEdit.findMany({
      where: { removed: true, ...(slug && { slug }) },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      include: EDIT_INCLUDE,
    });
    const quizzes = await this.quizzesBySlug([
      ...new Set(rows.map((r) => r.slug)),
    ]);
    const term = searchTerm(query.q, 200);
    const folded = term && foldSearch(term);
    const levels = query.difficulty && contentDifficultiesFor(query.difficulty);
    const found = rows.filter((r) => {
      const quiz = quizzes.get(r.slug);
      const item = r.original as Partial<Item>;
      if (!quiz) return false;
      if (levels && !levels.includes(item.difficulty ?? quiz.difficulty))
        return false;
      return (
        !folded ||
        item.id === term ||
        foldSearch(itemText(item)).includes(folded)
      );
    });
    const pageRows = found.slice(page * PAGE, (page + 1) * PAGE);
    const pictures = await this.picturesFor(
      pageRows.map((r) => ({ item: r.original, media: undefined })),
    );
    return {
      items: pageRows.map((r, i): QuestionView => {
        const quiz = quizzes.get(r.slug)!;
        return {
          quizId: quiz.id,
          quizTitle: quiz.title,
          slug: r.slug,
          format: quiz.format,
          bank: quiz.drawCount != null,
          index: null,
          item: r.original as unknown as Item,
          pictures: pictures[i],
          edit: this.editView(r),
        };
      }),
      total: found.length,
    };
  }

  private async quizzesBySlug(slugs: string[]) {
    if (!slugs.length) return new Map<string, never>();
    const quizzes = await this.prisma.quiz.findMany({
      where: {
        tags: { hasSome: slugs.map((s) => `${CATALOG_TAG_PREFIX}${s}`) },
        status: { not: 'REMOVED' },
      },
      select: {
        id: true,
        title: true,
        format: true,
        drawCount: true,
        difficulty: true,
        tags: true,
      },
    });
    return new Map(quizzes.map((q) => [catalogSlugOf(q.tags)!, q]));
  }

  private async editsFor(keys: Array<{ slug: string; itemId: string }>) {
    const out = new Map<string, EditRow>();
    if (!keys.length) return out;
    const rows = await this.prisma.catalogQuestionEdit.findMany({
      where: { OR: keys.map((k) => ({ slug: k.slug, itemId: k.itemId })) },
      include: EDIT_INCLUDE,
    });
    for (const r of rows) out.set(`${r.slug}/${r.itemId}`, r);
    return out;
  }

  /** Each quiz's `media` list, from its published version. */
  private async publishedMedia(quizIds: string[]) {
    const out = new Map<string, Media>();
    if (!quizIds.length) return out;
    const rows = await this.prisma.$queryRaw<
      Array<{ quizId: string; media: Media | null }>
    >`
      SELECT q.id AS "quizId", v.doc->'media' AS media
      FROM "Quiz" q
      JOIN "QuizVersion" v ON v."quizId" = q.id AND v.version = q."publishedVersion"
      WHERE q.id = ANY(${quizIds})`;
    for (const r of rows) out.set(r.quizId, r.media ?? undefined);
    return out;
  }

  /**
   * The pictures each question names, with a link to show them. A `mediaId`
   * not in [media] is taken for an asset id, as a removed question keeps it.
   */
  private async picturesFor(
    list: Array<{ item: unknown; media: Media }>,
  ): Promise<PictureView[][]> {
    const named = list.map(({ item, media }) => {
      const assetOf = new Map((media ?? []).map((m) => [m.id, m.assetId]));
      return [...new Set(mediaIdsOf(item))].map((id) => ({
        id,
        assetId: assetOf.get(id) ?? id,
      }));
    });
    const assetIds = [...new Set(named.flat().map((p) => p.assetId))];
    if (!assetIds.length) return named.map(() => []);
    const assets = await this.prisma.mediaAsset.findMany({
      where: { id: { in: assetIds } },
      select: { id: true, s3Key: true, variants: true },
    });
    const urls = new Map<string, string | null>();
    for (const a of assets) {
      const variants = (a.variants ?? {}) as Record<string, string>;
      urls.set(
        a.id,
        (await this.media.urlFor(variants['800'] ?? a.s3Key)) || null,
      );
    }
    return named.map((pictures) =>
      pictures.map((p) => ({ ...p, url: urls.get(p.assetId) ?? null })),
    );
  }

  /** [shown]: the question players get now, beside an edit that should be it. */
  private editView(
    row: EditRow,
    shown?: Item,
    media?: Media,
  ): NonNullable<QuestionView['edit']> {
    return {
      removed: row.removed,
      reason: row.reason,
      policyKept: row.policyKept,
      original: row.original,
      editedAt: row.updatedAt,
      editedBy: row.editedBy,
      setAside:
        !row.removed &&
        !!shown &&
        stableJson(toStoredItem(shown, { media } as QuizDocument)) !==
          stableJson(row.item),
    };
  }

  // ─── Changes ──────────────────────────────────────────────────────

  edit(
    adminId: string,
    quizId: string,
    itemId: string,
    dto: { item: Record<string, unknown>; keep?: boolean; reason?: string },
  ) {
    return this.change(adminId, quizId, itemId, { kind: 'edit', ...dto });
  }

  remove(adminId: string, quizId: string, itemId: string, reason?: string) {
    return this.change(adminId, quizId, itemId, { kind: 'remove', reason });
  }

  restore(adminId: string, quizId: string, itemId: string) {
    return this.change(adminId, quizId, itemId, { kind: 'restore' });
  }

  private async catalogQuiz(quizId: string): Promise<CatalogQuiz> {
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: {
        id: true,
        title: true,
        format: true,
        drawCount: true,
        tags: true,
        status: true,
      },
    });
    if (!quiz || quiz.status === 'REMOVED')
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    const slug = catalogSlugOf(quiz.tags);
    if (!slug) throw new ConflictException(coded('NOT_CATALOG_QUIZ'));
    return { ...quiz, slug };
  }

  private async change(
    adminId: string,
    quizId: string,
    itemId: string,
    change: Change,
  ) {
    const quiz = await this.catalogQuiz(quizId);
    // A catalogue quiz whose folder left the files is retired with it.
    const file = this.files.entry(quiz.slug);
    if (!file) throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    const base =
      itemId.length <= MAX_ITEM_ID
        ? file.doc.items.find((i) => i.id === itemId)
        : undefined;
    if (!base) throw new NotFoundException(coded('QUESTION_NOT_FOUND'));
    const fileKept = this.files.kept(quiz.slug);
    const readersKept = fileKept[itemId]?.hits ?? [];
    const validate = (doc: unknown) =>
      this.schema.validate('quiz-document', doc);
    const invalid = (problems: string[]) =>
      new BadRequestException(
        coded('INVALID_DOCUMENT', undefined, {
          errors: problems.map((p) => p.replace(`${quiz.slug}: `, '')),
        }),
      );

    const done = await this.prisma.$transaction(async (tx) => {
      await lockCatalogSlug(tx, quiz.slug);
      const rows = await tx.catalogQuestionEdit.findMany({
        where: { slug: quiz.slug },
      });
      const current = rows.find((r) => r.itemId === itemId) ?? null;
      // The others as the seed would apply them: an edit the files have since
      // taken the words of is set aside there, and must not block this change.
      const cheapCheck = (e: CatalogEntry, kept: PolicyKept[string]) =>
        catalogProblems(e, this.files.root, validate, {
          kept,
          policyItems: [],
        });
      const seeded = chooseSeedEntry(
        file,
        rows.filter((r) => r.itemId !== itemId).map(asEdit),
        fileKept,
        cheapCheck,
      );
      if (seeded.problems.length) throw invalid(seeded.problems);
      const others = seeded.applied;

      let next: QuestionEdit | null = null;
      if (change.kind === 'remove') next = { itemId, removed: true };
      if (change.kind === 'edit') {
        const keptBefore = new Set([
          ...readersKept,
          ...(current && !current.removed ? current.policyKept : []),
        ]);
        const { item, signs } = this.editedItem(
          file,
          base,
          change.item,
          change.keep === true,
          keptBefore,
        );
        // Written back as the files have it: the change is undone.
        if (stableJson(item) !== stableJson(base))
          next = {
            itemId,
            removed: false,
            item: toStoredItem(item, file.doc),
            policyKept: signs.filter((k) => !readersKept.includes(k)),
          };
      }

      const edits = next ? [...others, next] : others;
      const { entry } = applyQuestionEdits(file, edits);
      const problems = catalogProblems(entry, this.files.root, validate, {
        kept: keptWithEdits(fileKept, edits),
        policyItems: next && !next.removed ? [itemId] : [],
      });
      if (problems.length) throw invalid(problems);

      let row: EditRow | null = null;
      if (next) {
        const data = {
          removed: next.removed,
          item:
            next.item === undefined
              ? Prisma.DbNull
              : (next.item as Prisma.InputJsonValue),
          original: toStoredItem(base, file.doc) as Prisma.InputJsonValue,
          policyKept: next.policyKept ?? [],
          reason:
            change.kind !== 'restore' ? change.reason?.trim() || null : null,
          editedById: adminId,
        };
        row = await tx.catalogQuestionEdit.upsert({
          where: { slug_itemId: { slug: quiz.slug, itemId } },
          create: { slug: quiz.slug, itemId, ...data },
          update: data,
          include: EDIT_INCLUDE,
        });
      } else if (current) {
        await tx.catalogQuestionEdit.delete({ where: { id: current.id } });
      }

      const published = await publishedCatalogDoc(tx, quiz.id);
      const version =
        stableJson(published) === stableJson(entry.doc)
          ? null
          : await publishCatalogVersion(
              tx,
              quiz.id,
              entry.doc,
              catalogDocFields(entry),
            );
      return { entry, row, version, before: current, next };
    }, CATALOG_TX);

    await this.audit.log({
      userId: adminId,
      action: `admin.question.${change.kind}`,
      resource: 'quiz',
      resourceId: quiz.id,
      metadata: {
        slug: quiz.slug,
        itemId,
        reason: change.kind !== 'restore' ? (change.reason ?? null) : null,
        version: done.version,
        before: done.before
          ? done.before.removed
            ? 'removed'
            : done.before.item
          : 'files',
        after: done.next
          ? done.next.removed
            ? 'removed'
            : done.next.item
          : 'files',
      },
    });
    return {
      question: await this.viewAfter(quiz, file, done.entry, base, done.row),
      publishedVersion: done.version,
    };
  }

  /**
   * The question as the admin wrote it, held to the content rules: what is
   * certain refuses it, an ayah is written as the mushaf writes it, and a
   * sign for a reader's judgement needs [keep] once.
   */
  private editedItem(
    file: CatalogEntry,
    base: Item,
    raw: Record<string, unknown>,
    keep: boolean,
    keptBefore: ReadonlySet<string>,
  ): { item: Item; signs: string[] } {
    const item = { ...raw, id: base.id } as unknown as Item;
    if (
      stableJson(mediaIdsOf(item).sort()) !==
      stableJson(mediaIdsOf(base).sort())
    )
      throw new BadRequestException(coded('QUESTION_PICTURES_FIXED'));
    const result = checkContent(
      {
        doc: { ...file.doc, items: [item] },
        quranic: isQuranicCategory(file.file.category, file.file.subcategory),
      },
      quranIndex(),
    );
    // Paths and messages point into the question, not the one-question document read.
    const place = (hit: PolicyHit) =>
      violationOf({
        ...hit,
        path: hit.path.replace(/^items\[0\]\.?/, ''),
        itemId: undefined,
      });
    const refused = [
      ...result.blocked,
      ...result.review.filter((h) => AYAH_FAULTS.includes(h.code)),
    ];
    if (refused.length)
      throw new BadRequestException(
        coded('CONTENT_POLICY', undefined, { errors: refused.map(place) }),
      );
    const signs = result.review.filter((h) => !AYAH_FAULTS.includes(h.code));
    const unread = signs.filter((h) => !keptBefore.has(policyKey(h)));
    if (unread.length && !keep)
      throw new BadRequestException(
        coded('CONTENT_NEEDS_READING', undefined, {
          errors: unread.map(place),
        }),
      );
    return {
      item: result.doc?.items[0] ?? item,
      signs: [...new Set(signs.map(policyKey))],
    };
  }

  private async viewAfter(
    quiz: CatalogQuiz,
    file: CatalogEntry,
    entry: CatalogEntry,
    base: Item,
    row: EditRow | null,
  ): Promise<QuestionView> {
    const index = entry.doc.items.findIndex((i) => i.id === base.id);
    const item = index >= 0 ? entry.doc.items[index] : base;
    const [pictures] = await this.picturesFor([
      { item, media: file.doc.media },
    ]);
    return {
      quizId: quiz.id,
      quizTitle: quiz.title,
      slug: quiz.slug,
      format: quiz.format,
      bank: quiz.drawCount != null,
      index: index >= 0 ? index : null,
      item,
      pictures,
      edit: row
        ? this.editView(row, index >= 0 ? item : undefined, entry.doc.media)
        : null,
    };
  }
}
