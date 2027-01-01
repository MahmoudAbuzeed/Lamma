import {
  BadRequestException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import type Redis from 'ioredis';
import { BOARD_FLAGS } from '../../boards/boards';
import type { FeatureFlagService } from '../../feature-flag/feature-flag.service';
import { GAMES, gameByKey, gameTag } from '../../games/games';
import { SET_TAGS } from '../../games/sets';
import { coded } from '../../i18n';
import { BOARD_GAMES, type BoardLength } from '../../mode/mode-rules';
import type { PrismaService } from '../../prisma/prisma.service';
import type { RealtimeService } from '../../realtime/realtime.service';
import type { RoomService } from '../../room/room.service';
import {
  BETWEEN_MS,
  EVENING_FLAG,
  SKIP_MS,
  addPlaces,
  eveningKey,
  pickGames,
  placesOf,
  type Evening,
  type EveningKey,
  type EveningPlayer,
  type EveningWait,
} from './evening';
import type { MatchContext } from '../match.types';

const TTL_S = 6 * 3600;
/** Questions of a game that is played from a pack. */
const PACK_ITEMS = 5;
const MIN_PLAYERS = 2;

export interface EveningJob {
  roomId: string;
  eveningId: string;
  idx: number;
}

export interface EveningStart {
  modeId: string;
  quizId?: string;
  length?: BoardLength;
  /** Always null: a night plays the games' own content. */
  set?: string | null;
  itemCount?: number;
}

export interface EveningDeps {
  prisma: PrismaService;
  redis: Redis;
  flags: FeatureFlagService;
  realtime: RealtimeService;
  rooms: RoomService;
  rng: () => number;
  start: (
    hostUserId: string,
    roomId: string,
    opts: EveningStart,
  ) => Promise<{ matchId: string }>;
  schedule: (job: EveningJob, delayMs: number) => Promise<unknown>;
}

/**
 * Runs the night of a room: starts its games one after another and keeps its
 * table. Everything it knows is one record in Redis that changes only by
 * compare-and-set, so the timer and the host's button start one game, not two.
 */
export class EveningEngine {
  private readonly logger = new Logger(EveningEngine.name);

  constructor(private readonly d: EveningDeps) {
    this.d.redis.defineCommand('eveningCas', {
      numberOfKeys: 1,
      lua: `
        if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
        redis.call('SET', KEYS[1], ARGV[2], 'EX', ${TTL_S})
        return 1
      `,
    });
  }

  private async load(roomId: string) {
    const raw = await this.d.redis.get(eveningKey(roomId));
    return raw ? { raw, evening: JSON.parse(raw) as Evening } : null;
  }

  /** The room's night as its members see it, or null. */
  async view(roomId: string): Promise<Evening | null> {
    return (await this.load(roomId))?.evening ?? null;
  }

  /** Stores `next` over what `raw` was read from, and tells the room. */
  private async store(
    roomId: string,
    raw: string,
    next: Evening,
  ): Promise<string | null> {
    const text = JSON.stringify(next);
    const ok = await (
      this.d.redis as Redis & {
        eveningCas: (...a: string[]) => Promise<number>;
      }
    ).eveningCas(eveningKey(roomId), raw, text);
    if (ok !== 1) return null;
    this.tell(roomId, next);
    return text;
  }

  private tell(roomId: string, evening: Evening | null) {
    this.d.realtime.toRoom(roomId, 'room:evening', {
      roomId,
      evening,
      serverNow: Date.now(),
    });
  }

  /** The games an evening can be made of right now. */
  gamesOn(): EveningKey[] {
    return [
      ...GAMES.filter(
        (g) => g.room && this.d.flags.isExplicitlyEnabled(g.flag),
      ).map((g) => g.key),
      ...BOARD_GAMES.filter((g) =>
        this.d.flags.isExplicitlyEnabled(BOARD_FLAGS[g]),
      ),
    ];
  }

  // ─── The host ─────────────────────────────────────────────────────

  async begin(userId: string, roomId: string): Promise<{ matchId: string }> {
    const games = this.gamesOn();
    if (!this.d.flags.isExplicitlyEnabled(EVENING_FLAG) || games.length < 2)
      throw new ForbiddenException(coded('EVENING_OFF'));
    await this.d.rooms.assertHost(userId, roomId);
    if (await this.d.rooms.currentMatchId(roomId))
      throw new BadRequestException(coded('MATCH_RUNNING'));
    if ((await this.present(roomId)) < MIN_PLAYERS)
      throw new BadRequestException(coded('BOARD_PLAYERS'));
    const evening: Evening = {
      id: randomUUID(),
      state: 'playing',
      idx: 0,
      games: pickGames(games, this.d.rng).map((key) => ({
        key,
        matchId: null,
        places: null,
      })),
      table: [],
      nextAt: null,
      waiting: null,
    };
    const raw = JSON.stringify(evening);
    await this.d.redis.set(eveningKey(roomId), raw, 'EX', TTL_S);
    try {
      return { matchId: await this.play(userId, roomId, raw, evening) };
    } catch (err) {
      await this.drop(roomId);
      throw err;
    }
  }

  /** The next game now, without waiting for its time. */
  async next(userId: string, roomId: string): Promise<{ matchId: string }> {
    await this.d.rooms.assertHost(userId, roomId);
    const now = await this.load(roomId);
    if (!now || !['between', 'waiting'].includes(now.evening.state))
      throw new NotFoundException(coded('EVENING_OVER'));
    const matchId = await this.go(userId, roomId, now.raw, now.evening);
    if (!matchId) throw new BadRequestException(coded('MATCH_RUNNING'));
    return { matchId };
  }

  /** The night ends here: its table stands as it is, and a night with no game played is gone. */
  async stop(userId: string, roomId: string): Promise<void> {
    await this.d.rooms.assertHost(userId, roomId);
    for (let tries = 0; tries < 3; tries++) {
      const now = await this.load(roomId);
      if (!now || now.evening.state === 'done') return;
      if (!now.evening.table.length) return this.drop(roomId);
      const over: Evening = {
        ...now.evening,
        state: 'done',
        nextAt: null,
        waiting: null,
      };
      if (await this.store(roomId, now.raw, over)) return;
    }
  }

  /** Forgets the night: the host started something else, or closed its last page. */
  async drop(roomId: string): Promise<void> {
    if (await this.d.redis.del(eveningKey(roomId))) this.tell(roomId, null);
  }

  // ─── One game after another ───────────────────────────────────────

  private async present(roomId: string): Promise<number> {
    const [connected, members] = await Promise.all([
      this.d.rooms.connectedSet(roomId),
      this.d.prisma.roomMember.findMany({
        where: { roomId, leftAt: null, role: { not: 'SPECTATOR' } },
        select: { userId: true },
      }),
    ]);
    return members.filter((m) => connected.has(m.userId)).length;
  }

  /** What `room:start` is asked for this game: always its short version. */
  private async startOf(key: EveningKey): Promise<EveningStart> {
    const pack = gameByKey(key);
    if (!pack) return { modeId: key, length: 'SHORT', set: null };
    const quiz = await this.d.prisma.quiz.findFirst({
      where: {
        tags: { has: gameTag(pack.key) },
        // The game's own pack: an extra set is played only when it is picked.
        NOT: { tags: { hasSome: SET_TAGS } },
        status: 'UNLISTED',
        drawCount: { not: null },
        publishedVersion: { gt: 0 },
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (!quiz) throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    return { modeId: pack.modeSlug, quizId: quiz.id, itemCount: PACK_ITEMS };
  }

  /** Starts the game `evening.idx` names; `raw` is what the record holds. */
  private async play(
    hostUserId: string,
    roomId: string,
    raw: string,
    evening: Evening,
  ): Promise<string> {
    const game = evening.games[evening.idx];
    const { matchId } = await this.d.start(
      hostUserId,
      roomId,
      await this.startOf(game.key),
    );
    const games = evening.games.map((g, i) =>
      i === evening.idx ? { ...g, matchId } : g,
    );
    await this.store(roomId, raw, { ...evening, games });
    return matchId;
  }

  /** Claims the next game and starts it; null when another call got there first. */
  private async go(
    hostUserId: string,
    roomId: string,
    raw: string,
    evening: Evening,
  ): Promise<string | null> {
    const claimed: Evening = {
      ...evening,
      state: 'playing',
      nextAt: null,
      waiting: null,
    };
    const held = await this.store(roomId, raw, claimed);
    if (!held) return null;
    try {
      return await this.play(hostUserId, roomId, held, claimed);
    } catch (err) {
      await this.wait(roomId, held, claimed, 'start_failed');
      throw err;
    }
  }

  private wait(
    roomId: string,
    raw: string,
    evening: Evening,
    waiting: EveningWait,
  ) {
    return this.store(roomId, raw, {
      ...evening,
      state: 'waiting',
      nextAt: null,
      waiting,
    });
  }

  /** The next game's time has come. A job of a night that moved on does nothing. */
  async due(job: EveningJob): Promise<void> {
    const now = await this.load(job.roomId);
    if (
      !now ||
      now.evening.id !== job.eveningId ||
      now.evening.idx !== job.idx ||
      now.evening.state !== 'between'
    )
      return;
    const room = await this.d.prisma.room.findUnique({
      where: { id: job.roomId },
      select: { status: true, hostUserId: true },
    });
    if (!room || room.status === 'CLOSED') return this.drop(job.roomId);
    if (room.status === 'IN_MATCH') return;
    if ((await this.present(job.roomId)) < MIN_PLAYERS) {
      await this.wait(job.roomId, now.raw, now.evening, 'not_enough_players');
      return;
    }
    const connected = await this.d.rooms.connectedSet(job.roomId);
    const host = connected.has(room.hostUserId)
      ? room.hostUserId
      : await this.d.rooms.migrateHost(job.roomId, { connectedOnly: true });
    if (!host) {
      await this.wait(job.roomId, now.raw, now.evening, 'not_enough_players');
      return;
    }
    try {
      await this.go(host, job.roomId, now.raw, now.evening);
    } catch (err) {
      this.logger.warn(`evening ${job.roomId}: ${(err as Error).message}`);
    }
  }

  /**
   * A match is over. One of the night's goes in its table and calls the next
   * game; answers whether it was one.
   */
  async finished(
    ctx: MatchContext,
    players: EveningPlayer[],
  ): Promise<boolean> {
    try {
      return await this.close(ctx, players, BETWEEN_MS);
    } catch (err) {
      // Its own match is over and paid out whatever happens to the night.
      this.logger.warn(`evening ${ctx.meta.roomId}: ${(err as Error).message}`);
      return false;
    }
  }

  /** A match was stopped: by its host, who wants the next one, or because everyone had gone. */
  async aborted(ctx: MatchContext, endedBy?: string): Promise<void> {
    if (!endedBy) {
      const now = await this.load(ctx.meta.roomId);
      if (now && this.holds(now.evening, ctx.meta.id))
        await this.drop(ctx.meta.roomId);
      return;
    }
    await this.close(ctx, [], SKIP_MS);
  }

  private holds(evening: Evening, matchId: string) {
    return evening.games[evening.idx]?.matchId === matchId;
  }

  private async close(
    ctx: MatchContext,
    players: EveningPlayer[],
    delayMs: number,
  ): Promise<boolean> {
    const { id: matchId, roomId } = ctx.meta;
    for (let tries = 0; tries < 3; tries++) {
      const now = await this.load(roomId);
      if (!now || !this.holds(now.evening, matchId)) return false;
      const { evening } = now;
      const places = placesOf(players);
      const idx = evening.idx + 1;
      // Stopped while this game was running: it still counts, and nothing follows it.
      const over = idx >= evening.games.length || evening.state === 'done';
      const next: Evening = {
        ...evening,
        idx: over ? evening.games.length : idx,
        state: over ? 'done' : 'between',
        games: evening.games.map((g, i) =>
          i === evening.idx ? { ...g, places } : g,
        ),
        table: addPlaces(evening.table, players, places),
        nextAt: over ? null : Date.now() + delayMs,
        waiting: null,
      };
      if (!(await this.store(roomId, now.raw, next))) continue;
      if (!over)
        await this.d.schedule({ roomId, eveningId: evening.id, idx }, delayMs);
      return true;
    }
    return false;
  }
}
