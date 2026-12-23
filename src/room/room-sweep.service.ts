import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { RoomStatus } from '@prisma/client';
import { CRON_LOCK, PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { MatchState } from '../match/match-state';
import { ROOM_EMPTY_CLOSE_MS, RoomService } from './room.service';

const SWEEP_PAGE = 200;

/**
 * Closes the rooms everyone went away from. A dropped socket keeps its seat so
 * the player can come back, which means a room whose members all closed the
 * app never sees its last `room:leave`: without this it stays open, on the
 * home list and among its members' rooms, for good.
 *
 * A room is closed only after Redis has held for `ROOM_EMPTY_CLOSE_MS` the
 * record that nobody is connected to it, and only while no member socket is in
 * it. The connected set is a record and the sockets are the truth: a room
 * closed under its players cannot be given back, so every doubt leaves it open.
 *
 * A pinned room is emptied the same way but never closed: its seats are freed
 * and it waits for its players, and the sweep does not look at it again until
 * somebody sits down.
 */
@Injectable()
export class RoomSweepService {
  private readonly logger = new Logger(RoomSweepService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly rooms: RoomService,
    private readonly realtime: RealtimeService,
    private readonly state: MatchState,
  ) {}

  @Cron('*/5 * * * *')
  async sweep(): Promise<void> {
    await this.prisma.withAdvisoryLock(
      CRON_LOCK.NAMESPACE,
      CRON_LOCK.ROOM_CLEANUP,
      async () => {
        const closed = await this.closeEmpty();
        if (closed)
          this.logger.log(`room sweep: closed ${closed} with nobody in them`);
      },
    );
  }

  /** Closes every room that has waited its time with nobody in it; returns how many. */
  async closeEmpty(now = Date.now()): Promise<number> {
    const cutoff = now - ROOM_EMPTY_CLOSE_MS;
    let closed = 0;
    let after: string | undefined;
    for (;;) {
      // A new member moves `lastActivityAt`, so a room that took one since the
      // cutoff cannot have been empty for the whole wait.
      const rooms = await this.prisma.room.findMany({
        where: {
          status: { in: ['OPEN', 'IN_MATCH'] },
          lastActivityAt: { lt: new Date(cutoff) },
          OR: [{ pinnedById: null }, { members: { some: { leftAt: null } } }],
          ...(after && { id: { gt: after } }),
        },
        orderBy: { id: 'asc' },
        take: SWEEP_PAGE,
        select: { id: true, status: true },
      });
      for (const room of rooms) {
        try {
          if (await this.closeIfEmpty(room, now, cutoff)) closed++;
        } catch (err) {
          this.logger.warn(
            `room sweep: ${room.id} left open: ${(err as Error).message}`,
          );
        }
      }
      if (rooms.length < SWEEP_PAGE) return closed;
      after = rooms[rooms.length - 1].id;
    }
  }

  private async closeIfEmpty(
    room: { id: string; status: RoomStatus },
    now: number,
    cutoff: number,
  ): Promise<boolean> {
    if ((await this.rooms.connectedSet(room.id)).size) return false;
    const since = await this.rooms.emptySince(room.id);
    if (since === null) {
      await this.rooms.markEmpty(room.id, now);
      return false;
    }
    if (since > cutoff) return false;
    if ((await this.realtime.memberSockets(room.id)) !== 0) return false;
    if (room.status === 'IN_MATCH') {
      // A match still in Redis is the engine's to end: its pause timer aborts
      // it and hands the room back, and the wait starts from there.
      if (await this.matchAlive(room.id)) return false;
      await this.prisma.match.updateMany({
        where: { roomId: room.id, status: 'RUNNING' },
        data: { status: 'ABORTED', endedAt: new Date() },
      });
      await this.rooms.setCurrentMatch(room.id, null);
    }
    if (await this.rooms.rest(room.id)) return false;
    await this.rooms.close(room.id);
    return true;
  }

  private async matchAlive(roomId: string): Promise<boolean> {
    const matchId = await this.rooms.currentMatchId(roomId);
    return !!matchId && (await this.state.meta(matchId)) !== null;
  }
}
