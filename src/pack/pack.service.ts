import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import { CRON_LOCK, PrismaService } from '../prisma/prisma.service';
import { coded } from '../i18n';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { AiService } from '../ai/ai.service';
import { QueueService } from '../queue/queue.service';
import { QUEUES } from '../queue/queue.constants';
import { AuditService } from '../audit/audit.service';
import { CurationService } from '../curation/curation.service';
import { CATEGORY_REF_SELECT } from '../quiz/quiz-card';
import { PackLimitsService } from './pack-limits.service';
import { PackGeneratorService, themeTitle } from './pack-generator.service';
import {
  AdminPacksQuery,
  PackFeedbackDto,
  RequestPackDto,
} from './dto/pack.dto';
import { pageWindow } from '../common/pagination';
import {
  LAMMA_AI_USERNAME,
  PACK_AUTO_REMOVE_REPORTS,
  PACK_MAX_ITEMS,
  PACK_PENDING_TIMEOUT_MS,
} from './pack.constants';

const PACK_QUIZ_CARD = {
  id: true,
  title: true,
  description: true,
  lang: true,
  format: true,
  categoryId: true,
  subcategoryId: true,
  tags: true,
  difficulty: true,
  status: true,
  publishedVersion: true,
  itemCount: true,
  drawCount: true,
  estimatedSeconds: true,
  coverMediaId: true,
  isAiGenerated: true,
  isPremium: true,
  plays: true,
  avgScorePct: true,
  ratingSum: true,
  ratingCount: true,
  author: { select: { id: true, name: true, username: true, avatarUrl: true } },
  category: { select: CATEGORY_REF_SELECT },
} satisfies Prisma.QuizSelect;

const PACK_INCLUDE = {
  category: { select: { id: true, slug: true, nameAr: true, nameEn: true } },
  subcategory: { select: { id: true, slug: true, nameAr: true, nameEn: true } },
  items: {
    orderBy: { order: 'asc' },
    include: { quiz: { select: PACK_QUIZ_CARD } },
  },
} satisfies Prisma.AiPackInclude;

type PackRow = Prisma.AiPackGetPayload<{ include: typeof PACK_INCLUDE }>;

const FALLBACK_TITLE = { ar: 'باقة لمّة', en: 'Lamma pack' };

@Injectable()
export class PackService {
  private readonly logger = new Logger(PackService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    private readonly ai: AiService,
    private readonly queues: QueueService,
    private readonly audit: AuditService,
    private readonly curation: CurationService,
    private readonly limits: PackLimitsService,
    private readonly generator: PackGeneratorService,
  ) {}

  private assertOn() {
    if (!this.flags.isExplicitlyEnabled('ai_packs'))
      throw new ForbiddenException(coded('AI_PACKS_OFF'));
  }

  /**
   * Builds a rules pack right away, or creates a PENDING pack and queues the
   * AI build. Guests, used-up quotas and an unavailable model all get the rules
   * pack; only the flag is a hard refusal.
   */
  async request(userId: string, dto: RequestPackDto) {
    this.assertOn();
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isGuest: true, isAdmin: true, trustLevel: true, locale: true },
    });
    if (!user) throw new ForbiddenException(coded('FORBIDDEN'));
    const lang = dto.lang ?? user.locale;
    if (dto.categoryId) {
      const cat = await this.prisma.category.findUnique({
        where: { id: dto.categoryId },
        select: { id: true },
      });
      if (!cat) throw new BadRequestException(coded('CATEGORY_NOT_FOUND'));
    }
    const pending = await this.prisma.aiPack.findFirst({
      where: {
        userId,
        status: 'PENDING',
        createdAt: { gt: new Date(Date.now() - PACK_PENDING_TIMEOUT_MS) },
      },
      select: { id: true },
    });
    if (pending || !(await this.limits.acquireInflight(userId)))
      throw new ConflictException(coded('AI_PACK_PENDING'));

    let generator: 'AI' | 'RULES' = 'RULES';
    let degradedReason: string | null = null;
    let quotaReserved = false;
    try {
      if (user.isGuest) degradedReason = 'guest';
      else if (!this.ai.isAvailable()) degradedReason = 'ai_unavailable';
      else if (!(await this.limits.reserveUserQuota(userId, user)))
        degradedReason = 'quota';
      else {
        generator = 'AI';
        quotaReserved = true;
      }
      const seed = randomBytes(8).toString('hex');
      const expiresAt = new Date(
        Date.now() + this.limits.ttlDays * 24 * 3600 * 1000,
      );
      const prep = await this.generator.prepare(
        userId,
        lang,
        dto.categoryId,
        seed,
        generator === 'AI' ? undefined : PACK_MAX_ITEMS,
      );
      if (!prep) {
        if (quotaReserved)
          await this.limits.refundUserQuota(userId, new Date());
        const failed = await this.prisma.aiPack.create({
          data: {
            userId,
            lang,
            status: 'FAILED',
            generator: 'RULES',
            title: lang === 'en' ? FALLBACK_TITLE.en : FALLBACK_TITLE.ar,
            seed,
            failReason: 'no_content',
            expiresAt,
          },
          include: PACK_INCLUDE,
        });
        return this.view(failed);
      }
      const base = {
        userId,
        lang,
        generator,
        title: themeTitle(prep.theme, lang),
        categoryId: prep.theme.categoryId,
        subcategoryId: prep.theme.subcategoryId,
        difficulty: dto.difficulty ?? null,
        seed,
        expiresAt,
        degradedReason,
      };
      if (generator === 'RULES') {
        const pack = await this.prisma.aiPack.create({
          data: {
            ...base,
            status: 'READY',
            items: {
              create: prep.picks.map((p, i) => ({
                quizId: p.quizId,
                order: i,
                source: p.source,
              })),
            },
          },
          include: PACK_INCLUDE,
        });
        await this.audit.log({
          userId,
          action: 'ai.pack_generated',
          resource: 'ai_pack',
          resourceId: pack.id,
          metadata: {
            generator: 'RULES',
            theme: prep.theme.slug,
            items: prep.picks.length,
            degradedReason,
          },
        });
        return this.view(pack);
      }
      const pack = await this.prisma.aiPack.create({
        data: { ...base, status: 'PENDING' },
        include: PACK_INCLUDE,
      });
      try {
        await this.queues.add(
          QUEUES.AI_PACK,
          'generate',
          { packId: pack.id },
          { jobId: `pack-${pack.id}`, attempts: 1 },
        );
      } catch (err) {
        this.logger.error(`pack ${pack.id} enqueue: ${(err as Error).message}`);
        await this.prisma.aiPack.update({
          where: { id: pack.id },
          data: { status: 'FAILED', failReason: 'enqueue_failed' },
        });
        await this.limits.refundUserQuota(userId, pack.createdAt);
        throw err;
      }
      // The worker releases the in-flight lock when the job ends.
      return this.view({ ...pack, items: [] });
    } finally {
      const stillPending = await this.prisma.aiPack.count({
        where: {
          userId,
          status: 'PENDING',
          createdAt: { gt: new Date(Date.now() - PACK_PENDING_TIMEOUT_MS) },
        },
      });
      if (!stillPending) await this.limits.releaseInflight(userId);
    }
  }

  async get(userId: string, id: string) {
    const pack = await this.prisma.aiPack.findUnique({
      where: { id },
      include: PACK_INCLUDE,
    });
    if (!pack || pack.userId !== userId)
      throw new NotFoundException(coded('PACK_NOT_FOUND'));
    return this.view(pack);
  }

  async mine(userId: string, cursor?: string, limit = 20) {
    const rows = await this.prisma.aiPack.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      include: PACK_INCLUDE,
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      items: page.map((p) => this.view(p)),
      nextCursor: hasMore ? page[page.length - 1].id : null,
    };
  }

  /**
   * A thumbs-down on a generated quiz for a wrong answer or offensive content
   * opens a report through the normal moderation path; three open reports pull
   * the quiz. Human creators' quizzes are never auto-removed from here.
   */
  async feedback(userId: string, id: string, dto: PackFeedbackDto) {
    const pack = await this.prisma.aiPack.findUnique({
      where: { id },
      select: { id: true, userId: true, items: { select: { quizId: true } } },
    });
    if (!pack || pack.userId !== userId)
      throw new NotFoundException(coded('PACK_NOT_FOUND'));
    if (!dto.quizId) {
      await this.prisma.aiPack.update({
        where: { id },
        data: { reaction: dto.reaction },
      });
      return { ok: true, reported: false };
    }
    if (!pack.items.some((i) => i.quizId === dto.quizId))
      throw new BadRequestException(coded('QUIZ_NOT_IN_PACK'));
    await this.prisma.aiPackItem.update({
      where: { packId_quizId: { packId: id, quizId: dto.quizId } },
      data: { reaction: dto.reaction, reason: dto.reason ?? null },
    });
    let reported = false;
    if (
      dto.reaction === 'down' &&
      (dto.reason === 'wrong_answer' || dto.reason === 'offensive')
    ) {
      const quiz = await this.prisma.quiz.findUnique({
        where: { id: dto.quizId },
        select: {
          id: true,
          status: true,
          author: { select: { username: true } },
        },
      });
      if (quiz && quiz.author.username === LAMMA_AI_USERNAME) {
        await this.curation.report(userId, {
          targetType: 'QUIZ',
          targetId: quiz.id,
          reason: dto.reason,
          details: `AI pack ${id}`,
        });
        reported = true;
        const open = await this.prisma.report.count({
          where: { targetType: 'QUIZ', targetId: quiz.id, status: 'OPEN' },
        });
        if (open >= PACK_AUTO_REMOVE_REPORTS && quiz.status !== 'REMOVED') {
          await this.prisma.quiz.update({
            where: { id: quiz.id },
            data: { status: 'REMOVED', removedAt: new Date() },
          });
          await this.audit.log({
            userId,
            action: 'ai.pack_quiz_removed',
            resource: 'quiz',
            resourceId: quiz.id,
            metadata: { packId: id, openReports: open },
          });
        }
      }
    }
    return { ok: true, reported };
  }

  // ─── Admin ────────────────────────────────────────────────────────

  async adminList(q: AdminPacksQuery = {}) {
    const where: Prisma.AiPackWhereInput = q.status ? { status: q.status } : {};
    const { page, pageSize, skip, take } = pageWindow(q, 30);
    const [rows, total] = await Promise.all([
      this.prisma.aiPack.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
        include: {
          ...PACK_INCLUDE,
          user: { select: { id: true, name: true, username: true } },
        },
      }),
      this.prisma.aiPack.count({ where }),
    ]);
    const generatedIds = rows
      .map((p) => p.generatedQuizId)
      .filter((x): x is string => !!x);
    const notes = generatedIds.length
      ? await this.prisma.quiz.findMany({
          where: { id: { in: generatedIds } },
          select: { id: true, reviewNotes: true, status: true },
        })
      : [];
    const byId = new Map(notes.map((n) => [n.id, n]));
    return {
      items: rows.map((p) => ({
        ...this.view(p),
        user: p.user,
        usage: p.usage,
        generatedQuiz: p.generatedQuizId
          ? (byId.get(p.generatedQuizId) ?? null)
          : null,
      })),
      total,
      page,
      pageSize,
    };
  }

  async adminRetract(adminId: string, id: string) {
    const pack = await this.prisma.aiPack.findUnique({
      where: { id },
      select: { id: true, generatedQuizId: true, status: true },
    });
    if (!pack) throw new NotFoundException(coded('PACK_NOT_FOUND'));
    await this.prisma.$transaction([
      ...(pack.generatedQuizId
        ? [
            this.prisma.quiz.update({
              where: { id: pack.generatedQuizId },
              data: { status: 'REMOVED', removedAt: new Date() },
            }),
          ]
        : []),
      this.prisma.aiPack.update({
        where: { id },
        data: { status: 'EXPIRED' },
      }),
    ]);
    await this.audit.log({
      userId: adminId,
      action: 'ai.pack_retracted',
      resource: 'ai_pack',
      resourceId: id,
      metadata: { generatedQuizId: pack.generatedQuizId },
    });
    return { ok: true };
  }

  // ─── Housekeeping ─────────────────────────────────────────────────

  /** Stuck PENDING packs become FAILED (quota refunded); old READY packs expire. */
  @Cron('20 * * * *')
  async sweep(): Promise<void> {
    await this.prisma.withAdvisoryLock(
      CRON_LOCK.NAMESPACE,
      CRON_LOCK.AI_PACK_SWEEP,
      async () => {
        const stale = await this.prisma.aiPack.findMany({
          where: {
            status: 'PENDING',
            createdAt: { lt: new Date(Date.now() - PACK_PENDING_TIMEOUT_MS) },
          },
          select: { id: true, userId: true, createdAt: true, generator: true },
        });
        for (const p of stale) {
          await this.prisma.aiPack.update({
            where: { id: p.id },
            data: { status: 'FAILED', failReason: 'timeout' },
          });
          if (p.generator === 'AI')
            await this.limits.refundUserQuota(p.userId, p.createdAt);
          await this.limits.releaseInflight(p.userId);
        }
        const expired = await this.prisma.aiPack.updateMany({
          where: { status: 'READY', expiresAt: { lt: new Date() } },
          data: { status: 'EXPIRED' },
        });
        if (stale.length || expired.count)
          this.logger.log(
            `pack sweep: ${stale.length} timed out, ${expired.count} expired`,
          );
      },
    );
  }

  // ─── Shape ────────────────────────────────────────────────────────

  private view(p: PackRow) {
    const items = p.items
      .filter((i) => i.quiz.status !== 'REMOVED')
      .map((i) => ({
        order: i.order,
        source: i.source,
        played: !!i.playedAt,
        playedAt: i.playedAt,
        reaction: i.reaction,
        quiz: i.quiz,
      }));
    return {
      id: p.id,
      status: p.status,
      generator: p.generator,
      lang: p.lang,
      title: p.title,
      description: p.description,
      theme: { category: p.category, subcategory: p.subcategory },
      difficulty: p.difficulty,
      items,
      progress: {
        played: items.filter((i) => i.played).length,
        total: items.length,
      },
      reaction: p.reaction,
      degradedReason: p.degradedReason,
      failReason: p.failReason,
      expiresAt: p.expiresAt,
      createdAt: p.createdAt,
    };
  }
}
