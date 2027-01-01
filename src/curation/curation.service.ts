import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PickType, Prisma, QuizStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AiService } from '../ai/ai.service';
import { PushService } from '../push/push.service';
import { runInBackground } from '../common/utils/run-in-background';
import { PageQuery, pageWindow } from '../common/pagination';
import {
  ApplyCuratorDto,
  AssignCuratorDto,
  AssignEditorDto,
  CreateReportDto,
  ModerateStatusDto,
  PickDto,
  ResolveReportDto,
} from './dto/curation.dto';
import { coded } from '../i18n';
import { CONTENT_RULES_PROMPT } from '../content-policy/content-policy';
import { ModerationService } from '../moderation/moderation.service';
import { RoomWatchService } from '../moderation/room-watch.service';
import { MailService } from '../mail/mail.service';
import { RedisService } from '../redis/redis.service';
import { BoardState } from '../match/board/board-state';
import { drawWord, sheetOf, sheetSvg } from '../boards/draw';

/** Report mails sent in an hour, whoever reports. */
export const REPORT_MAILS_PER_HOUR = 30;

interface Person {
  name: string | null;
  username: string | null;
}

const nameOf = (p?: Person | null) =>
  p?.name || (p?.username ? `@${p.username}` : null);

const STATUS_RANK: Record<QuizStatus, number> = {
  DRAFT: 0,
  REVIEW: 1,
  LAB: 2,
  CURATOR_PICK: 3,
  EDITOR_PICK: 4,
  FEATURED: 5,
  UNLISTED: -1,
  REMOVED: -2,
  PRIVATE: -1,
};
const PICK_STATUS: Record<PickType, QuizStatus> = {
  CURATOR: 'CURATOR_PICK',
  EDITOR: 'EDITOR_PICK',
  FEATURED: 'FEATURED',
};

const REPORT_SYSTEM = `You triage abuse reports on a trivia app. Output JSON only: {"likely":"valid"|"invalid"|"unsure","severity":"low"|"medium"|"high","note":"one line"}. Write the note in English; it is read by moderators.

${CONTENT_RULES_PROMPT}
A report that points at content breaking one of them is likely valid, with severity high.`;

@Injectable()
export class CurationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ai: AiService,
    private readonly push: PushService,
    private readonly moderation: ModerationService,
    private readonly watches: RoomWatchService,
    private readonly mail: MailService,
    private readonly redis: RedisService,
  ) {}

  // ─── Roles ────────────────────────────────────────────────────────

  async rolesOf(userId: string) {
    const [user, curator, editor] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { isAdmin: true, trustLevel: true },
      }),
      this.prisma.curatorAssignment.findMany({
        where: { userId },
        select: {
          subcategoryId: true,
          since: true,
          subcategory: {
            select: {
              slug: true,
              nameAr: true,
              nameEn: true,
              categoryId: true,
            },
          },
        },
      }),
      this.prisma.editorAssignment.findMany({
        where: { userId },
        select: {
          categoryId: true,
          since: true,
          category: { select: { slug: true, nameAr: true, nameEn: true } },
        },
      }),
    ]);
    return {
      isAdmin: user?.isAdmin ?? false,
      trustLevel: user?.trustLevel ?? 0,
      curatorOf: curator,
      editorOf: editor,
    };
  }

  private async quizForCuration(quizId: string) {
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: {
        id: true,
        title: true,
        status: true,
        categoryId: true,
        subcategoryId: true,
        authorId: true,
      },
    });
    if (!quiz || quiz.status === 'REMOVED')
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    return quiz;
  }

  private async assertMayPick(
    userId: string,
    type: PickType,
    quiz: { categoryId: string | null; subcategoryId: string | null },
  ) {
    const roles = await this.rolesOf(userId);
    if (roles.isAdmin) return roles;
    if (
      type === 'CURATOR' &&
      quiz.subcategoryId &&
      roles.curatorOf.some((c) => c.subcategoryId === quiz.subcategoryId)
    )
      return roles;
    if (
      type === 'EDITOR' &&
      quiz.categoryId &&
      roles.editorOf.some((e) => e.categoryId === quiz.categoryId)
    )
      return roles;
    if (
      type === 'FEATURED' &&
      quiz.categoryId &&
      roles.editorOf.some((e) => e.categoryId === quiz.categoryId)
    )
      return roles;
    throw new ForbiddenException(coded('NOT_CURATOR'));
  }

  // ─── Picks ────────────────────────────────────────────────────────

  async pick(userId: string, quizId: string, dto: PickDto) {
    const quiz = await this.quizForCuration(quizId);
    await this.assertMayPick(userId, dto.type, quiz);
    if (STATUS_RANK[quiz.status] < STATUS_RANK.LAB)
      throw new BadRequestException(coded('QUIZ_NOT_PICKABLE'));
    const target = PICK_STATUS[dto.type];
    const nextStatus =
      STATUS_RANK[target] > STATUS_RANK[quiz.status] ? target : quiz.status;
    const [pick] = await this.prisma.$transaction([
      this.prisma.pick.create({
        data: { quizId, type: dto.type, byUserId: userId, note: dto.note },
      }),
      this.prisma.quiz.update({
        where: { id: quizId },
        data: {
          status: nextStatus,
          ...(dto.type === 'FEATURED' && { featuredAt: new Date() }),
        },
      }),
    ]);
    runInBackground(
      this.audit.log({
        userId,
        action: `curation.pick.${dto.type.toLowerCase()}`,
        resource: 'quiz',
        resourceId: quizId,
      }),
      'audit.pick',
    );
    return { pick, status: nextStatus };
  }

  async unpick(userId: string, quizId: string, type: PickType) {
    if (!Object.hasOwn(PICK_STATUS, type))
      throw new BadRequestException(
        coded('VALIDATION', undefined, {
          details: [
            `type must be one of ${Object.keys(PICK_STATUS).join(', ')}`,
          ],
        }),
      );
    const quiz = await this.quizForCuration(quizId);
    await this.assertMayPick(userId, type, quiz);
    await this.prisma.pick.deleteMany({ where: { quizId, type } });
    const remaining = await this.prisma.pick.findMany({
      where: { quizId },
      select: { type: true },
    });
    const best = remaining.reduce<QuizStatus>(
      (acc, p) =>
        STATUS_RANK[PICK_STATUS[p.type]] > STATUS_RANK[acc]
          ? PICK_STATUS[p.type]
          : acc,
      'LAB',
    );
    await this.prisma.quiz.update({
      where: { id: quizId },
      data: { status: best, ...(type === 'FEATURED' && { featuredAt: null }) },
    });
    return { status: best };
  }

  /** Published quizzes awaiting a curator in my subcategories (or everything for admins). */
  async queue(
    userId: string,
    subcategoryId?: string,
    cursor?: string,
    limit = 20,
  ) {
    const roles = await this.rolesOf(userId);
    const subIds = roles.isAdmin
      ? undefined
      : roles.curatorOf.map((c) => c.subcategoryId);
    const catIds = roles.isAdmin
      ? undefined
      : roles.editorOf.map((e) => e.categoryId);
    if (!roles.isAdmin && !subIds?.length && !catIds?.length)
      throw new ForbiddenException(coded('NOT_CURATOR'));
    const where: Prisma.QuizWhereInput = {
      status: { in: ['LAB', 'CURATOR_PICK'] },
      ...(subcategoryId
        ? { subcategoryId }
        : roles.isAdmin
          ? {}
          : {
              OR: [
                { subcategoryId: { in: subIds } },
                { categoryId: { in: catIds } },
              ],
            }),
    };
    const rows = await this.prisma.quiz.findMany({
      where,
      orderBy: [{ publishedAt: 'desc' }, { id: 'asc' }],
      take: limit + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select: {
        id: true,
        title: true,
        format: true,
        lang: true,
        status: true,
        plays: true,
        avgScorePct: true,
        ratingSum: true,
        ratingCount: true,
        publishedAt: true,
        reviewNotes: true,
        author: { select: { id: true, name: true, username: true } },
        subcategory: { select: { slug: true, nameAr: true, nameEn: true } },
      },
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      items: page,
      nextCursor: hasMore ? page[page.length - 1].id : null,
    };
  }

  // ─── Moderation and assignments (admin) ───────────────────────────

  async moderate(adminId: string, quizId: string, dto: ModerateStatusDto) {
    const quiz = await this.quizForCuration(quizId);
    // Back to private is for a player's quiz the curators never picked.
    if (
      dto.status === 'PRIVATE' &&
      quiz.status !== 'REVIEW' &&
      quiz.status !== 'LAB'
    )
      throw new BadRequestException(coded('QUIZ_CURATED'));
    await this.prisma.quiz.update({
      where: { id: quizId },
      data: {
        status: dto.status,
        ...(dto.status === 'REMOVED' && { removedAt: new Date() }),
      },
    });
    runInBackground(
      this.audit.log({
        userId: adminId,
        action: 'curation.moderate',
        resource: 'quiz',
        resourceId: quizId,
        metadata: { status: dto.status, reason: dto.reason },
      }),
      'audit.moderate',
    );
    if (quiz.status === 'REVIEW')
      runInBackground(
        this.tellAuthor(quiz.authorId, quizId, quiz.title, dto),
        'push.moderate',
      );
    return { status: dto.status };
  }

  /**
   * Tells the author of a quiz that waited for review what the admins
   * decided, when the decision was made outside `moderate` (the admin editor).
   */
  async announceDecision(quizId: string, dto: ModerateStatusDto) {
    const quiz = await this.quizForCuration(quizId);
    runInBackground(
      this.tellAuthor(quiz.authorId, quizId, quiz.title, dto),
      'push.moderate',
    );
  }

  /** The admins' decision on a quiz that waited for them. */
  private async tellAuthor(
    authorId: string,
    quizId: string,
    title: string,
    dto: ModerateStatusDto,
  ) {
    const approved = dto.status === 'LAB';
    const reason = dto.reason?.trim();
    await this.push.send(authorId, {
      kind: approved ? 'quiz_approved' : 'quiz_declined',
      vars: { title },
      ...(!approved && reason && { bodyOverride: reason }),
      data: {
        quizId,
        status: dto.status,
        ...(!approved && reason && { reason }),
      },
    });
  }

  private async assertUser(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) throw new NotFoundException(coded('USER_NOT_FOUND'));
  }

  async assignCurator(adminId: string, dto: AssignCuratorDto) {
    await this.assertUser(dto.userId);
    const sub = await this.prisma.subcategory.findUnique({
      where: { id: dto.subcategoryId },
      select: { id: true },
    });
    if (!sub) throw new NotFoundException(coded('SUBCATEGORY_NOT_FOUND'));
    const row = await this.prisma.curatorAssignment.upsert({
      where: { subcategoryId: dto.subcategoryId },
      update: { userId: dto.userId, since: new Date() },
      create: { userId: dto.userId, subcategoryId: dto.subcategoryId },
    });
    await this.prisma.user.updateMany({
      where: { id: dto.userId, trustLevel: { lt: 2 } },
      data: { trustLevel: 2 },
    });
    runInBackground(
      this.audit.log({
        userId: adminId,
        action: 'curation.assign_curator',
        resource: 'subcategory',
        resourceId: dto.subcategoryId,
        metadata: { curator: dto.userId },
      }),
      'audit.assign',
    );
    return row;
  }

  async removeCurator(subcategoryId: string) {
    await this.prisma.curatorAssignment.deleteMany({
      where: { subcategoryId },
    });
    return { removed: true };
  }

  async assignEditor(adminId: string, dto: AssignEditorDto) {
    await this.assertUser(dto.userId);
    const category = await this.prisma.category.findUnique({
      where: { id: dto.categoryId },
      select: { id: true },
    });
    if (!category) throw new NotFoundException(coded('CATEGORY_NOT_FOUND'));
    const row = await this.prisma.editorAssignment.upsert({
      where: {
        userId_categoryId: { userId: dto.userId, categoryId: dto.categoryId },
      },
      update: {},
      create: { userId: dto.userId, categoryId: dto.categoryId },
    });
    await this.prisma.user.updateMany({
      where: { id: dto.userId, trustLevel: { lt: 3 } },
      data: { trustLevel: 3 },
    });
    runInBackground(
      this.audit.log({
        userId: adminId,
        action: 'curation.assign_editor',
        resource: 'category',
        resourceId: dto.categoryId,
        metadata: { editor: dto.userId },
      }),
      'audit.assign',
    );
    return row;
  }

  async removeEditor(userId: string, categoryId: string) {
    await this.prisma.editorAssignment.deleteMany({
      where: { userId, categoryId },
    });
    return { removed: true };
  }

  async apply(userId: string, dto: ApplyCuratorDto) {
    const sub = await this.prisma.subcategory.findUnique({
      where: { id: dto.subcategoryId },
      select: { id: true, curators: { select: { userId: true } } },
    });
    if (!sub) throw new NotFoundException(coded('SUBCATEGORY_NOT_FOUND'));
    await this.audit.log({
      userId,
      action: 'curation.apply',
      resource: 'subcategory',
      resourceId: dto.subcategoryId,
      metadata: { note: dto.note, open: sub.curators.length === 0 },
    });
    return { received: true, open: sub.curators.length === 0 };
  }

  async applications(q: PageQuery = {}) {
    const where: Prisma.AuditLogWhereInput = { action: 'curation.apply' };
    const { page, pageSize, skip, take } = pageWindow(q, 50);
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take,
        select: {
          id: true,
          userId: true,
          resourceId: true,
          metadata: true,
          createdAt: true,
          user: { select: { name: true, username: true, email: true } },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return { items, total, page, pageSize };
  }

  // ─── Reports ──────────────────────────────────────────────────────

  async report(userId: string, dto: CreateReportDto) {
    const isRoom = dto.targetType === 'ROOM';
    if (isRoom) {
      const room = await this.prisma.room.findUnique({
        where: { id: dto.targetId },
        select: { id: true },
      });
      if (!room) throw new NotFoundException(coded('ROOM_NOT_FOUND'));
    }
    const evidence = dto.drawing ? await this.drawingOf(userId, dto) : null;
    // Whoever reads the report sees what it is of, whatever page it is read on.
    const details = evidence
      ? [`«${evidence.word.ar}» (drawing)`, dto.details]
          .filter(Boolean)
          .join('\n')
      : dto.details;
    const existing = await this.prisma.report.findFirst({
      where: {
        // A room is reported again once its last report no longer opens it.
        ...(isRoom && RoomWatchService.openingReports()),
        reporterId: userId,
        targetType: dto.targetType,
        targetId: dto.targetId,
        status: 'OPEN',
        // Another drawing of the same player is another report.
        ...(evidence && {
          evidence: { path: ['key'], equals: evidence.key },
        }),
      },
      select: { id: true },
    });
    if (existing) return { id: existing.id, duplicate: true };
    const report = await this.prisma.report.create({
      data: {
        reporterId: userId,
        targetType: dto.targetType,
        targetId: dto.targetId,
        reason: dto.reason,
        details,
        ...(evidence && { evidence }),
      },
    });
    if (dto.targetType === 'QUIZ' && this.ai.isAvailable()) {
      runInBackground(this.triageReport(report.id), 'report.triage');
    }
    runInBackground(
      this.mailReport(userId, { ...dto, details }),
      'report.mail',
    );
    return { id: report.id, duplicate: false };
  }

  /**
   * A drawing of «ارسم وخمّن», kept with the report: it is gone from the match
   * a few hours later. Only somebody who was in the match may send it, and only
   * against the player who drew it.
   */
  private async drawingOf(userId: string, dto: CreateReportDto) {
    const { matchId, round } = dto.drawing!;
    const boards = new BoardState(this.redis.client);
    const [info, mine] = await Promise.all([
      boards.drawing(matchId, round),
      this.prisma.matchPlayer.findFirst({
        where: { matchId, userId },
        select: { id: true },
      }),
    ]);
    if (
      !info ||
      !mine ||
      dto.targetType !== 'USER' ||
      info.drawer !== dto.targetId
    )
      throw new NotFoundException(coded('MATCH_NOT_FOUND'));
    const word = drawWord(info.word);
    return {
      kind: 'drawing',
      key: `${matchId}:${round}`,
      matchId,
      round,
      word: { ar: word?.ar ?? info.word, en: word?.en ?? info.word },
      svg: sheetSvg(sheetOf(await boards.ink(matchId, round))),
    };
  }

  /** Tells the team by mail, up to a number an hour that a flood of reports cannot pass. */
  private async mailReport(userId: string, dto: CreateReportDto) {
    const key = `report:mails:${Math.floor(Date.now() / 3_600_000)}`;
    const sent = await this.redis.client.incr(key);
    if (sent === 1) await this.redis.client.expire(key, 3_600);
    if (sent > REPORT_MAILS_PER_HOUR) return;
    const [reporter, targets] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, username: true },
      }),
      this.reportTargets([dto]),
    ]);
    const target = targets.get(`${dto.targetType}:${dto.targetId}`) as
      | { title?: string | null; body?: string; user?: Person | null }
      | undefined;
    const who = nameOf(target?.user);
    const what = target?.title ?? target?.body ?? null;
    await this.mail.sendReportNotificationEmail({
      targetType: dto.targetType,
      target: [what, who].filter(Boolean).join(' · ') || null,
      reason: dto.reason,
      details: dto.details,
      reporter: nameOf(reporter),
    });
  }

  private async triageReport(reportId: string) {
    const report = await this.prisma.report.findUnique({
      where: { id: reportId },
    });
    if (!report) return;
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: report.targetId },
      select: {
        title: true,
        description: true,
        versions: {
          where: { publishedAt: { not: null } },
          orderBy: { version: 'desc' },
          take: 1,
          select: { doc: true },
        },
      },
    });
    if (!quiz) return;
    const { data } = await this.ai.generateJson<Record<string, unknown>>({
      system: REPORT_SYSTEM,
      purpose: 'report_triage',
      user: `Reason: ${report.reason}\nDetails: ${report.details ?? ''}\nQuiz: ${quiz.title}\n${JSON.stringify(quiz.versions[0]?.doc ?? {}).slice(0, 20_000)}`,
      tier: 'light',
      maxTokens: 300,
      temperature: 0,
    });
    await this.prisma.report.update({
      where: { id: reportId },
      data: { aiVerdict: data as Prisma.InputJsonValue },
    });
  }

  async reports(
    status: 'OPEN' | 'ACTIONED' | 'DISMISSED' = 'OPEN',
    q: PageQuery = {},
  ) {
    const { page, pageSize, skip, take } = pageWindow(q, 50);
    const [rows, total] = await Promise.all([
      this.prisma.report.findMany({
        where: { status },
        // The id breaks ties, or rows of one timestamp may land on two pages or none.
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take,
        include: {
          reporter: { select: { id: true, name: true, username: true } },
        },
      }),
      this.prisma.report.count({ where: { status } }),
    ]);
    const targets = await this.reportTargets(rows);
    return {
      items: rows.map((r) => ({
        ...r,
        target: targets.get(`${r.targetType}:${r.targetId}`) ?? null,
      })),
      total,
      page,
      pageSize,
    };
  }

  /** What each report points at, so moderators read a title rather than an id. */
  private async reportTargets(
    reports: Array<{ targetType: string; targetId: string }>,
  ) {
    const ids = (type: string) =>
      reports.filter((r) => r.targetType === type).map((r) => r.targetId);
    const person = { select: { id: true, name: true, username: true } };
    const [quizzes, comments, users, rooms] = await Promise.all([
      ids('QUIZ').length
        ? this.prisma.quiz.findMany({
            where: { id: { in: ids('QUIZ') } },
            select: { id: true, title: true, status: true, author: person },
          })
        : [],
      ids('COMMENT').length
        ? this.prisma.comment.findMany({
            where: { id: { in: ids('COMMENT') } },
            select: { id: true, body: true, deletedAt: true, user: person },
          })
        : [],
      ids('USER').length
        ? this.prisma.user.findMany({
            where: { id: { in: ids('USER') } },
            select: { id: true, name: true, username: true },
          })
        : [],
      ids('ROOM').length
        ? this.prisma.room.findMany({
            where: { id: { in: ids('ROOM') } },
            select: {
              id: true,
              code: true,
              visibility: true,
              title: true,
              status: true,
              host: person,
            },
          })
        : [],
    ]);
    const out = new Map<string, Record<string, unknown>>();
    for (const q of quizzes)
      out.set(`QUIZ:${q.id}`, {
        title: q.title,
        status: q.status,
        user: q.author,
      });
    for (const c of comments)
      out.set(`COMMENT:${c.id}`, {
        body: c.body,
        status: c.deletedAt ? 'DELETED' : null,
        user: c.user,
      });
    for (const u of users) out.set(`USER:${u.id}`, { user: u });
    for (const r of rooms)
      out.set(`ROOM:${r.id}`, {
        // A private room's code lets its holder in: the team is not shown it.
        title: r.title ?? (r.visibility === 'PRIVATE' ? null : r.code),
        status: r.status,
        user: r.host,
      });
    return out;
  }

  async resolve(adminId: string, reportId: string, dto: ResolveReportDto) {
    const report = await this.prisma.report.findUnique({
      where: { id: reportId },
    });
    if (!report) throw new NotFoundException(coded('REPORT_NOT_FOUND'));
    switch (dto.action) {
      case 'unlist':
      case 'remove':
        if (report.targetType === 'QUIZ') {
          await this.prisma.quiz.updateMany({
            where: { id: report.targetId },
            data: {
              status: dto.action === 'remove' ? 'REMOVED' : 'UNLISTED',
              ...(dto.action === 'remove' && { removedAt: new Date() }),
            },
          });
        }
        break;
      case 'delete_comment':
        if (report.targetType === 'COMMENT')
          await this.prisma.comment.updateMany({
            where: { id: report.targetId },
            data: { deletedAt: new Date() },
          });
        break;
      case 'ban_user':
      case 'warn_user': {
        const targetUser = await this.reportedUser(report);
        if (!targetUser) break;
        const reason = dto.note ?? report.reason;
        if (dto.action === 'ban_user')
          await this.moderation.ban(adminId, targetUser, { reason }, 'admin');
        else
          await this.moderation.warn(adminId, targetUser, { reason }, 'admin');
        break;
      }
      default:
        break;
    }
    const updated = await this.prisma.report.update({
      where: { id: reportId },
      data: {
        status: dto.action === 'dismiss' ? 'DISMISSED' : 'ACTIONED',
        resolvedById: adminId,
        resolvedAt: new Date(),
      },
    });
    if (report.targetType === 'ROOM')
      await this.watches.endClosed([report.targetId]);
    runInBackground(
      this.audit.log({
        userId: adminId,
        action: `report.${dto.action}`,
        resource: report.targetType.toLowerCase(),
        resourceId: report.targetId,
        metadata: { reportId, note: dto.note },
      }),
      'audit.report',
    );
    return updated;
  }

  /** The player a report is about: the user, or the author of the quiz or comment. */
  private async reportedUser(report: {
    targetType: string;
    targetId: string;
  }): Promise<string | undefined> {
    switch (report.targetType) {
      case 'USER':
        return report.targetId;
      case 'QUIZ':
        return (
          await this.prisma.quiz.findUnique({
            where: { id: report.targetId },
            select: { authorId: true },
          })
        )?.authorId;
      case 'COMMENT':
        return (
          await this.prisma.comment.findUnique({
            where: { id: report.targetId },
            select: { userId: true },
          })
        )?.userId;
      default:
        return undefined;
    }
  }
}
