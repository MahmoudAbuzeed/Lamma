import { RoomWatchService } from './room-watch.service';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { AuditService } from '../audit/audit.service';
import { RealtimeService } from '../realtime/realtime.service';
import { PushService } from '../push/push.service';
import { RoomService, RoomState } from '../room/room.service';
import { MatchEngine } from '../match/match.engine';
import { LivekitService } from '../livekit/livekit.service';
import { ShowdownService } from '../showdown/showdown.service';
import { sessionsRevokedKey } from '../auth/auth.service';
import { realEmail } from '../common/utils/placeholder-email';
import { HOUSE_USERNAMES } from '../pack/pack.constants';
import { STAFF_SIGNUP_SOURCE } from '../admin/staff/staff.constants';
import { checkContent } from '../content-policy/content-policy';
import { violationOf } from '../content-policy/policy-report';
import { quranIndex } from '../content-policy/quran-corpus';
import { coded } from '../i18n';
import {
  pageOrCursorWindow,
  pageWindow,
  withNextCursor,
} from '../common/pagination';
import { identityHashes } from './banned-identity';
import type {
  BanUserDto,
  ModerationListQuery,
  ModerationRoomsQuery,
  WarnUserDto,
} from './dto/moderation.dto';

const PAGE = 30;
/** Matches the refresh token's life, as a sign-out everywhere does. */
const REVOKE_TTL_SECONDS = 45 * 24 * 3600;
const SYSTEM_DOMAIN = '@system.invalid';

const PERSON_SELECT = {
  id: true,
  name: true,
  username: true,
  avatarUrl: true,
} satisfies Prisma.UserSelect;

const TARGET_SELECT = {
  id: true,
  email: true,
  phone: true,
  googleId: true,
  appleId: true,
  username: true,
  isAdmin: true,
  isSuperAdmin: true,
  isBanned: true,
  signupSource: true,
} satisfies Prisma.UserSelect;

type Target = Prisma.UserGetPayload<{ select: typeof TARGET_SELECT }>;

/** A private room's code lets its holder in, so the team is never shown one. */
function shownCode(room: { visibility: string; code: string | null }) {
  return room.visibility === 'PRIVATE' ? null : room.code;
}

/** Who is acting: a moderator route, or the admin pages (`AdminGuard`). */
export type ModerationScope = 'moderator' | 'admin';

function userSearch(search?: string): Prisma.UserWhereInput {
  const q = search?.trim();
  if (!q) return {};
  return {
    OR: [
      { name: { contains: q, mode: 'insensitive' } },
      { username: { contains: q, mode: 'insensitive' } },
      { email: { contains: q, mode: 'insensitive' } },
    ],
  };
}

/**
 * Warnings, bans and the hidden room watch. Every ban goes through here, so a
 * banned player is signed out everywhere at once: tokens, sockets, calls.
 */
@Injectable()
export class ModerationService {
  private readonly logger = new Logger(ModerationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
    private readonly push: PushService,
    private readonly roomService: RoomService,
    private readonly engine: MatchEngine,
    private readonly livekit: LivekitService,
    private readonly showdown: ShowdownService,
    private readonly watches: RoomWatchService,
  ) {}

  // ─── Accounts ─────────────────────────────────────────────────────

  /**
   * Nobody acts on themselves or on Lamma's own accounts. A moderator never
   * acts on an admin, another moderator or a staff account; the admin pages
   * (`scope: 'admin'`) may, as banning a staff account is how an Architecto
   * admin is shut out of Lamma.
   */
  private async target(
    actorId: string,
    userId: string,
    scope: ModerationScope = 'moderator',
  ): Promise<Target> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: TARGET_SELECT,
    });
    if (!user) throw new NotFoundException(coded('USER_NOT_FOUND'));
    const privileged =
      user.isAdmin ||
      user.isSuperAdmin ||
      user.signupSource === STAFF_SIGNUP_SOURCE;
    const protectedAccount =
      user.id === actorId ||
      (scope === 'moderator' && privileged) ||
      user.email.endsWith(SYSTEM_DOMAIN) ||
      (user.username !== null && HOUSE_USERNAMES.includes(user.username));
    if (protectedAccount)
      throw new ForbiddenException(coded('MODERATION_PROTECTED'));
    return user;
  }

  /** Text a player reads from us passes the same rules as theirs. */
  private assertClean(text: string, path: string) {
    const blocked = checkContent({ title: text }, quranIndex()).blocked;
    if (blocked.length)
      throw new BadRequestException(
        coded('CONTENT_POLICY', undefined, {
          errors: blocked.map((hit) => violationOf({ ...hit, path })),
        }),
      );
  }

  async warn(
    actorId: string,
    userId: string,
    dto: WarnUserDto,
    scope: ModerationScope = 'moderator',
  ) {
    await this.target(actorId, userId, scope);
    const reason = dto.reason.trim();
    this.assertClean(reason, 'reason');
    const warning = await this.prisma.userWarning.create({
      data: {
        userId,
        issuedById: actorId,
        reason,
        roomId: dto.roomId ?? null,
      },
      select: { id: true, reason: true, roomId: true, createdAt: true },
    });
    const warningCount = await this.prisma.userWarning.count({
      where: { userId },
    });
    if (await this.realtime.isOnline(userId)) {
      this.realtime.toUser(userId, 'moderation:warning', {
        warning: { id: warning.id, reason, createdAt: warning.createdAt },
        warningCount,
        serverNow: Date.now(),
      });
    } else {
      // The reason stays off the lock screen; the app shows it on opening.
      await this.push
        .send(userId, {
          kind: 'moderation_warning',
          data: { warningId: warning.id },
        })
        .catch(() => undefined);
    }
    await this.audit.log({
      userId: actorId,
      action: 'moderation.warn',
      resource: 'user',
      resourceId: userId,
      metadata: { warningId: warning.id, reason, roomId: dto.roomId ?? null },
    });
    return { warning, warningCount };
  }

  /**
   * Bans the account and every identity it signs in with, then takes the
   * player out of everything live: no token is honoured after this, every
   * socket is closed and every room and call is left.
   */
  async ban(
    actorId: string,
    userId: string,
    dto: BanUserDto,
    scope: ModerationScope = 'moderator',
  ) {
    const user = await this.target(actorId, userId, scope);
    const reason = dto.reason.trim();
    this.assertClean(reason, 'reason');
    const identities = identityHashes(user);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: {
          isBanned: true,
          banReason: reason,
          bannedAt: new Date(),
          bannedById: actorId,
        },
      }),
      this.prisma.bannedIdentity.createMany({
        data: identities.map((i) => ({ ...i, userId })),
        skipDuplicates: true,
      }),
    ]);
    await this.redis.client.set(
      sessionsRevokedKey(userId),
      String(Date.now()),
      'EX',
      REVOKE_TTL_SECONDS,
    );
    const leftRooms = await this.leaveEverything(userId);
    this.realtime.toUser(userId, 'account:suspended', {
      reason,
      serverNow: Date.now(),
    });
    this.realtime.io?.in(`user:${userId}`).disconnectSockets(true);
    await this.audit.log({
      userId: actorId,
      action: 'moderation.ban',
      resource: 'user',
      resourceId: userId,
      metadata: {
        reason,
        roomId: dto.roomId ?? null,
        leftRooms,
        identities: identities.map((i) => i.kind),
      },
    });
    return this.card(userId);
  }

  async unban(actorId: string, userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, isBanned: true },
    });
    if (!user) throw new NotFoundException(coded('USER_NOT_FOUND'));
    // The sign-out mark stays: tokens from before the ban stay dead, and the
    // player signs in again.
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: {
          isBanned: false,
          banReason: null,
          bannedAt: null,
          bannedById: null,
        },
      }),
      this.prisma.bannedIdentity.deleteMany({ where: { userId } }),
    ]);
    await this.audit.log({
      userId: actorId,
      action: 'moderation.unban',
      resource: 'user',
      resourceId: userId,
      metadata: { wasBanned: user.isBanned },
    });
    return this.card(userId);
  }

  /** Every room the player is in, left as `room:leave` leaves one; returns their ids. */
  private async leaveEverything(userId: string): Promise<string[]> {
    const memberships = await this.prisma.roomMember.findMany({
      where: { userId, leftAt: null, room: { status: { not: 'CLOSED' } } },
      select: { roomId: true },
    });
    for (const { roomId } of memberships) {
      try {
        const matchId = await this.roomService.currentMatchId(roomId);
        if (matchId) await this.engine.onDisconnect(matchId, userId);
        const left = await this.roomService.leave(userId, roomId);
        if (matchId && left.newHostUserId)
          await this.engine.setHost(matchId, left.newHostUserId);
        this.realtime.toRoom(roomId, 'room:player_left', {
          userId,
          kicked: true,
          serverNow: Date.now(),
        });
      } catch (err) {
        this.logger.warn(
          `Leaving room ${roomId} for a ban failed: ${(err as Error).message}`,
        );
      }
    }
    await this.showdown.cancel(userId);
    await this.roomService.cancelJoinRequestsOf(userId);
    return memberships.map((m) => m.roomId);
  }

  /** One player as a moderator sees them: the ban, and every warning. */
  async card(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        ...PERSON_SELECT,
        email: true,
        phone: true,
        isGuest: true,
        isAdmin: true,
        isSuperAdmin: true,
        isBanned: true,
        banReason: true,
        bannedAt: true,
        bannedById: true,
        createdAt: true,
        lastSeenAt: true,
        warnings: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            reason: true,
            roomId: true,
            issuedById: true,
            createdAt: true,
            acknowledgedAt: true,
          },
        },
      },
    });
    if (!user) throw new NotFoundException(coded('USER_NOT_FOUND'));
    const people = await this.people([
      user.bannedById,
      ...user.warnings.map((w) => w.issuedById),
    ]);
    const { bannedById, warnings, email, ...rest } = user;
    return {
      ...rest,
      email: realEmail(email),
      bannedBy: bannedById ? (people.get(bannedById) ?? null) : null,
      warningCount: warnings.length,
      warnings: warnings.map(({ issuedById, ...w }) => ({
        ...w,
        issuedBy: issuedById ? (people.get(issuedById) ?? null) : null,
      })),
    };
  }

  private async people(ids: (string | null)[]) {
    const wanted = [...new Set(ids.filter((id): id is string => !!id))];
    if (!wanted.length) return new Map<string, { id: string; name: string }>();
    const rows = await this.prisma.user.findMany({
      where: { id: { in: wanted } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.id, r]));
  }

  /** Banned accounts, most recent ban first. */
  async banned(q: ModerationListQuery) {
    const where: Prisma.UserWhereInput = {
      isBanned: true,
      ...userSearch(q.search),
    };
    const window = pageOrCursorWindow(q, PAGE);
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: [{ bannedAt: 'desc' }, { id: 'asc' }],
        ...window.rows,
        select: {
          ...PERSON_SELECT,
          email: true,
          banReason: true,
          bannedAt: true,
          bannedById: true,
          _count: { select: { warnings: true } },
        },
      }),
      this.prisma.user.count({ where }),
    ]);
    const { items, nextCursor } = withNextCursor(rows, window.pageSize);
    const people = await this.people(items.map((r) => r.bannedById));
    return {
      items: items.map(({ _count, bannedById, email, ...r }) => ({
        ...r,
        email: realEmail(email),
        bannedBy: bannedById ? (people.get(bannedById) ?? null) : null,
        warningCount: _count.warnings,
      })),
      total,
      page: window.page,
      pageSize: window.pageSize,
      nextCursor,
    };
  }

  /**
   * Players with at least one warning, most recently warned first. Its cursor
   * is the offset of the next page.
   */
  async warned(q: ModerationListQuery) {
    const search = userSearch(q.search);
    const { page, pageSize, skip } = pageWindow(q, PAGE);
    const offset =
      q.cursor === undefined
        ? skip
        : Math.max(0, Number.parseInt(q.cursor, 10) || 0);
    const [found, total] = await Promise.all([
      this.prisma.userWarning.groupBy({
        by: ['userId'],
        where: Object.keys(search).length ? { user: search } : {},
        _count: { _all: true },
        _max: { createdAt: true },
        orderBy: [{ _max: { createdAt: 'desc' } }, { userId: 'asc' }],
        skip: offset,
        take: pageSize + 1,
      }),
      this.prisma.user.count({ where: { ...search, warnings: { some: {} } } }),
    ]);
    const groups = found.slice(0, pageSize);
    const users = await this.prisma.user.findMany({
      where: { id: { in: groups.map((g) => g.userId) } },
      select: {
        ...PERSON_SELECT,
        email: true,
        isBanned: true,
        bannedAt: true,
      },
    });
    const byId = new Map(users.map((u) => [u.id, u]));
    return {
      items: groups.flatMap((g) => {
        const u = byId.get(g.userId);
        if (!u) return [];
        const { email, ...rest } = u;
        return [
          {
            ...rest,
            email: realEmail(email),
            warningCount: g._count._all,
            lastWarnedAt: g._max.createdAt,
          },
        ];
      }),
      total,
      page,
      pageSize,
      nextCursor: found.length > pageSize ? String(offset + pageSize) : null,
    };
  }

  // ─── The player's side ────────────────────────────────────────────

  /** Warnings the player has not acknowledged yet, oldest first. */
  async myWarnings(userId: string) {
    const items = await this.prisma.userWarning.findMany({
      where: { userId, acknowledgedAt: null },
      orderBy: { createdAt: 'asc' },
      select: { id: true, reason: true, createdAt: true },
    });
    const warningCount = await this.prisma.userWarning.count({
      where: { userId },
    });
    return { items, warningCount };
  }

  async acknowledge(userId: string, warningId: string) {
    const warning = await this.prisma.userWarning.findFirst({
      where: { id: warningId, userId },
      select: { id: true, acknowledgedAt: true },
    });
    if (!warning) throw new NotFoundException(coded('WARNING_NOT_FOUND'));
    const acknowledgedAt = warning.acknowledgedAt ?? new Date();
    if (!warning.acknowledgedAt)
      await this.prisma.userWarning.update({
        where: { id: warningId },
        data: { acknowledgedAt },
      });
    return { id: warningId, acknowledgedAt };
  }

  // ─── Rooms ────────────────────────────────────────────────────────

  /** Every room, private and unlisted ones included, most recent activity first. */
  async liveRooms(q: ModerationRoomsQuery) {
    const search = q.search?.trim();
    const where: Prisma.RoomWhereInput = {
      ...(q.status
        ? { status: q.status }
        : { status: { in: ['OPEN', 'IN_MATCH'] } }),
      ...(q.visibility && { visibility: q.visibility }),
      ...(search && {
        OR: [
          { title: { contains: search, mode: 'insensitive' } },
          { code: { equals: search.toUpperCase() } },
          { host: { name: { contains: search, mode: 'insensitive' } } },
          { host: { username: { contains: search, mode: 'insensitive' } } },
        ],
      }),
    };
    const window = pageOrCursorWindow(q, PAGE);
    const [rows, total] = await Promise.all([
      this.prisma.room.findMany({
        where,
        orderBy: [{ lastActivityAt: 'desc' }, { id: 'asc' }],
        ...window.rows,
        select: {
          id: true,
          code: true,
          title: true,
          lang: true,
          visibility: true,
          listed: true,
          status: true,
          createdAt: true,
          lastActivityAt: true,
          closedAt: true,
          livekitRoom: true,
          host: { select: PERSON_SELECT },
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
              mode: { select: { id: true, slug: true, name: true } },
            },
          },
        },
      }),
      this.prisma.room.count({ where }),
    ]);
    const { items, nextCursor } = withNextCursor(rows, window.pageSize);
    const access = await this.watches.accessOf(items.map((r) => r.id));
    // `members` are the seats held, and a dropped socket keeps its seat.
    const connected = await this.roomService.connectedCounts(
      items.map((r) => r.id),
    );
    return {
      items: items.map(({ _count, matches, livekitRoom, ...r }) => ({
        ...r,
        code: shownCode(r),
        watch: access.get(r.id) ?? null,
        members: _count.members,
        connected: connected.get(r.id) ?? 0,
        callActive: livekitRoom !== null,
        match: matches[0] ?? null,
      })),
      total,
      page: window.page,
      pageSize: window.pageSize,
      nextCursor,
    };
  }

  /**
   * A reported room as an unseen watcher sees it: `me.role` `OBSERVER`, and the
   * running match's snapshot as a spectator gets it.
   */
  async roomView(roomId: string): Promise<{
    room: RoomState;
    match: unknown;
  }> {
    await this.watches.assertReported(roomId);
    const state = await this.roomService.state(roomId);
    const matchId = state.room.currentMatchId;
    let match: unknown = null;
    if (matchId) {
      try {
        match = await this.engine.snapshot(matchId);
      } catch {
        match = null;
      }
    }
    return {
      room: {
        ...state,
        room: { ...state.room, code: shownCode(state.room) },
        me: { role: 'OBSERVER' },
      },
      match,
    };
  }

  /**
   * Opens a reported room to a super admin, unseen: no member row, no event to
   * the room, and a LiveKit seat nobody in the call is shown. The first watch
   * starts the window the report gives (`RoomWatchService`). Every watch is
   * audited.
   */
  async watch(
    watcherId: string,
    roomId: string,
    via: 'panel' | 'app' | 'socket',
  ) {
    if (!(await this.isSuperAdmin(watcherId)))
      throw new ForbiddenException(coded('SUPER_ADMIN_REQUIRED'));
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { id: true, status: true, visibility: true },
    });
    if (!room || room.status === 'CLOSED')
      throw new NotFoundException(coded('ROOM_NOT_FOUND'));
    await this.watches.assertReported(roomId);
    const view = await this.roomView(roomId);
    const until = await this.watches.open(roomId);
    await this.audit.log({
      userId: watcherId,
      action: 'moderation.watch_room',
      resource: 'room',
      resourceId: roomId,
      metadata: { visibility: room.visibility, via },
    });
    return { ...view, until };
  }

  /** The hidden call seat, for a watcher already let in by `watch`. */
  async watchCallToken(watcherId: string, roomId: string, until: Date) {
    const seat = await this.livekit.watchToken(watcherId, roomId, until);
    await this.watches.rememberSeat(roomId, seat?.identity ?? '-', until);
    return seat;
  }

  /** Whether a player may use the moderator tools from the app. */
  async isSuperAdmin(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isSuperAdmin: true, isBanned: true },
    });
    return !!user?.isSuperAdmin && !user.isBanned;
  }
}
