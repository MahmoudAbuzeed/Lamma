import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { Prisma } from '@prisma/client';
import { coded } from '../i18n';
import { CallRoomsService } from '../livekit/call-rooms.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { RedisService } from '../redis/redis.service';

/** How long after a report its room may still be opened: a later call is not the one reported. */
export const REPORT_OPENS_WATCH_MS = 2 * 60 * 60_000;
/** How long a reported room stays open to moderators, from the first watch. */
export const WATCH_WINDOW_MS = 30 * 60_000;

/** Redis hash of call seats handed out: `{roomId}|{identity}` → when its token stops working. */
const SEATS_KEY = 'mod:watch-seats';

/** The socket channel of a room's unseen watchers, beside the room's own. */
export const watchChannel = (roomId: string) => `watch:${roomId}`;

export interface WatchAccess {
  /** Open reports that let a moderator in. */
  reports: number;
  /** When the window closes; null until somebody has opened it. */
  until: Date | null;
}

/**
 * Who may be watched. A room is closed to moderators unless a player has
 * reported it: a report opens that room for one window and nothing else does.
 * A report by an admin or a super admin counts for nothing here, or the team
 * could open any room by reporting it.
 *
 * A LiveKit token cannot be taken back, so the seats handed out are kept until
 * their tokens expire, and a seat whose room has closed to moderators is
 * emptied on every sweep.
 */
@Injectable()
export class RoomWatchService {
  private readonly logger = new Logger(RoomWatchService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly realtime: RealtimeService,
    private readonly calls: CallRoomsService,
  ) {}

  /** Reports that open a room now. */
  static openingReports(now = Date.now()): Prisma.ReportWhereInput {
    return {
      targetType: 'ROOM',
      status: 'OPEN',
      OR: [
        {
          watchOpenedAt: null,
          createdAt: { gt: new Date(now - REPORT_OPENS_WATCH_MS) },
        },
        { watchOpenedAt: { gt: new Date(now - WATCH_WINDOW_MS) } },
      ],
    };
  }

  private where(roomIds: string[], now: number): Prisma.ReportWhereInput {
    return {
      ...RoomWatchService.openingReports(now),
      targetId: { in: roomIds },
      reporter: {
        isAdmin: false,
        isSuperAdmin: false,
        staffIdentity: { is: null },
      },
    };
  }

  /** The rooms of `roomIds` a moderator may open; the others are absent. */
  async accessOf(roomIds: string[]): Promise<Map<string, WatchAccess>> {
    const out = new Map<string, WatchAccess>();
    if (!roomIds.length) return out;
    const rows = await this.prisma.report.findMany({
      where: this.where(roomIds, Date.now()),
      select: { targetId: true, watchOpenedAt: true },
    });
    for (const r of rows) {
      const was = out.get(r.targetId);
      const until = r.watchOpenedAt
        ? new Date(r.watchOpenedAt.getTime() + WATCH_WINDOW_MS)
        : null;
      out.set(r.targetId, {
        reports: (was?.reports ?? 0) + 1,
        until: was?.until && (!until || was.until > until) ? was.until : until,
      });
    }
    return out;
  }

  async assertReported(roomId: string): Promise<WatchAccess> {
    const access = (await this.accessOf([roomId])).get(roomId);
    if (!access) throw new ForbiddenException(coded('ROOM_NOT_REPORTED'));
    return access;
  }

  /** Starts the room's window if nobody has, and says when it closes. */
  async open(roomId: string): Promise<Date> {
    const now = Date.now();
    // Every waiting report starts together: several reports of one call are one window.
    await this.prisma.report.updateMany({
      where: { ...this.where([roomId], now), watchOpenedAt: null },
      data: { watchOpenedAt: new Date(now) },
    });
    const { until } = await this.assertReported(roomId);
    return until ?? new Date(now + WATCH_WINDOW_MS);
  }

  async rememberSeat(
    roomId: string,
    identity: string,
    until: Date,
  ): Promise<void> {
    await this.redis.client.hset(
      SEATS_KEY,
      `${roomId}|${identity}`,
      String(until.getTime()),
    );
  }

  /** Puts out everyone watching the rooms that no report keeps open. */
  async endClosed(roomIds: string[]): Promise<void> {
    const access = await this.accessOf(roomIds);
    const closed = roomIds.filter((id) => !access.has(id));
    if (!closed.length) return;
    for (const roomId of closed) {
      const io = this.realtime.io;
      io?.to(watchChannel(roomId)).emit('mod:watch_ended', {
        roomId,
        serverNow: Date.now(),
      });
      io?.in(watchChannel(roomId)).socketsLeave([
        `room:${roomId}`,
        watchChannel(roomId),
      ]);
    }
    const seats = await this.redis.client.hgetall(SEATS_KEY);
    for (const [seat, expires] of Object.entries(seats)) {
      const at = seat.indexOf('|');
      const roomId = seat.slice(0, at);
      if (!closed.includes(roomId)) continue;
      await this.calls.remove(roomId, seat.slice(at + 1));
      if (Number(expires) <= Date.now())
        await this.redis.client.hdel(SEATS_KEY, seat);
    }
  }

  @Cron('*/20 * * * * *')
  async sweep(): Promise<void> {
    try {
      const seats = await this.redis.client.hkeys(SEATS_KEY);
      const rooms = new Set(seats.map((s) => s.slice(0, s.indexOf('|'))));
      if (rooms.size) await this.endClosed([...rooms]);
    } catch (err) {
      this.logger.error(
        `Watch sweep failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
