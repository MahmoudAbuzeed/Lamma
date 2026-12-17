import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { AiService } from '../ai/ai.service';
import { AuditService } from '../audit/audit.service';
import { RedisService } from '../redis/redis.service';
import { UpdateUserDto } from './dto/admin.dto';
import { coded } from '../i18n';
import { HouseAuthorService } from './house-author.service';
import { StaffAuthService } from './staff/staff-auth.service';
import { STAFF_SIGNUP_SOURCE } from './staff/staff.constants';
import { HOUSE_USERNAMES } from '../pack/pack.constants';
import { ModerationService } from '../moderation/moderation.service';

/** Who an account is, as the admin pages label it. */
export function userKind(u: {
  isGuest: boolean;
  username: string | null;
  signupSource: string | null;
}): 'player' | 'guest' | 'staff' | 'house' {
  if (u.signupSource === STAFF_SIGNUP_SOURCE) return 'staff';
  if (u.username && HOUSE_USERNAMES.includes(u.username)) return 'house';
  return u.isGuest ? 'guest' : 'player';
}

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    private readonly ai: AiService,
    private readonly audit: AuditService,
    private readonly redis: RedisService,
    private readonly house: HouseAuthorService,
    private readonly staff: StaffAuthService,
    private readonly moderation: ModerationService,
  ) {}

  /** Who is signed in to the admin pages, and where that admin comes from. */
  async me(adminId: string) {
    const [user, houseUserId] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: adminId },
        select: {
          id: true,
          name: true,
          email: true,
          username: true,
          staffIdentity: { select: { provider: true, email: true } },
        },
      }),
      this.house.id(),
    ]);
    if (!user) throw new NotFoundException(coded('USER_NOT_FOUND'));
    const { staffIdentity, ...rest } = user;
    return {
      ...rest,
      email: staffIdentity?.email ?? user.email,
      source: staffIdentity ? staffIdentity.provider : 'lamma',
      houseUserId,
      bridgeEnabled: this.staff.bridgeEnabled,
    };
  }

  async stats() {
    const since24h = new Date(Date.now() - 24 * 3600 * 1000);
    const since7d = new Date(Date.now() - 7 * 24 * 3600 * 1000);
    const [
      users,
      guests,
      newUsers24h,
      activeUsers7d,
      quizzes,
      byStatus,
      plays24h,
      rooms24h,
      matches24h,
      openReports,
      reviewQueue,
    ] = await Promise.all([
      this.prisma.user.count({ where: { isGuest: false } }),
      this.prisma.user.count({ where: { isGuest: true } }),
      this.prisma.user.count({
        where: { createdAt: { gte: since24h }, isGuest: false },
      }),
      this.prisma.user.count({ where: { lastSeenAt: { gte: since7d } } }),
      this.prisma.quiz.count({ where: { status: { not: 'REMOVED' } } }),
      this.prisma.quiz.groupBy({ by: ['status'], _count: true }),
      this.prisma.quizPlay.count({ where: { createdAt: { gte: since24h } } }),
      this.prisma.room.count({ where: { createdAt: { gte: since24h } } }),
      this.prisma.match.count({ where: { createdAt: { gte: since24h } } }),
      this.prisma.report.count({ where: { status: 'OPEN' } }),
      this.prisma.quiz.count({ where: { status: 'REVIEW' } }),
    ]);
    return {
      users: {
        total: users,
        guests,
        new24h: newUsers24h,
        active7d: activeUsers7d,
      },
      quizzes: {
        total: quizzes,
        byStatus: Object.fromEntries(byStatus.map((s) => [s.status, s._count])),
      },
      activity: { plays24h, rooms24h, matches24h },
      moderation: { openReports, reviewQueue },
      ai: {
        available: this.ai.isAvailable(),
        recentCalls: this.ai.recentUsage().length,
      },
      redis: await this.redis.ping(),
    };
  }

  async users(search?: string, cursor?: string, limit = 30) {
    // Numbers are stored as E.164, so a search typed the local way
    // (010 0123 4567) is matched on its digits without the leading zero.
    const digits = (search ?? '').replace(/\D/g, '').replace(/^0+/, '');
    const where: Prisma.UserWhereInput = search
      ? {
          OR: [
            { email: { contains: search, mode: 'insensitive' } },
            { name: { contains: search, mode: 'insensitive' } },
            { username: { contains: search, mode: 'insensitive' } },
            ...(digits.length >= 4 ? [{ phone: { contains: digits } }] : []),
          ],
        }
      : {};
    const rows = await this.prisma.user.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: limit + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select: {
        id: true,
        email: true,
        phone: true,
        name: true,
        username: true,
        country: true,
        locale: true,
        isAdmin: true,
        isSuperAdmin: true,
        isGuest: true,
        isBanned: true,
        banReason: true,
        bannedAt: true,
        trustLevel: true,
        xp: true,
        coins: true,
        lastLoginAt: true,
        createdAt: true,
        signupSource: true,
        subscription: {
          select: { planSlug: true, status: true, currentPeriodEnd: true },
        },
        _count: { select: { warnings: true } },
      },
    });
    const hasMore = rows.length > limit;
    const page = (hasMore ? rows.slice(0, limit) : rows).map(
      ({ _count, ...u }) => ({
        ...u,
        kind: userKind(u),
        warningCount: _count.warnings,
      }),
    );
    return {
      items: page,
      nextCursor: hasMore ? page[page.length - 1].id : null,
    };
  }

  async user(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        phone: true,
        name: true,
        username: true,
        bio: true,
        country: true,
        locale: true,
        isAdmin: true,
        isSuperAdmin: true,
        isGuest: true,
        isBanned: true,
        banReason: true,
        bannedAt: true,
        bannedById: true,
        trustLevel: true,
        xp: true,
        coins: true,
        lastLoginAt: true,
        lastSeenAt: true,
        createdAt: true,
        signupSource: true,
        paymentsPreview: true,
        subscription: true,
        _count: {
          select: {
            quizzes: true,
            plays: true,
            comments: true,
            reports: true,
            hostedRooms: true,
            deviceTokens: true,
            warnings: true,
          },
        },
        auditLogs: {
          orderBy: { createdAt: 'desc' },
          take: 20,
          select: {
            action: true,
            resource: true,
            resourceId: true,
            createdAt: true,
            ipAddress: true,
          },
        },
      },
    });
    if (!user) throw new NotFoundException(coded('USER_NOT_FOUND'));
    const byStatus = await this.prisma.quiz.groupBy({
      by: ['status'],
      where: { authorId: id },
      _count: true,
    });
    const { bannedById, ...shown } = user;
    const bannedBy = bannedById
      ? await this.prisma.user.findUnique({
          where: { id: bannedById },
          select: { id: true, name: true },
        })
      : null;
    return {
      ...shown,
      kind: userKind(user),
      bannedBy,
      warningCount: user._count.warnings,
      quizzesByStatus: Object.fromEntries(
        byStatus.map((b) => [b.status, b._count]),
      ),
    };
  }

  /**
   * Roles and trust, and a ban or its end (through `ModerationService`, so a
   * ban signs the player out everywhere). Only an Architecto admin, through
   * the admin pages, may make a player a super admin.
   */
  async updateUser(
    actor: { id: string; isStaff?: boolean },
    id: string,
    dto: UpdateUserDto,
  ) {
    const exists = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, isBanned: true, isSuperAdmin: true },
    });
    if (!exists) throw new NotFoundException(coded('USER_NOT_FOUND'));
    if (dto.isSuperAdmin !== undefined && !actor.isStaff)
      throw new ForbiddenException(coded('STAFF_TOKEN_REQUIRED'));
    const roles: Prisma.UserUpdateInput = {
      ...(dto.isAdmin !== undefined && { isAdmin: dto.isAdmin }),
      ...(dto.trustLevel !== undefined && { trustLevel: dto.trustLevel }),
      ...(dto.isSuperAdmin !== undefined && {
        isSuperAdmin: dto.isSuperAdmin,
      }),
    };
    if (Object.keys(roles).length)
      await this.prisma.user.update({ where: { id }, data: roles });
    if (dto.isBanned === true && !exists.isBanned)
      await this.moderation.ban(
        actor.id,
        id,
        { reason: dto.banReason ?? 'Banned by admin' },
        'admin',
      );
    else if (dto.isBanned === true && dto.banReason)
      await this.prisma.user.update({
        where: { id },
        data: { banReason: dto.banReason },
      });
    else if (dto.isBanned === false && exists.isBanned)
      await this.moderation.unban(actor.id, id);
    await this.audit.log({
      userId: actor.id,
      action: 'admin.update_user',
      resource: 'user',
      resourceId: id,
      metadata: dto as Record<string, unknown>,
    });
    if (
      dto.isSuperAdmin !== undefined &&
      dto.isSuperAdmin !== exists.isSuperAdmin
    )
      await this.audit.log({
        userId: actor.id,
        action: 'admin.set_super_admin',
        resource: 'user',
        resourceId: id,
        metadata: { isSuperAdmin: dto.isSuperAdmin },
      });
    return this.prisma.user.findUniqueOrThrow({
      where: { id },
      select: {
        id: true,
        isAdmin: true,
        isSuperAdmin: true,
        trustLevel: true,
        isBanned: true,
        banReason: true,
      },
    });
  }

  listFlags() {
    return this.flags.getAll();
  }

  async setFlag(adminId: string, key: string, enabled: boolean) {
    const known = await this.prisma.featureFlag.findUnique({
      where: { key },
      select: { key: true },
    });
    if (!known) throw new NotFoundException(coded('NOT_FOUND'));
    const flag = await this.flags.update(key, enabled);
    await this.audit.log({
      userId: adminId,
      action: 'admin.set_flag',
      resource: 'feature_flag',
      resourceId: key,
      metadata: { enabled },
    });
    return flag;
  }

  aiUsage() {
    const calls = this.ai.recentUsage();
    const totals = calls.reduce(
      (acc, u) => ({
        input: acc.input + u.inputTokens,
        output: acc.output + u.outputTokens,
        cacheRead: acc.cacheRead + u.cacheRead,
        cacheWrite: acc.cacheWrite + u.cacheWrite,
      }),
      { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    );
    return {
      available: this.ai.isAvailable(),
      calls: calls.length,
      totals,
      byModel: calls.reduce<Record<string, number>>(
        (acc, u) => ({ ...acc, [u.model]: (acc[u.model] ?? 0) + 1 }),
        {},
      ),
    };
  }

  async reviewQueue(cursor?: string, limit = 30) {
    const rows = await this.prisma.quiz.findMany({
      where: { status: 'REVIEW' },
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select: {
        id: true,
        title: true,
        format: true,
        lang: true,
        reviewNotes: true,
        publishedVersion: true,
        itemCount: true,
        coverMediaId: true,
        updatedAt: true,
        author: {
          select: { id: true, name: true, username: true, trustLevel: true },
        },
      },
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      items: page,
      nextCursor: hasMore ? page[page.length - 1].id : null,
    };
  }

  /**
   * A quiz waiting for review as the admins read it: the published document
   * with its answers, and the AI's notes.
   */
  async reviewItem(quizId: string) {
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: {
        id: true,
        title: true,
        description: true,
        format: true,
        lang: true,
        status: true,
        reviewNotes: true,
        publishedVersion: true,
        itemCount: true,
        coverMediaId: true,
        updatedAt: true,
        author: {
          select: { id: true, name: true, username: true, trustLevel: true },
        },
      },
    });
    if (!quiz || quiz.status === 'REMOVED')
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    const version = await this.prisma.quizVersion.findUnique({
      where: {
        quizId_version: { quizId, version: quiz.publishedVersion },
      },
      select: { doc: true },
    });
    return { ...quiz, doc: version?.doc ?? null };
  }

  async audits(action?: string, userId?: string, cursor?: string, limit = 50) {
    const rows = await this.prisma.auditLog.findMany({
      where: {
        ...(action && { action: { startsWith: action } }),
        ...(userId && { userId }),
      },
      // The id breaks ties, or a page boundary between rows of one timestamp skips some.
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: limit + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      include: { user: { select: { name: true, email: true } } },
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      items: page,
      nextCursor: hasMore ? page[page.length - 1].id : null,
    };
  }
}
