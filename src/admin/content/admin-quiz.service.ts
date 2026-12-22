import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PickType, Prisma, QuizStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../audit/audit.service';
import { QuizService } from '../../quiz/quiz.service';
import { CurationService } from '../../curation/curation.service';
import { CreateQuizDto, UpdateDraftDto } from '../../quiz/dto/quiz.dto';
import {
  CATALOG_TAG_PREFIX,
  PARTY_TAG,
  partyPackProblems,
} from '../../catalog/catalog';
import {
  HOUSE_USERNAMES,
  LAMMA_AI_USERNAME,
  LAMMA_USERNAME,
} from '../../pack/pack.constants';
import { coded } from '../../i18n';
import { pageWindow } from '../../common/pagination';
import { HouseAuthorService } from '../house-author.service';
import type {
  AdminPublishStatus,
  AdminQuizListQuery,
  QuizSource,
} from './dto/admin-quiz.dto';

const PAGE = 30;

const utcDay = (d: Date) => d.toISOString().slice(0, 10);

const ROW_SELECT = {
  id: true,
  title: true,
  format: true,
  status: true,
  lang: true,
  difficulty: true,
  tags: true,
  itemCount: true,
  drawCount: true,
  plays: true,
  coverMediaId: true,
  isPremium: true,
  publishedVersion: true,
  draftVersion: true,
  updatedAt: true,
  createdAt: true,
  author: { select: { id: true, name: true, username: true } },
} satisfies Prisma.QuizSelect;

type Row = Prisma.QuizGetPayload<{ select: typeof ROW_SELECT }>;

const PICK_FOR: Partial<Record<AdminPublishStatus, PickType>> = {
  CURATOR_PICK: 'CURATOR',
  EDITOR_PICK: 'EDITOR',
  FEATURED: 'FEATURED',
};

export function catalogSlugOf(tags: string[]): string | null {
  const tag = tags.find((t) => t.startsWith(CATALOG_TAG_PREFIX));
  return tag ? tag.slice(CATALOG_TAG_PREFIX.length) : null;
}

export function sourceOf(row: {
  tags: string[];
  author: { username: string | null };
}): QuizSource {
  if (catalogSlugOf(row.tags)) return 'catalog';
  if (row.author.username === LAMMA_USERNAME) return 'house';
  if (row.author.username === LAMMA_AI_USERNAME) return 'ai';
  return 'community';
}

/**
 * Every quiz as admins manage it, and the packs they make as «لمّة». The
 * launch catalogue is read-only here: the seed republishes its files on
 * every start, so an edit made here would be overwritten.
 */
@Injectable()
export class AdminQuizService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly quizzes: QuizService,
    private readonly curation: CurationService,
    private readonly audit: AuditService,
    private readonly house: HouseAuthorService,
  ) {}

  async list(q: AdminQuizListQuery) {
    const and: Prisma.QuizWhereInput[] = [];
    if (q.status?.length) and.push({ status: { in: q.status } });
    if (q.format?.length) and.push({ format: { in: q.format } });
    if (q.lang) and.push({ lang: q.lang });
    if (q.categoryId) and.push({ categoryId: q.categoryId });
    if (q.authorId) and.push({ authorId: q.authorId });
    if (q.premium !== undefined) and.push({ isPremium: q.premium });
    if (q.q?.trim())
      and.push({ title: { contains: q.q.trim(), mode: 'insensitive' } });
    if (q.source) and.push(await this.sourceFilter(q.source));

    const orderBy: Prisma.QuizOrderByWithRelationInput[] =
      q.sort === 'plays'
        ? [{ plays: 'desc' }, { id: 'asc' }]
        : q.sort === 'updated'
          ? [{ updatedAt: 'desc' }, { id: 'asc' }]
          : [{ createdAt: 'desc' }, { id: 'asc' }];

    const where: Prisma.QuizWhereInput = and.length ? { AND: and } : {};
    const { page, pageSize, skip, take } = pageWindow(q, PAGE);
    const [rows, total] = await Promise.all([
      this.prisma.quiz.findMany({
        where,
        orderBy,
        skip,
        take,
        select: ROW_SELECT,
      }),
      this.prisma.quiz.count({ where }),
    ]);
    return {
      items: rows.map((r) => this.row(r)),
      total,
      page,
      pageSize,
    };
  }

  private row(r: Row) {
    return { ...r, source: sourceOf(r), catalogSlug: catalogSlugOf(r.tags) };
  }

  /** The catalogue is a few dozen quizzes, told apart by a `catalog:<slug>` tag. */
  private async catalogIds(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Quiz"
      WHERE EXISTS (SELECT 1 FROM unnest("tags") AS t WHERE t LIKE ${`${CATALOG_TAG_PREFIX}%`})`;
    return rows.map((r) => r.id);
  }

  private async sourceFilter(
    source: QuizSource,
  ): Promise<Prisma.QuizWhereInput> {
    switch (source) {
      case 'catalog':
        return { id: { in: await this.catalogIds() } };
      case 'house':
        return {
          author: { username: LAMMA_USERNAME },
          id: { notIn: await this.catalogIds() },
        };
      case 'ai':
        return { author: { username: LAMMA_AI_USERNAME } };
      case 'community':
        // NOT IN drops a NULL username, and most players never pick one.
        return {
          author: {
            OR: [{ username: null }, { username: { notIn: HOUSE_USERNAMES } }],
          },
        };
    }
  }

  async detail(quizId: string) {
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: {
        ...ROW_SELECT,
        description: true,
        categoryId: true,
        subcategoryId: true,
        reviewNotes: true,
        ratingSum: true,
        ratingCount: true,
        featuredAt: true,
        removedAt: true,
        isAiGenerated: true,
        defaultModeId: true,
        picks: {
          orderBy: { createdAt: 'desc' },
          select: {
            type: true,
            createdAt: true,
            byUser: { select: { id: true, name: true, username: true } },
          },
        },
        versions: {
          orderBy: { version: 'desc' },
          select: { version: true, publishedAt: true, itemCount: true },
        },
      },
    });
    if (!quiz) throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    const [openReports, published] = await Promise.all([
      this.prisma.report.count({
        where: { targetType: 'QUIZ', targetId: quizId, status: 'OPEN' },
      }),
      quiz.publishedVersion
        ? this.prisma.quizVersion.findUnique({
            where: {
              quizId_version: { quizId, version: quiz.publishedVersion },
            },
            select: { doc: true },
          })
        : null,
    ]);
    const { picks, ...rest } = quiz;
    return {
      ...rest,
      source: sourceOf(rest),
      catalogSlug: catalogSlugOf(rest.tags),
      picks: picks.map((p) => ({
        type: p.type,
        createdAt: p.createdAt,
        user: p.byUser,
      })),
      openReports,
      doc: published?.doc ?? null,
      readOnly: catalogSlugOf(rest.tags) !== null,
    };
  }

  /**
   * Marks a pack premium, or opens it again. Any quiz takes the mark, the
   * catalogue's too: the seed never writes it. The Daily quiz stays open to
   * everyone, so a pack that is today's or a coming day's is refused.
   */
  async setPremium(adminId: string, quizId: string, premium: boolean) {
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: { id: true, status: true, isPremium: true },
    });
    if (!quiz || quiz.status === 'REMOVED')
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    if (premium) {
      const dose = await this.prisma.dailyDose.findFirst({
        where: {
          quizId,
          date: { gte: new Date(`${utcDay(new Date())}T00:00:00Z`) },
        },
        orderBy: { date: 'asc' },
        select: { date: true },
      });
      if (dose)
        throw new ConflictException(
          coded('QUIZ_IS_DAILY', { day: utcDay(dose.date) }),
        );
    }
    if (quiz.isPremium !== premium) {
      await this.prisma.quiz.update({
        where: { id: quizId },
        data: { isPremium: premium },
      });
      await this.audit.log({
        userId: adminId,
        action: 'admin.quiz.premium',
        resource: 'quiz',
        resourceId: quizId,
        metadata: { premium },
      });
    }
    return { id: quizId, isPremium: premium };
  }

  // ─── House packs and drafts ───────────────────────────────────────

  async create(adminId: string, dto: CreateQuizDto) {
    const houseId = await this.house.id();
    const quiz = await this.quizzes.createDraft(houseId, dto, {
      asAdmin: true,
    });
    await this.audit.log({
      userId: adminId,
      action: 'admin.quiz.create',
      resource: 'quiz',
      resourceId: quiz.id,
      metadata: { title: dto.title, format: dto.format },
    });
    return this.draft(quiz.id);
  }

  private async load(quizId: string) {
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: {
        id: true,
        authorId: true,
        tags: true,
        status: true,
        format: true,
      },
    });
    if (!quiz || quiz.status === 'REMOVED')
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    return quiz;
  }

  private async editableByAdmin(quizId: string) {
    const quiz = await this.load(quizId);
    const slug = catalogSlugOf(quiz.tags);
    if (slug)
      throw new ConflictException(coded('CATALOG_QUIZ_READONLY', { slug }));
    return quiz;
  }

  async draft(quizId: string) {
    const quiz = await this.load(quizId);
    const draft = await this.quizzes.getDraft(quiz.authorId, quizId);
    const slug = catalogSlugOf(quiz.tags);
    const tags = draft.tags ?? [];
    return {
      ...draft,
      partyProblems: tags.includes(PARTY_TAG)
        ? partyPackProblems(quiz.format, draft.doc, draft.difficulty)
        : [],
      readOnly: slug !== null,
      catalogSlug: slug,
    };
  }

  async saveDraft(
    adminId: string,
    quizId: string,
    dto: UpdateDraftDto & { coverMediaId?: string | null },
  ) {
    const quiz = await this.editableByAdmin(quizId);
    const { coverMediaId, ...draft } = dto;
    if (coverMediaId !== undefined) await this.setCover(quizId, coverMediaId);
    await this.quizzes.updateDraft(quiz.authorId, quizId, draft);
    await this.audit.log({
      userId: adminId,
      action: 'admin.quiz.save',
      resource: 'quiz',
      resourceId: quizId,
    });
    return this.draft(quizId);
  }

  /** A cover is a ready picture; players see it on the quiz card. */
  private async setCover(quizId: string, assetId: string | null) {
    if (assetId) {
      const asset = await this.prisma.mediaAsset.findUnique({
        where: { id: assetId },
        select: { kind: true, status: true },
      });
      if (!asset || asset.kind !== 'IMAGE' || asset.status !== 'READY')
        throw new BadRequestException(coded('MEDIA_NOT_READY'));
    }
    await this.prisma.quiz.update({
      where: { id: quizId },
      data: { coverMediaId: assetId },
    });
  }

  async publish(adminId: string, quizId: string, status: AdminPublishStatus) {
    await this.editableByAdmin(quizId);
    const pick = PICK_FOR[status];
    const base: Extract<QuizStatus, 'LAB' | 'UNLISTED' | 'PRIVATE'> = pick
      ? 'LAB'
      : (status as 'LAB' | 'UNLISTED' | 'PRIVATE');
    const result = await this.quizzes.publishAsAdmin(quizId, base);
    let final: QuizStatus = result.status;
    if (pick) {
      const has = await this.prisma.pick.count({
        where: { quizId, type: pick },
      });
      final = has
        ? final
        : (await this.curation.pick(adminId, quizId, { type: pick })).status;
    }
    // A player's pack that waited for the admins: tell them what was decided.
    if (result.previousStatus === 'REVIEW')
      await this.curation.announceDecision(quizId, {
        status: base === 'PRIVATE' ? 'PRIVATE' : 'LAB',
      });
    await this.audit.log({
      userId: adminId,
      action: 'admin.quiz.publish',
      resource: 'quiz',
      resourceId: quizId,
      metadata: { status: final, version: result.publishedVersion },
    });
    return {
      id: quizId,
      status: final,
      publishedVersion: result.publishedVersion,
    };
  }

  async version(quizId: string, version: number) {
    const quiz = await this.load(quizId);
    const row = await this.quizzes.version(quiz.authorId, quizId, version);
    return { version: row.version, doc: row.doc, publishedAt: row.publishedAt };
  }

  async restore(adminId: string, quizId: string, version: number) {
    const quiz = await this.editableByAdmin(quizId);
    await this.quizzes.restoreVersion(quiz.authorId, quizId, version);
    await this.audit.log({
      userId: adminId,
      action: 'admin.quiz.restore',
      resource: 'quiz',
      resourceId: quizId,
      metadata: { version },
    });
    return this.draft(quizId);
  }

  async addPick(adminId: string, quizId: string, type: PickType) {
    const existing = await this.prisma.pick.count({ where: { quizId, type } });
    if (existing) {
      const quiz = await this.load(quizId);
      return { status: quiz.status };
    }
    const { status } = await this.curation.pick(adminId, quizId, { type });
    return { status };
  }

  removePick(adminId: string, quizId: string, type: PickType) {
    return this.curation.unpick(adminId, quizId, type);
  }
}
