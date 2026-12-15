import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type Difficulty, type QuizFormat } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../audit/audit.service';
import { JsonSchemaService } from '../../common/schema/json-schema.service';
import { coded } from '../../i18n';
import {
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
  addedMediaId,
  applyQuestionEdits,
  chooseSeedEntry,
  editOfRow,
  fromStoredItem,
  keptWithEdits,
  mediaIdsOf,
  newQuestionIds,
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
import { LAMMA_USERNAME } from '../../pack/pack.constants';
import {
  FORMAT_INPUTS,
  type Item,
  type QuizDocument,
} from '../../quiz/quiz-document';
import { emptyDocument } from '../../quiz/quiz.service';
import { catalogSlugOf } from './admin-quiz.service';
import { CatalogFiles } from './catalog-files';
import type { AdminQuestionTransferDto } from './dto/admin-question.dto';

type Tx = Prisma.TransactionClient;
type MediaRef = NonNullable<QuizDocument['media']>[number];

/**
 * The formats whose questions stand alone. In the others a question is a
 * part of the quiz's picture, map, grid, pool or order, and means nothing
 * outside it.
 */
export const TRANSFERABLE_FORMATS: QuizFormat[] = [
  'CLASSIC',
  'MULTIPLE_CHOICE',
  'SLIDESHOW',
  'PICTURE_BOX',
];

const PACK_SELECT = {
  id: true,
  title: true,
  format: true,
  status: true,
  tags: true,
  difficulty: true,
  drawCount: true,
  draftVersion: true,
  publishedVersion: true,
  author: { select: { username: true } },
} satisfies Prisma.QuizSelect;

type PackRow = Prisma.QuizGetPayload<{ select: typeof PACK_SELECT }>;

/** One of Lamma's own packs: a catalogue quiz (`slug`) or a pack made as «لمّة». */
interface Pack extends PackRow {
  slug: string | null;
}

/** A question on its way from one pack to another. */
interface Carried {
  from: { quizId: string; itemId: string };
  /** As `toStoredItem` writes it: its pictures named by asset id. */
  item: Record<string, unknown>;
  /** What each of those assets is, under its asset id. */
  media: MediaRef[];
  /** Its level, or its pack's: a question bank asks for one on every question. */
  level: Difficulty;
  /** The content-rule signs a reader let stand on it where it came from. */
  kept: string[];
}

interface AddOptions {
  adminId: string;
  keep: boolean;
  reason: string | null;
}

/** One pack inside the transaction: read once, changed in memory, written by `commit`. */
interface Side {
  pack: Pack;
  carry(itemId: string): Carried | null;
  /** Puts the questions in and returns the ids they got, in order. */
  add(carried: Carried[], opts: AddOptions): Promise<string[]>;
  remove(itemIds: string[], opts: AddOptions): void;
  /** Writes the change; the version published, or null when it waits in the draft. */
  commit(): Promise<number | null>;
}

export interface TransferredPack {
  quizId: string;
  title: string;
  catalogSlug: string | null;
  /** The version published by this change; null when nothing was published. */
  publishedVersion: number | null;
  /** The change waits in the pack's draft: publish it from the editor. */
  draft: boolean;
}

export interface TransferResult {
  mode: 'copy' | 'move';
  to: TransferredPack;
  /** The packs a move took questions out of; empty for a copy. */
  from: TransferredPack[];
  questions: Array<{
    from: { quizId: string; itemId: string };
    /** The id the question has in the pack it went to. */
    itemId: string;
  }>;
}

/**
 * Questions put from one of Lamma's packs into another, as a copy or a
 * move. A catalogue quiz changes as it does for an edit: each added question
 * is a `CatalogQuestionEdit` row the seed applies again on every start, and
 * the next version is published at once. A pack made as «لمّة» changes
 * through its draft, which its editor publishes. Everything happens in one
 * transaction: a question never leaves a pack without arriving in the other.
 */
@Injectable()
export class AdminQuestionTransferService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly schema: JsonSchemaService,
    private readonly files: CatalogFiles,
  ) {}

  async transfer(
    adminId: string,
    dto: AdminQuestionTransferDto,
  ): Promise<TransferResult> {
    const move = dto.mode === 'move';
    const wanted = [
      ...new Map(
        dto.questions.map((q) => [`${q.quizId}/${q.itemId}`, q]),
      ).values(),
    ];
    const to = await this.pack(dto.toQuizId);
    const sourceIds = [...new Set(wanted.map((q) => q.quizId))];
    if (sourceIds.includes(to.id))
      throw new BadRequestException(coded('QUESTION_SAME_PACK'));
    const sources: Pack[] = [];
    for (const id of sourceIds) sources.push(await this.pack(id));
    for (const pack of [to, ...sources])
      if (!TRANSFERABLE_FORMATS.includes(pack.format))
        throw new BadRequestException(
          coded('QUESTION_FORMAT_FIXED', { format: pack.format }),
        );
    const opts: AddOptions = {
      adminId,
      keep: dto.keep === true,
      reason: dto.reason?.trim() || null,
    };

    const done = await this.prisma.$transaction(async (tx) => {
      // Always in the same order, so two transfers never wait on each other.
      const slugs = [to, ...sources]
        .map((p) => p.slug)
        .filter((s): s is string => s !== null)
        .sort();
      for (const slug of slugs) await lockCatalogSlug(tx, slug);
      const drafts = new Map<string, Pack>();
      for (const pack of [to, ...sources]
        .filter((p) => p.slug === null)
        .sort((a, b) => a.id.localeCompare(b.id)))
        drafts.set(pack.id, await this.lockDraft(tx, pack));
      const live = (pack: Pack) => drafts.get(pack.id) ?? pack;

      const dest = await this.open(tx, live(to));
      const from = new Map<string, Side>();
      for (const pack of sources)
        from.set(pack.id, await this.open(tx, live(pack)));

      const carried: Carried[] = [];
      const missing: string[] = [];
      for (const q of wanted) {
        const found = from.get(q.quizId)!.carry(q.itemId);
        if (found) carried.push(found);
        else missing.push(q.itemId);
      }
      if (missing.length)
        throw new NotFoundException(
          coded('QUESTION_NOT_FOUND', undefined, { details: missing }),
        );
      for (const c of carried) {
        const input = (c.item.input as Item['input'] | undefined)?.kind;
        if (!input || !FORMAT_INPUTS[to.format].includes(input))
          throw new BadRequestException(
            coded(
              'QUESTION_INPUT_NOT_ALLOWED',
              { input: String(input), format: to.format },
              { details: [c.from.itemId] },
            ),
          );
      }

      const ids = await dest.add(carried, opts);
      if (move)
        for (const [quizId, side] of from)
          side.remove(
            carried
              .filter((c) => c.from.quizId === quizId)
              .map((c) => c.from.itemId),
            opts,
          );

      const toVersion = await dest.commit();
      const fromVersions = new Map<string, number | null>();
      if (move)
        for (const [quizId, side] of from)
          fromVersions.set(quizId, await side.commit());
      return { ids, toVersion, fromVersions };
    }, CATALOG_TX);

    const view = (pack: Pack, version: number | null): TransferredPack => ({
      quizId: pack.id,
      title: pack.title,
      catalogSlug: pack.slug,
      publishedVersion: version,
      draft: pack.slug === null,
    });
    const result: TransferResult = {
      mode: dto.mode,
      to: view(to, done.toVersion),
      from: move
        ? sources.map((p) => view(p, done.fromVersions.get(p.id) ?? null))
        : [],
      questions: wanted.map((q, i) => ({
        from: { quizId: q.quizId, itemId: q.itemId },
        itemId: done.ids[i],
      })),
    };
    await this.audit.log({
      userId: adminId,
      action: `admin.question.${dto.mode}`,
      resource: 'quiz',
      resourceId: to.id,
      metadata: {
        to: to.slug ?? to.id,
        version: done.toVersion,
        reason: opts.reason,
        from: result.from.map((p) => ({
          quiz: p.catalogSlug ?? p.quizId,
          version: p.publishedVersion,
        })),
        questions: result.questions.map((q) => ({
          quizId: q.from.quizId,
          itemId: q.from.itemId,
          as: q.itemId,
        })),
      },
    });
    return result;
  }

  /** A pack questions may be put into or taken from: Lamma's own, and not removed. */
  private async pack(quizId: string): Promise<Pack> {
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: PACK_SELECT,
    });
    if (!quiz || quiz.status === 'REMOVED')
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    const slug = catalogSlugOf(quiz.tags);
    if (!slug && quiz.author.username !== LAMMA_USERNAME)
      throw new ConflictException(coded('NOT_LAMMA_PACK'));
    return { ...quiz, slug };
  }

  private open(tx: Tx, pack: Pack): Promise<Side> {
    return pack.slug === null
      ? this.openDraft(tx, pack)
      : this.openCatalog(tx, pack, pack.slug);
  }

  private invalid(pack: Pack, problems: string[]) {
    return new BadRequestException(
      coded('INVALID_DOCUMENT', undefined, {
        errors: problems.map(
          (p) =>
            `${pack.title}: ${pack.slug ? p.replace(`${pack.slug}: `, '') : p}`,
        ),
      }),
    );
  }

  // ─── A catalogue quiz: the files with the admins' rows over them ───

  private async openCatalog(tx: Tx, pack: Pack, slug: string): Promise<Side> {
    // A catalogue quiz whose folder left the files is retired with it.
    const file = this.files.entry(slug);
    if (!file) throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    const fileKept = this.files.kept(slug);
    const validate = (doc: unknown) =>
      this.schema.validate('quiz-document', doc);
    const rows = await tx.catalogQuestionEdit.findMany({ where: { slug } });
    // The rows as the seed would apply them: one the files have since
    // overtaken is set aside there, and must not block this change.
    const seeded = chooseSeedEntry(
      file,
      rows.map(editOfRow),
      fileKept,
      (e: CatalogEntry, kept: PolicyKept[string]) =>
        catalogProblems(e, this.files.root, validate, {
          kept,
          policyItems: [],
        }),
    );
    if (seeded.problems.length) throw this.invalid(pack, seeded.problems);
    const before = seeded.entry;
    let edits: QuestionEdit[] = seeded.applied;
    const bank = file.file.drawCount != null;
    const quranic = isQuranicCategory(
      file.file.category,
      file.file.subcategory,
    );
    const addedIds: string[] = [];
    const writes: Array<() => Promise<unknown>> = [];

    return {
      pack,
      carry: (itemId) => {
        const item = before.doc.items.find((i) => i.id === itemId);
        if (!item) return null;
        const row = rows.find((r) => r.itemId === itemId);
        return {
          from: { quizId: pack.id, itemId },
          item: toStoredItem(item, before.doc) as Record<string, unknown>,
          media: refsOf(item, before.doc),
          level: item.difficulty ?? pack.difficulty,
          kept: [
            ...(fileKept[itemId]?.hits ?? []),
            ...(row && !row.removed ? row.policyKept : []),
          ],
        };
      },
      add: async (carried, opts) => {
        const assets = await this.imageAssets(
          tx,
          carried.flatMap((c) => c.media.map((m) => m.assetId)),
        );
        const ids = newQuestionIds(
          carried.length,
          new Set([
            ...file.doc.items.map((i) => i.id),
            ...rows.map((r) => r.itemId),
          ]),
        );
        const problems: string[] = [];
        const refused: PolicyHit[] = [];
        const unread: PolicyHit[] = [];
        carried.forEach((c, i) => {
          for (const m of c.media)
            if (!assets.has(m.assetId))
              problems.push(
                `question ${c.from.itemId}: a catalogue quiz shows ready pictures only`,
              );
          const item = { ...c.item, id: ids[i] } as unknown as Item;
          if (bank && !item.difficulty) item.difficulty = c.level;
          const read = checkContent(
            { doc: { ...file.doc, items: [item] }, quranic },
            quranIndex(),
          );
          // Paths and messages point into the question, named as the admin chose it.
          const place = (hit: PolicyHit): PolicyHit => ({
            ...hit,
            path: hit.path.replace(/^items\[0\]\.?/, ''),
            itemId: c.from.itemId,
          });
          refused.push(
            ...read.blocked.map(place),
            ...read.review
              .filter((h) => AYAH_FAULTS.includes(h.code))
              .map(place),
          );
          const signs = read.review.filter(
            (h) => !AYAH_FAULTS.includes(h.code),
          );
          unread.push(
            ...signs.filter((h) => !c.kept.includes(policyKey(h))).map(place),
          );
          const stored = (read.doc?.items[0] ?? item) as unknown;
          edits = [
            ...edits,
            {
              itemId: ids[i],
              removed: false,
              added: true,
              item: stored,
              policyKept: [...new Set(signs.map(policyKey))],
            },
          ];
          addedIds.push(ids[i]);
          writes.push(() =>
            tx.catalogQuestionEdit.create({
              data: {
                slug,
                itemId: ids[i],
                added: true,
                item: stored as Prisma.InputJsonValue,
                original: stored as Prisma.InputJsonValue,
                policyKept: [...new Set(signs.map(policyKey))],
                sourceQuizId: c.from.quizId,
                sourceItemId: c.from.itemId,
                reason: opts.reason,
                editedById: opts.adminId,
              },
            }),
          );
        });
        if (problems.length) throw this.invalid(pack, problems);
        if (refused.length)
          throw new BadRequestException(
            coded('CONTENT_POLICY', undefined, {
              errors: refused.map(violationOf),
            }),
          );
        if (unread.length && !opts.keep)
          throw new BadRequestException(
            coded('CONTENT_NEEDS_READING', undefined, {
              errors: unread.map(violationOf),
            }),
          );
        return ids;
      },
      remove: (itemIds, opts) => {
        for (const itemId of itemIds) {
          const row = rows.find((r) => r.itemId === itemId);
          edits = edits.filter((e) => e.itemId !== itemId);
          // A question that was added here is only its row: it goes with it.
          if (row?.added) {
            writes.push(() =>
              tx.catalogQuestionEdit.delete({ where: { id: row.id } }),
            );
            continue;
          }
          const base = file.doc.items.find((i) => i.id === itemId)!;
          edits = [...edits, { itemId, removed: true }];
          const data = {
            removed: true,
            added: false,
            item: Prisma.DbNull,
            original: toStoredItem(base, file.doc) as Prisma.InputJsonValue,
            policyKept: [],
            reason: opts.reason,
            editedById: opts.adminId,
          };
          writes.push(() =>
            tx.catalogQuestionEdit.upsert({
              where: { slug_itemId: { slug, itemId } },
              create: { slug, itemId, ...data },
              update: data,
            }),
          );
        }
      },
      commit: async () => {
        const { entry } = applyQuestionEdits(file, edits);
        const problems = catalogProblems(entry, this.files.root, validate, {
          kept: keptWithEdits(fileKept, edits),
          policyItems: addedIds,
        });
        if (problems.length) throw this.invalid(pack, problems);
        for (const write of writes) await write();
        const published = await publishedCatalogDoc(tx, pack.id);
        return stableJson(published) === stableJson(entry.doc)
          ? null
          : publishCatalogVersion(
              tx,
              pack.id,
              entry.doc,
              catalogDocFields(entry),
            );
      },
    };
  }

  /** The assets among [ids] that are ready pictures. */
  private async imageAssets(tx: Tx, ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await tx.mediaAsset.findMany({
      where: { id: { in: [...new Set(ids)] }, kind: 'IMAGE', status: 'READY' },
      select: { id: true },
    });
    return new Set(rows.map((r) => r.id));
  }

  // ─── A pack made as «لمّة»: its draft ──────────────────────────────

  /**
   * Holds the pack's row to the end of the transaction and reads which
   * version is its draft now: two transfers into one draft follow each
   * other, and a publish in between cannot leave this one writing into the
   * version it froze.
   */
  private async lockDraft(tx: Tx, pack: Pack): Promise<Pack> {
    const [row] = await tx.$queryRaw<
      Array<{ status: string; draftVersion: number; publishedVersion: number }>
    >`SELECT "status"::text AS "status", "draftVersion", "publishedVersion" FROM "Quiz" WHERE "id" = ${pack.id} FOR UPDATE`;
    if (!row || row.status === 'REMOVED')
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    return {
      ...pack,
      draftVersion: row.draftVersion,
      publishedVersion: row.publishedVersion,
    };
  }

  private async openDraft(tx: Tx, pack: Pack): Promise<Side> {
    const version = await tx.quizVersion.findUnique({
      where: {
        quizId_version: { quizId: pack.id, version: pack.draftVersion },
      },
      select: { doc: true },
    });
    const stored = (version?.doc ??
      emptyDocument(pack.format)) as unknown as QuizDocument;
    const doc: QuizDocument = {
      ...stored,
      settings: { ...stored.settings },
      items: [...(stored.items ?? [])],
      ...(stored.media && { media: [...stored.media] }),
    };
    let added = false;
    let changed = false;

    return {
      pack,
      carry: (itemId) => {
        const item = doc.items.find((i) => i.id === itemId);
        if (!item) return null;
        return {
          from: { quizId: pack.id, itemId },
          item: toStoredItem(item, doc) as Record<string, unknown>,
          media: refsOf(item, doc),
          level: item.difficulty ?? pack.difficulty,
          kept: [],
        };
      },
      add: (carried) => {
        const ids = newQuestionIds(
          carried.length,
          new Set(doc.items.map((i) => i.id)),
        );
        const problems: string[] = [];
        carried.forEach((c, i) => {
          for (const ref of c.media) {
            const media = (doc.media ??= []);
            if (media.some((m) => m.assetId === ref.assetId)) continue;
            let id = addedMediaId(ref.assetId);
            while (media.some((m) => m.id === id)) id = `${id}x`;
            media.push({ ...ref, id });
          }
          const item = fromStoredItem(c.item, doc);
          if (!item) {
            problems.push(
              `question ${c.from.itemId}: one of its pictures is not in its pack's media`,
            );
            return;
          }
          doc.items.push({ ...item, id: ids[i] });
          // The format allows this input (checked before); the pack now asks it.
          if (!doc.settings.allowedInputs.includes(item.input.kind))
            doc.settings.allowedInputs = [
              ...doc.settings.allowedInputs,
              item.input.kind,
            ];
        });
        if (problems.length) throw this.invalid(pack, problems);
        added = changed = true;
        return Promise.resolve(ids);
      },
      remove: (itemIds) => {
        const gone = new Set(itemIds);
        const named = new Set(
          mediaIdsOf(doc.items.filter((i) => gone.has(i.id))),
        );
        doc.items = doc.items.filter((i) => !gone.has(i.id));
        // Only the pictures the questions took with them: one uploaded and
        // not yet placed stays in the draft.
        const shown = new Set(mediaIdsOf(doc.items));
        if (doc.media) {
          doc.media = doc.media.filter(
            (m) => !named.has(m.id) || shown.has(m.id),
          );
          if (!doc.media.length) delete doc.media;
        }
        changed = true;
      },
      commit: async () => {
        if (!changed) return null;
        if (added) {
          const errors = this.schema.validate('quiz-document', doc);
          if (errors.length) throw this.invalid(pack, errors);
        }
        const json = doc as unknown as Prisma.InputJsonValue;
        await tx.quizVersion.upsert({
          where: {
            quizId_version: { quizId: pack.id, version: pack.draftVersion },
          },
          update: { doc: json, itemCount: doc.items.length },
          create: {
            quizId: pack.id,
            version: pack.draftVersion,
            doc: json,
            itemCount: doc.items.length,
          },
        });
        await tx.quiz.update({
          where: { id: pack.id },
          data: {
            updatedAt: new Date(),
            ...(pack.publishedVersion === 0 && {
              itemCount: doc.items.length,
            }),
          },
        });
        return null;
      },
    };
  }
}

/** The pictures [item] names in [doc], each under its asset id. */
function refsOf(item: Item, doc: QuizDocument): MediaRef[] {
  const byId = new Map((doc.media ?? []).map((m) => [m.id, m]));
  const out = new Map<string, MediaRef>();
  for (const id of mediaIdsOf(item)) {
    const ref = byId.get(id);
    if (ref) out.set(ref.assetId, { ...ref, id: ref.assetId });
  }
  return [...out.values()];
}
