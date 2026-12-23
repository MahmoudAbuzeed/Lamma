import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { AuditService } from '../../audit/audit.service';
import { AuthService, sessionsRevokedKey } from '../../auth/auth.service';
import { CommunityService } from '../../community/community.service';
import { RoomService } from '../../room/room.service';
import { HOUSE_USERNAMES } from '../../pack/pack.constants';
import { coded } from '../../i18n';
import { STAFF_SIGNUP_SOURCE } from '../staff/staff.constants';
import { pageWindow } from '../../common/pagination';
import type {
  AdminCommentsQuery,
  DailyRangeQuery,
  MissionsQuery,
  RoomsQuery,
  SubscriptionsQuery,
} from './dto/admin-ops.dto';

const PAGE = 30;
/** Matches the refresh token's life, as a sign-out everywhere does. */
const REVOKE_TTL_SECONDS = 45 * 24 * 3600;
const SYSTEM_DOMAIN = '@system.invalid';

const utcDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The admin tools beyond quizzes: account actions, comments, the daily quiz,
 * badges and missions, subscriptions and live rooms.
 */
@Injectable()
export class AdminOpsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    private readonly community: CommunityService,
    private readonly rooms: RoomService,
  ) {}

  // ─── Accounts ─────────────────────────────────────────────────────

  async revokeSessions(adminId: string, userId: string) {
    await this.existingUser(userId);
    await this.redis.client.set(
      sessionsRevokedKey(userId),
      String(Date.now()),
      'EX',
      REVOKE_TTL_SECONDS,
    );
    await this.audit.log({
      userId: adminId,
      action: 'admin.revoke_sessions',
      resource: 'user',
      resourceId: userId,
    });
    return { revoked: true };
  }

  /**
   * The deletion the app offers its players, run for them (a support or store
   * request). Admins and Lamma's own accounts are never deleted here.
   */
  async deleteUser(adminId: string, userId: string, reason: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        isAdmin: true,
        isGuest: true,
        username: true,
        signupSource: true,
      },
    });
    if (!user) throw new NotFoundException(coded('USER_NOT_FOUND'));
    const protectedAccount =
      user.isAdmin ||
      user.signupSource === STAFF_SIGNUP_SOURCE ||
      user.email.endsWith(SYSTEM_DOMAIN) ||
      (user.username !== null && HOUSE_USERNAMES.includes(user.username));
    if (protectedAccount)
      throw new ForbiddenException(coded('ACCOUNT_PROTECTED'));
    await this.audit.log({
      userId: adminId,
      action: 'admin.delete_user',
      resource: 'user',
      resourceId: userId,
      metadata: { reason, guest: user.isGuest },
    });
    return this.auth.deleteAccount(userId);
  }

  private async existingUser(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) throw new NotFoundException(coded('USER_NOT_FOUND'));
    return user;
  }

  // ─── Comments ─────────────────────────────────────────────────────

  async comments(q: AdminCommentsQuery) {
    const where: Prisma.CommentWhereInput = {
      ...(q.quizId && { quizId: q.quizId }),
      ...(q.userId && { userId: q.userId }),
      ...(q.q?.trim() && {
        body: { contains: q.q.trim(), mode: 'insensitive' },
      }),
      ...(q.deleted !== 'true' && { deletedAt: null }),
    };
    const { page, pageSize, skip, take } = pageWindow(q, PAGE);
    const [items, total] = await Promise.all([
      this.prisma.comment.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take,
        select: {
          id: true,
          body: true,
          parentId: true,
          createdAt: true,
          deletedAt: true,
          user: { select: { id: true, name: true, username: true } },
          quiz: { select: { id: true, title: true, lang: true } },
        },
      }),
      this.prisma.comment.count({ where }),
    ]);
    return { items, total, page, pageSize };
  }

  async deleteComment(adminId: string, commentId: string) {
    const out = await this.community.deleteComment(adminId, true, commentId);
    await this.audit.log({
      userId: adminId,
      action: 'admin.delete_comment',
      resource: 'comment',
      resourceId: commentId,
    });
    return out;
  }

  // ─── Curators and editors ─────────────────────────────────────────

  async assignments() {
    const person = { select: { id: true, name: true, username: true } };
    const [curators, editors] = await Promise.all([
      this.prisma.curatorAssignment.findMany({
        orderBy: { since: 'desc' },
        select: {
          id: true,
          since: true,
          user: person,
          subcategory: {
            select: {
              id: true,
              slug: true,
              nameAr: true,
              nameEn: true,
              category: { select: { id: true, nameAr: true, nameEn: true } },
            },
          },
        },
      }),
      this.prisma.editorAssignment.findMany({
        orderBy: { since: 'desc' },
        select: {
          id: true,
          since: true,
          user: person,
          category: {
            select: { id: true, slug: true, nameAr: true, nameEn: true },
          },
        },
      }),
    ]);
    return { curators, editors };
  }

  // ─── Audit ────────────────────────────────────────────────────────

  async auditActions(): Promise<string[]> {
    const rows = await this.prisma.auditLog.groupBy({
      by: ['action'],
      orderBy: { action: 'asc' },
      take: 500,
    });
    return rows.map((r) => r.action);
  }

  // ─── The daily quiz ───────────────────────────────────────────────

  async daily(q: DailyRangeQuery) {
    const today = utcDay(new Date());
    const from = q.from ?? today;
    const to =
      q.to ?? utcDay(new Date(Date.parse(`${from}T00:00:00Z`) + 13 * 864e5));
    const rows = await this.prisma.dailyDose.findMany({
      where: {
        date: {
          gte: new Date(`${from}T00:00:00Z`),
          lte: new Date(`${to}T00:00:00Z`),
        },
      },
      orderBy: [{ date: 'asc' }, { lang: 'asc' }],
      select: {
        id: true,
        date: true,
        lang: true,
        quiz: {
          select: { id: true, title: true, format: true, status: true },
        },
        mode: { select: { id: true, slug: true } },
      },
    });
    return {
      from,
      to,
      today,
      items: rows.map((r) => ({ ...r, date: utcDay(r.date) })),
    };
  }

  /** Days already started are left alone: players may have played them. */
  private assertFuture(day: string) {
    if (day <= utcDay(new Date()))
      throw new BadRequestException(coded('DAILY_DAY_STARTED'));
  }

  async setDaily(
    adminId: string,
    day: string,
    lang: string,
    quizId: string,
    modeId?: string,
  ) {
    this.assertFuture(day);
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: {
        id: true,
        status: true,
        publishedVersion: true,
        isPremium: true,
      },
    });
    if (
      !quiz ||
      quiz.publishedVersion === 0 ||
      !['LAB', 'CURATOR_PICK', 'EDITOR_PICK', 'FEATURED'].includes(quiz.status)
    )
      throw new BadRequestException(coded('QUIZ_NOT_LISTED'));
    if (quiz.isPremium)
      throw new BadRequestException(coded('DAILY_NOT_PREMIUM'));
    const mode = modeId
      ? await this.prisma.mode.findUnique({
          where: { id: modeId },
          select: { id: true },
        })
      : await this.prisma.mode.findUnique({
          where: { slug: 'classic' },
          select: { id: true },
        });
    if (!mode) throw new NotFoundException(coded('MODE_NOT_FOUND'));
    const date = new Date(`${day}T00:00:00Z`);
    const dose = await this.prisma.dailyDose.upsert({
      where: { date_lang: { date, lang } },
      update: { quizId, modeId: mode.id },
      create: { date, lang, quizId, modeId: mode.id },
    });
    await this.audit.log({
      userId: adminId,
      action: 'admin.daily.set',
      resource: 'daily_dose',
      resourceId: dose.id,
      metadata: { day, lang, quizId },
    });
    return { ...dose, date: day };
  }

  async clearDaily(adminId: string, day: string, lang: string) {
    this.assertFuture(day);
    const date = new Date(`${day}T00:00:00Z`);
    const { count } = await this.prisma.dailyDose.deleteMany({
      where: { date, lang },
    });
    if (count)
      await this.audit.log({
        userId: adminId,
        action: 'admin.daily.clear',
        resource: 'daily_dose',
        metadata: { day, lang },
      });
    return { cleared: count > 0 };
  }

  // ─── Badges and missions ──────────────────────────────────────────

  async badges() {
    const [defs, earned] = await Promise.all([
      this.prisma.badgeDefinition.findMany({
        orderBy: [{ category: 'asc' }, { slug: 'asc' }],
        select: {
          id: true,
          slug: true,
          nameAr: true,
          nameEn: true,
          descriptionEn: true,
          icon: true,
          category: true,
          maxLevel: true,
          xpReward: true,
          isActive: true,
        },
      }),
      this.prisma.badgeProgress.groupBy({
        by: ['badgeId'],
        where: { unlockedAt: { not: null } },
        _count: { _all: true },
      }),
    ]);
    const counts = new Map(earned.map((e) => [e.badgeId, e._count._all]));
    return defs.map((d) => ({ ...d, earnedBy: counts.get(d.id) ?? 0 }));
  }

  async setBadge(adminId: string, slug: string, isActive: boolean) {
    const badge = await this.prisma.badgeDefinition.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!badge) throw new NotFoundException(coded('NOT_FOUND'));
    const updated = await this.prisma.badgeDefinition.update({
      where: { slug },
      data: { isActive },
      select: { slug: true, isActive: true },
    });
    await this.audit.log({
      userId: adminId,
      action: 'admin.badge.set',
      resource: 'badge',
      resourceId: slug,
      metadata: { isActive },
    });
    return updated;
  }

  async missions(q: MissionsQuery) {
    const day = q.date ?? utcDay(new Date());
    const rows = await this.prisma.mission.findMany({
      where: {
        date: new Date(`${day}T00:00:00Z`),
        ...(q.lang && { lang: q.lang }),
      },
      orderBy: [{ lang: 'asc' }, { slug: 'asc' }],
      select: {
        id: true,
        lang: true,
        slug: true,
        titleAr: true,
        titleEn: true,
        rule: true,
        rewardXp: true,
        rewardCoins: true,
        _count: { select: { progress: true } },
      },
    });
    const done = await this.prisma.missionProgress.groupBy({
      by: ['missionId'],
      where: {
        missionId: { in: rows.map((r) => r.id) },
        completedAt: { not: null },
      },
      _count: { _all: true },
    });
    const completed = new Map(done.map((d) => [d.missionId, d._count._all]));
    return {
      date: day,
      items: rows.map(({ _count, ...m }) => ({
        ...m,
        started: _count.progress,
        completed: completed.get(m.id) ?? 0,
      })),
    };
  }

  // ─── Subscriptions ────────────────────────────────────────────────

  async subscriptions(q: SubscriptionsQuery) {
    const where: Prisma.SubscriptionWhereInput = {
      ...(q.status && { status: q.status }),
      ...(q.provider && { provider: q.provider }),
      ...(q.planSlug && { planSlug: q.planSlug }),
    };
    const { page, pageSize, skip, take } = pageWindow(q, PAGE);
    const [items, total] = await Promise.all([
      this.prisma.subscription.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        skip,
        take,
        select: {
          id: true,
          planSlug: true,
          status: true,
          provider: true,
          billingCycle: true,
          currentPeriodEnd: true,
          passUntil: true,
          cancelledAt: true,
          createdAt: true,
          updatedAt: true,
          user: {
            select: { id: true, name: true, username: true, email: true },
          },
        },
      }),
      this.prisma.subscription.count({ where }),
    ]);
    return { items, total, page, pageSize };
  }

  // ─── Live rooms ───────────────────────────────────────────────────

  async liveRooms(q: RoomsQuery) {
    const where: Prisma.RoomWhereInput = q.status
      ? { status: q.status }
      : { status: { in: ['OPEN', 'IN_MATCH'] } };
    const { page, pageSize, skip, take } = pageWindow(q, PAGE);
    const [rows, total] = await Promise.all([
      this.prisma.room.findMany({
        where,
        orderBy: [{ lastActivityAt: 'desc' }, { id: 'asc' }],
        skip,
        take,
        select: {
          id: true,
          code: true,
          title: true,
          lang: true,
          visibility: true,
          status: true,
          createdAt: true,
          lastActivityAt: true,
          closedAt: true,
          host: { select: { id: true, name: true, username: true } },
          _count: { select: { members: { where: { leftAt: null } } } },
          matches: {
            where: { status: 'RUNNING' },
            orderBy: { startedAt: 'desc' },
            take: 1,
            select: {
              id: true,
              kind: true,
              startedAt: true,
              quiz: { select: { id: true, title: true } },
            },
          },
        },
      }),
      this.prisma.room.count({ where }),
    ]);
    // `members` are the seats held, and a dropped socket keeps its seat.
    const connected = await this.rooms.connectedCounts(rows.map((r) => r.id));
    return {
      items: rows.map(({ _count, matches, ...r }) => ({
        ...r,
        code: r.visibility === 'PRIVATE' ? null : r.code,
        members: _count.members,
        connected: connected.get(r.id) ?? 0,
        match: matches[0] ?? null,
      })),
      total,
      page,
      pageSize,
    };
  }

  async closeRoom(adminId: string, roomId: string, reason: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { id: true, status: true },
    });
    if (!room) throw new NotFoundException(coded('ROOM_NOT_FOUND'));
    if (room.status === 'CLOSED') return { closed: true };
    await this.rooms.close(roomId);
    await this.audit.log({
      userId: adminId,
      action: 'admin.close_room',
      resource: 'room',
      resourceId: roomId,
      metadata: { reason },
    });
    return { closed: true };
  }
}
