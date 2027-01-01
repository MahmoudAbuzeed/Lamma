import { watchChannel } from '../moderation/room-watch.service';
import { BeforeApplicationShutdown, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from './realtime.service';
import { RoomService } from '../room/room.service';
import { MatchEngine } from '../match/match.engine';
import type { BoardInk, BoardMove } from '../match/board/board.engine';
import { ShowdownService } from '../showdown/showdown.service';
import { RedisService } from '../redis/redis.service';
import { PushService } from '../push/push.service';
import { ModerationService } from '../moderation/moderation.service';
import { runInBackground } from '../common/utils/run-in-background';
import { sessionsRevokedKey } from '../auth/auth.service';
import type { AnswerPayload } from '../quiz/quiz-document';
import type { FinaleDifficulty } from '../match/match.types';
import type { DifficultyChoice } from '../mode/difficulty';
import type { AnswerWay, BoardLength, PartyFlow } from '../mode/mode-rules';
import { Locale, resolveLocale, t } from '../i18n';
import {
  isReactionKind,
  REACTION_KINDS,
  REACTION_RATE,
} from '../room/reactions';
import { fail, fromError } from './ack';
import type { Ack } from './ack';

interface SocketData {
  userId: string;
  name: string;
  locale: Locale;
  roomId?: string;
  /**
   * The room a moderator watches unseen (`mod:watch`): the socket hears the
   * room, but is no member, not connected there and never announced.
   */
  watching?: string;
  rtt: number;
  heartbeat?: NodeJS.Timeout;
  bucket: { tokens: number; at: number };
  answerBucket: { tokens: number; at: number };
  reactionBucket: { tokens: number; at: number };
}

type GameSocket = Socket<any, any, any, SocketData>;

/** A proposal is an answer payload; nothing an input sends comes near this. */
const SUGGESTION_MAX_CHARS = 2048;

function refill(
  b: { tokens: number; at: number },
  rate: number,
  cap: number,
): boolean {
  const now = Date.now();
  b.tokens = Math.min(cap, b.tokens + ((now - b.at) / 1000) * rate);
  b.at = now;
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}

/**
 * The single realtime namespace. Auth on handshake, per-socket rate limits,
 * every handler returns an ack `{ ok, ... }`. Broadcasts go through the Redis
 * adapter so any task can reach any socket.
 */
@WebSocketGateway({ namespace: '/game' })
export class GameGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    BeforeApplicationShutdown
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(GameGateway.name);

  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly rooms: RoomService,
    private readonly engine: MatchEngine,
    private readonly showdown: ShowdownService,
    private readonly redis: RedisService,
    private readonly push: PushService,
    private readonly moderation: ModerationService,
  ) {}

  afterInit(server: Server) {
    this.realtime.attach(server);
    // Socket count per task: the autoscaling signal (published to CloudWatch by the metrics service).
    setInterval(() => {
      const sockets = (server as unknown as { sockets?: Map<string, unknown> })
        .sockets;
      const n = sockets && typeof sockets.size === 'number' ? sockets.size : 0;
      this.realtime.lastSocketCount = n;
    }, 10_000).unref();
  }

  /** SIGTERM: tell clients to reconnect elsewhere, then let the ALB drain. */
  async beforeApplicationShutdown() {
    this.server?.emit('server:restart', {
      inSeconds: 5,
      serverNow: Date.now(),
    });
    const graceMs = Number(process.env.SHUTDOWN_GRACE_MS ?? 2_000);
    if (graceMs > 0) await new Promise((r) => setTimeout(r, graceMs));
    this.server?.disconnectSockets(true);
  }

  async handleConnection(client: GameSocket) {
    try {
      const auth = client.handshake.auth as { token?: string } | undefined;
      const header = client.handshake.headers?.authorization;
      const token = auth?.token ?? header?.replace(/^Bearer /i, '');
      if (!token) throw new Error('missing token');
      const payload = this.jwt.verify<{
        sub: string;
        typ?: string;
        iat?: number;
      }>(token);
      if (payload.typ === 'refresh') throw new Error('refresh token');
      const [user, revokedAt] = await Promise.all([
        this.prisma.user.findUnique({
          where: { id: payload.sub },
          select: {
            id: true,
            name: true,
            isBanned: true,
            banReason: true,
            isEmailVerified: true,
            locale: true,
          },
        }),
        this.redis.client.get(sessionsRevokedKey(payload.sub)),
      ]);
      if (!user) throw new Error('user unavailable');
      // Before the sign-out check: a ban signs the account out too, and the
      // app shows the ban, not the sign-in screen.
      if (user.isBanned) {
        const locale = resolveLocale({
          userLocale: user.locale,
          acceptLanguage: client.handshake.headers['accept-language'],
        });
        client.emit('error', {
          code: user.banReason
            ? 'ACCOUNT_SUSPENDED_REASON'
            : 'ACCOUNT_SUSPENDED',
          message: user.banReason
            ? t(locale, 'errors.ACCOUNT_SUSPENDED_REASON', {
                reason: user.banReason,
              })
            : t(locale, 'errors.ACCOUNT_SUSPENDED'),
          reason: 'banned',
          banReason: user.banReason,
        });
        client.disconnect(true);
        return;
      }
      if (revokedAt && (payload.iat ?? 0) * 1000 < Number(revokedAt))
        throw new Error('session signed out');
      if (!user.isEmailVerified) throw new Error('email not verified');
      client.data.userId = user.id;
      client.data.name = user.name;
      client.data.locale = resolveLocale({
        userLocale: user.locale,
        acceptLanguage: client.handshake.headers['accept-language'],
      });
      client.data.rtt = 0;
      client.data.bucket = { tokens: 20, at: Date.now() };
      client.data.answerBucket = { tokens: 5, at: Date.now() };
      client.data.reactionBucket = {
        tokens: REACTION_RATE.burst,
        at: Date.now(),
      };
      await client.join(`user:${user.id}`);
      await this.realtime.setPresence(user.id, { status: 'online' });
      client.data.heartbeat = setInterval(
        () => void this.realtime.touchPresence(user.id),
        25_000,
      );
      client.emit('hello', {
        userId: user.id,
        serverNow: Date.now(),
        recovered: client.recovered,
      });
      if (client.recovered && client.data.roomId) {
        await this.rooms.markConnected(client.data.roomId, user.id, true);
        const matchId = await this.rooms.currentMatchId(client.data.roomId);
        if (matchId) await this.engine.onReconnect(matchId, user.id);
      }
    } catch (err) {
      const locale = resolveLocale({
        acceptLanguage: client.handshake.headers['accept-language'],
      });
      client.emit('error', {
        code: 'UNAUTHORIZED',
        message: t(locale, 'errors.UNAUTHORIZED'),
        reason: (err as Error).message,
      });
      client.disconnect(true);
    }
  }

  async handleDisconnect(client: GameSocket) {
    if (client.data.heartbeat) clearInterval(client.data.heartbeat);
    const { userId, roomId } = client.data;
    if (!userId) return;
    if (roomId) {
      await this.rooms.markConnected(roomId, userId, false);
      this.server.to(`room:${roomId}`).emit('room:presence', {
        userId,
        connected: false,
        serverNow: Date.now(),
      });
      const matchId = await this.rooms.currentMatchId(roomId);
      if (matchId) await this.engine.onDisconnect(matchId, userId);
      else await this.rooms.onMemberGoneDuringRematch(roomId, userId);
    }
    await this.showdown.cancel(userId);
    await this.realtime.clearPresence(userId);
  }

  private guard(client: GameSocket, answer = false): Ack | null {
    if (!client.data.userId) return fail(client.data.locale, 'UNAUTHORIZED');
    if (!refill(client.data.bucket, 20, 20))
      return fail(client.data.locale, 'RATE_LIMITED');
    if (answer && !refill(client.data.answerBucket, 5, 5))
      return fail(client.data.locale, 'RATE_LIMITED');
    return null;
  }

  // ─── Rooms ────────────────────────────────────────────────────────

  @SubscribeMessage('room:join')
  async join(
    @ConnectedSocket() client: GameSocket,
    @MessageBody()
    body: { roomId?: string; code?: string; inviteCode?: string },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    try {
      const roomId =
        body?.roomId ??
        (body?.code ? (await this.rooms.byCode(body.code)).id : undefined);
      if (!roomId)
        return fail(client.data.locale, 'BAD_REQUEST', undefined, {
          details: ['roomId or code required'],
        });
      if (client.data.roomId && client.data.roomId !== roomId)
        await this.leave(client, { roomId: client.data.roomId });
      if (client.data.watching) {
        if (client.data.watching !== roomId)
          await this.stopHearing(client, client.data.watching);
        else await client.leave(watchChannel(roomId));
        client.data.watching = undefined;
      }
      const state = await this.rooms.join(
        client.data.userId,
        roomId,
        body?.inviteCode ?? body?.code,
      );
      await client.join(`room:${roomId}`);
      client.data.roomId = roomId;
      await this.realtime.setPresence(client.data.userId, {
        status: 'in_room',
        roomId,
      });
      const me =
        state.players.find((p) => p.userId === client.data.userId) ??
        state.spectators.find((p) => p.userId === client.data.userId);
      client
        .to(`room:${roomId}`)
        .emit('room:player_joined', { player: me, serverNow: Date.now() });
      let match: unknown = null;
      if (state.room.currentMatchId) {
        await this.engine.addParticipant(
          state.room.currentMatchId,
          client.data.userId,
          me?.role !== 'SPECTATOR',
        );
        // Entering a pinned room everyone left can make this player its host.
        if (state.room.ownerUserId)
          await this.engine.setHost(
            state.room.currentMatchId,
            state.room.hostUserId,
          );
        match = await this.engine.snapshot(
          state.room.currentMatchId,
          client.data.userId,
        );
      }
      return { ok: true, snapshot: state, match };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  /**
   * A super admin watches a reported room unseen: the socket joins the room's channel
   * and hears what a spectator hears, with no member row, no presence and no
   * event to anyone. It can send nothing the room would see: every room and
   * match event checks membership. The ack carries a hidden, listen-only call
   * seat. Audited.
   */
  @SubscribeMessage('mod:watch')
  async watch(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { roomId: string },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    if (typeof body?.roomId !== 'string')
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['roomId required'],
      });
    try {
      if (!(await this.moderation.isSuperAdmin(client.data.userId)))
        return fail(client.data.locale, 'SUPER_ADMIN_REQUIRED');
      if (client.data.roomId === body.roomId)
        return fail(client.data.locale, 'ALREADY_IN_ROOM');
      const view = await this.moderation.watch(
        client.data.userId,
        body.roomId,
        'socket',
      );
      if (client.data.roomId)
        await this.leave(client, { roomId: client.data.roomId });
      if (client.data.watching && client.data.watching !== body.roomId)
        await this.stopHearing(client, client.data.watching);
      await client.join([`room:${body.roomId}`, watchChannel(body.roomId)]);
      client.data.watching = body.roomId;
      return {
        ok: true,
        snapshot: view.room,
        match: view.match,
        until: view.until,
        livekit: await this.moderation.watchCallToken(
          client.data.userId,
          body.roomId,
          view.until,
        ),
      };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  @SubscribeMessage('mod:unwatch')
  async unwatch(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { roomId?: string },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    const roomId = body?.roomId ?? client.data.watching;
    if (roomId && client.data.watching === roomId) {
      await this.stopHearing(client, roomId);
      client.data.watching = undefined;
    }
    return { ok: true };
  }

  private async stopHearing(client: GameSocket, roomId: string) {
    await client.leave(`room:${roomId}`);
    await client.leave(watchChannel(roomId));
  }

  @SubscribeMessage('room:leave')
  async leave(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { roomId: string },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    const roomId = body?.roomId ?? client.data.roomId ?? client.data.watching;
    if (!roomId) return { ok: true };
    // A watcher was never in the room: leaving must not announce them.
    if (client.data.watching === roomId && client.data.roomId !== roomId)
      return this.unwatch(client, { roomId });
    try {
      const matchId = await this.rooms.currentMatchId(roomId);
      if (matchId) await this.engine.onDisconnect(matchId, client.data.userId);
      const left = await this.rooms.leave(client.data.userId, roomId);
      // The room has a new host already; a running match must not wait for
      // its own host check to let that player run it.
      if (matchId && left.newHostUserId)
        await this.engine.setHost(matchId, left.newHostUserId);
      await client.leave(`room:${roomId}`);
      if (client.data.roomId === roomId) client.data.roomId = undefined;
      this.server.to(`room:${roomId}`).emit('room:player_left', {
        userId: client.data.userId,
        serverNow: Date.now(),
      });
      await this.realtime.setPresence(client.data.userId, { status: 'online' });
      return { ok: true };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  /**
   * `{ roomId, patch }`; a flat body (`{ roomId, modeId, autoRematch }`) is read
   * as the patch, and `modeId`/`quizId` as `nextModeId`/`nextQuizId`.
   */
  @SubscribeMessage('room:settings')
  async settings(
    @ConnectedSocket() client: GameSocket,
    @MessageBody()
    body: { roomId?: string; patch?: Record<string, unknown> } & Record<
      string,
      unknown
    >,
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    const roomId = body?.roomId ?? client.data.roomId;
    if (!roomId)
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['roomId required'],
      });
    try {
      const settings = await this.rooms.updateSettings(
        client.data.userId,
        roomId,
        settingsPatch(body),
      );
      return { ok: true, settings };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  @SubscribeMessage('room:kick')
  async kick(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { roomId: string; userId: string },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    try {
      await this.rooms.kick(client.data.userId, body.roomId, body.userId);
      const sockets = await this.server
        .in(`user:${body.userId}`)
        .fetchSockets();
      for (const s of sockets) void s.leave(`room:${body.roomId}`);
      return { ok: true };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  @SubscribeMessage('room:promote')
  async promote(
    @ConnectedSocket() client: GameSocket,
    @MessageBody()
    body: { roomId: string; userId: string; role: 'PLAYER' | 'SPECTATOR' },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    try {
      const res = await this.rooms.promote(
        client.data.userId,
        body.roomId,
        body.userId,
        body.role,
      );
      const matchId = await this.rooms.currentMatchId(body.roomId);
      if (matchId) await this.engine.setRole(matchId, body.userId, body.role);
      return { ok: true, ...res };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  /** A player takes a side for Aflam (`team: null` leaves it); the host may place anyone. */
  @SubscribeMessage('room:team')
  async team(
    @ConnectedSocket() client: GameSocket,
    @MessageBody()
    body: { roomId: string; team: 0 | 1 | null; userId?: string },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    if (!body?.roomId || body.team === undefined)
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['roomId, team required'],
      });
    try {
      const teams = await this.rooms.setTeam(
        client.data.userId,
        body.roomId,
        body.team,
        typeof body.userId === 'string' ? body.userId : undefined,
      );
      return { ok: true, teams };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  /** The host deals the sides at random (`shuffle`) or empties them (`clear`). */
  @SubscribeMessage('room:teams')
  async teams(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { roomId: string; action: 'shuffle' | 'clear' },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    if (!body?.roomId || typeof body.action !== 'string')
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['roomId, action required'],
      });
    try {
      return {
        ok: true,
        ...(await this.rooms.arrangeTeams(
          client.data.userId,
          body.roomId,
          body.action,
        )),
      };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  /** A side's captain, or the host, names the side or hands the armband over. */
  @SubscribeMessage('room:team_edit')
  async teamEdit(
    @ConnectedSocket() client: GameSocket,
    @MessageBody()
    body: {
      roomId: string;
      team: 0 | 1;
      name?: string | null;
      captainId?: string;
    },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    const named = body?.name === null || typeof body?.name === 'string';
    const handed = typeof body?.captainId === 'string';
    if (!body?.roomId || body.team === undefined || (!named && !handed))
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['roomId, team and name or captainId required'],
      });
    try {
      return {
        ok: true,
        ...(await this.rooms.editTeam(
          client.data.userId,
          body.roomId,
          body.team,
          {
            ...(named && { name: body.name }),
            ...(handed && { captainId: body.captainId }),
          },
        )),
      };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  @SubscribeMessage('room:start')
  async start(
    @ConnectedSocket() client: GameSocket,
    @MessageBody()
    body: {
      roomId: string;
      /** Every mode but Aflam and the board games plays a quiz. */
      quizId?: string;
      modeId: string;
      kind?: 'ROOM' | 'LIVE5';
      difficulty?: DifficultyChoice;
      itemCount?: number;
      itemSeconds?: number;
      partyFlow?: PartyFlow;
      hostPlays?: boolean;
      answerWay?: AnswerWay;
      targetScore?: number;
      actSeconds?: number;
      length?: BoardLength;
      /** An extra set of a game with no quiz; absent falls back to the room's pick. */
      set?: string | null;
    },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    try {
      const res = await this.engine.start(client.data.userId, body.roomId, {
        quizId: body.quizId,
        modeId: body.modeId,
        kind: body.kind,
        difficulty: body.difficulty,
        itemCount: body.itemCount,
        itemSeconds: body.itemSeconds,
        partyFlow: body.partyFlow,
        hostPlays: body.hostPlays,
        answerWay: body.answerWay,
        targetScore: body.targetScore,
        actSeconds: body.actSeconds,
        length: body.length,
        set: body.set,
      });
      runInBackground(
        this.push.notifyMatchStarting(body.roomId, res.matchId),
        'push.match_starting',
      );
      return { ok: true, ...res };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  /** Between two games of a night the host starts the next one now, or ends it there. */
  @SubscribeMessage('room:evening')
  async evening(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { roomId: string; action: 'next' | 'stop' },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    if (!body?.roomId || !['next', 'stop'].includes(body.action))
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['roomId, action next or stop required'],
      });
    try {
      const { userId } = client.data;
      if (body.action === 'next')
        return {
          ok: true,
          ...(await this.engine.evening.next(userId, body.roomId)),
        };
      await this.engine.evening.stop(userId, body.roomId);
      return { ok: true };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  /** Alias of `room:ping`. */
  @SubscribeMessage('match:ping')
  matchPing(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { t?: number; rtt?: number },
  ): Ack {
    return this.ping(client, body);
  }

  @SubscribeMessage('room:ping')
  ping(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { t?: number; rtt?: number },
  ): Ack {
    if (typeof body?.rtt === 'number')
      client.data.rtt = Math.max(0, Math.min(400, body.rtt));
    return { ok: true, t: body?.t ?? null, serverNow: Date.now() };
  }

  /** Something small thrown at one player (`toUserId`) or at the whole room. */
  @SubscribeMessage('room:react')
  async react(
    @ConnectedSocket() client: GameSocket,
    @MessageBody()
    body: { roomId?: string; kind?: string; toUserId?: string | null },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    if (
      !refill(
        client.data.reactionBucket,
        REACTION_RATE.perSecond,
        REACTION_RATE.burst,
      )
    )
      return fail(client.data.locale, 'RATE_LIMITED');
    const roomId = body?.roomId ?? client.data.roomId;
    const to = body?.toUserId ?? null;
    const details = [
      ...(roomId ? [] : ['roomId required']),
      ...(isReactionKind(body?.kind)
        ? []
        : [`kind must be one of ${REACTION_KINDS.join(', ')}`]),
      ...(to === null || (typeof to === 'string' && to !== client.data.userId)
        ? []
        : ['toUserId must be another player']),
    ];
    if (!roomId || !isReactionKind(body?.kind) || details.length)
      return fail(client.data.locale, 'BAD_REQUEST', undefined, { details });
    try {
      const res = await this.rooms.react(
        client.data.userId,
        roomId,
        body.kind,
        to,
      );
      return { ok: true, ...res };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  @SubscribeMessage('media:state')
  mediaState(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { roomId: string; mic: boolean; cam: boolean },
  ): Ack {
    const g = this.guard(client);
    if (g) return g;
    if (body?.roomId && client.data.roomId === body.roomId) {
      client.to(`room:${body.roomId}`).emit('media:state', {
        userId: client.data.userId,
        mic: !!body.mic,
        cam: !!body.cam,
        serverNow: Date.now(),
      });
    }
    return { ok: true };
  }

  // ─── Match ────────────────────────────────────────────────────────

  @SubscribeMessage('match:answer')
  async answer(
    @ConnectedSocket() client: GameSocket,
    @MessageBody()
    body: {
      matchId: string;
      itemIdx: number;
      seq: number;
      answerId: string;
      payload: AnswerPayload;
      wager?: number;
    },
  ): Promise<Ack> {
    const g = this.guard(client, true);
    if (g) return g;
    if (
      !body?.matchId ||
      typeof body.itemIdx !== 'number' ||
      typeof body.seq !== 'number' ||
      typeof body.answerId !== 'string' ||
      !body.payload
    )
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['matchId, itemIdx, seq, answerId, payload required'],
      });
    try {
      const res = await this.engine.answer(
        body.matchId,
        client.data.userId,
        {
          itemIdx: body.itemIdx,
          seq: body.seq,
          answerId: body.answerId.slice(0, 64),
          payload: body.payload,
          ...(body.wager != null && { wager: Number(body.wager) }),
        },
        client.data.rtt,
      );
      return { ok: true, ...res };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  /** Teams: a member proposes an answer to their own side (`payload: null` takes it back). */
  @SubscribeMessage('match:suggest')
  async suggest(
    @ConnectedSocket() client: GameSocket,
    @MessageBody()
    body: {
      matchId: string;
      itemIdx: number;
      seq: number;
      payload: AnswerPayload | null;
    },
  ): Promise<Ack> {
    const g = this.guard(client, true);
    if (g) return g;
    if (
      !body?.matchId ||
      typeof body.itemIdx !== 'number' ||
      typeof body.seq !== 'number' ||
      body.payload === undefined ||
      (body.payload !== null && typeof body.payload !== 'object') ||
      JSON.stringify(body.payload).length > SUGGESTION_MAX_CHARS
    )
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['matchId, itemIdx, seq, payload required'],
      });
    try {
      const res = await this.engine.teamPlay.suggest(
        body.matchId,
        client.data.userId,
        { itemIdx: body.itemIdx, seq: body.seq, payload: body.payload },
        client.data.rtt,
      );
      return { ok: true, ...res };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  @SubscribeMessage('match:focus')
  async focus(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { matchId: string; focused: boolean; awayMs?: number },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    if (!body?.matchId || typeof body.focused !== 'boolean')
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['matchId and focused (boolean) required'],
      });
    try {
      const res = await this.engine.focus(body.matchId, client.data.userId, {
        focused: body.focused,
        awayMs: Number(body.awayMs) || 0,
      });
      return { ok: true, ...res };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  @SubscribeMessage('match:buzz')
  async buzz(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { matchId: string; itemIdx: number },
  ): Promise<Ack> {
    const g = this.guard(client, true);
    if (g) return g;
    try {
      return {
        ok: true,
        ...(await this.engine.buzz(
          body.matchId,
          client.data.userId,
          body.itemIdx,
        )),
      };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  @SubscribeMessage('match:wager')
  async wager(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { matchId: string; itemIdx: number; points: number },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    try {
      const res = await this.engine.wager(
        body.matchId,
        client.data.userId,
        body.itemIdx,
        Number(body.points),
      );
      return {
        ok: true,
        accepted: res.ok,
        wager: res.wager ?? null,
        ...(res.remaining && { remaining: res.remaining }),
      };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  // ─── Party (host-paced) ───────────────────────────────────────────

  @SubscribeMessage('match:next')
  async next(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { matchId: string; phaseSeq?: number },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    if (!body?.matchId)
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['matchId required'],
      });
    try {
      const res =
        typeof body.phaseSeq === 'number'
          ? await this.engine.next(
              body.matchId,
              client.data.userId,
              body.phaseSeq,
            )
          : await this.engine.next(body.matchId, client.data.userId);
      return { ok: true, ...res };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  /** Host: stop the match for everyone; the room goes back to its lobby. */
  @SubscribeMessage('match:end')
  async end(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { matchId: string },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    if (!body?.matchId)
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['matchId required'],
      });
    try {
      const res = await this.engine.end(body.matchId, client.data.userId);
      return { ok: true, ...res };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  @SubscribeMessage('match:override')
  async override(
    @ConnectedSocket() client: GameSocket,
    @MessageBody()
    body: {
      matchId: string;
      itemIdx: number;
      userId: string;
      isCorrect: boolean;
    },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    if (
      !body?.matchId ||
      typeof body.itemIdx !== 'number' ||
      typeof body.userId !== 'string' ||
      typeof body.isCorrect !== 'boolean'
    )
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['matchId, itemIdx, userId, isCorrect required'],
      });
    try {
      return {
        ok: true,
        ...(await this.engine.override(body.matchId, client.data.userId, {
          itemIdx: body.itemIdx,
          userId: body.userId,
          isCorrect: body.isCorrect,
        })),
      };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  // ─── Aflam ────────────────────────────────────────────────────────

  private aflamBody(
    client: GameSocket,
    body: { matchId?: unknown; turnIdx?: unknown } | undefined,
  ): Ack | null {
    if (typeof body?.matchId === 'string' && Number.isInteger(body.turnIdx))
      return null;
    return fail(client.data.locale, 'BAD_REQUEST', undefined, {
      details: ['matchId, turnIdx required'],
    });
  }

  @SubscribeMessage('match:aflam_suggest')
  async aflamSuggest(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { matchId: string; turnIdx: number },
  ): Promise<Ack> {
    const g = this.guard(client) ?? this.aflamBody(client, body);
    if (g) return g;
    try {
      return {
        ok: true,
        ...(await this.engine.aflam.suggest(
          body.matchId,
          client.data.userId,
          body.turnIdx,
        )),
      };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  @SubscribeMessage('match:aflam_pick')
  async aflamPick(
    @ConnectedSocket() client: GameSocket,
    @MessageBody()
    body: {
      matchId: string;
      turnIdx: number;
      titleId?: string;
      title?: string;
      kind?: string;
      origin?: string;
    },
  ): Promise<Ack> {
    const g = this.guard(client) ?? this.aflamBody(client, body);
    if (g) return g;
    if (typeof body.titleId !== 'string' && typeof body.title !== 'string')
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['titleId or title required'],
      });
    try {
      return {
        ok: true,
        ...(await this.engine.aflam.pick(body.matchId, client.data.userId, {
          turnIdx: body.turnIdx,
          ...(typeof body.titleId === 'string'
            ? { titleId: body.titleId }
            : { title: body.title, kind: body.kind, origin: body.origin }),
        })),
      };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  @SubscribeMessage('match:aflam_guess')
  async aflamGuess(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { matchId: string; turnIdx: number; text: string },
  ): Promise<Ack> {
    const g = this.guard(client, true) ?? this.aflamBody(client, body);
    if (g) return g;
    if (typeof body.text !== 'string')
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['text required'],
      });
    try {
      return {
        ok: true,
        ...(await this.engine.aflam.guess(body.matchId, client.data.userId, {
          turnIdx: body.turnIdx,
          text: body.text,
        })),
      };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  @SubscribeMessage('match:aflam_correct')
  async aflamCorrect(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { matchId: string; turnIdx: number; userId?: string },
  ): Promise<Ack> {
    const g = this.guard(client) ?? this.aflamBody(client, body);
    if (g) return g;
    try {
      return {
        ok: true,
        ...(await this.engine.aflam.correct(body.matchId, client.data.userId, {
          turnIdx: body.turnIdx,
          ...(typeof body.userId === 'string' && { userId: body.userId }),
        })),
      };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  @SubscribeMessage('match:aflam_pass')
  async aflamPass(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { matchId: string; turnIdx: number },
  ): Promise<Ack> {
    const g = this.guard(client) ?? this.aflamBody(client, body);
    if (g) return g;
    try {
      return {
        ok: true,
        ...(await this.engine.aflam.pass(body.matchId, client.data.userId, {
          turnIdx: body.turnIdx,
        })),
      };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  @SubscribeMessage('match:aflam_override')
  async aflamOverride(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { matchId: string; turnIdx: number; guessed: boolean },
  ): Promise<Ack> {
    const g = this.guard(client) ?? this.aflamBody(client, body);
    if (g) return g;
    try {
      return {
        ok: true,
        ...(await this.engine.aflam.override(body.matchId, client.data.userId, {
          turnIdx: body.turnIdx,
          guessed: body.guessed,
        })),
      };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  // ─── Games with no quiz ───────────────────────────────────────────

  /** A move on the board in play: a picture, a place on a photo, or a card. */
  @SubscribeMessage('match:board_move')
  async boardMove(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { matchId: string } & BoardMove,
  ): Promise<Ack> {
    const g = this.guard(client, true);
    if (g) return g;
    if (typeof body?.matchId !== 'string' || !Number.isInteger(body.round))
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['matchId, round required'],
      });
    try {
      return {
        ok: true,
        ...(await this.engine.boards.move(body.matchId, client.data.userId, {
          round: body.round,
          symbol: body.symbol,
          x: body.x,
          y: body.y,
          card: body.card,
          text: body.text,
        })),
      };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  /** Draw and guess: a piece of the drawing, from the player whose turn it is. */
  @SubscribeMessage('match:draw')
  async draw(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { matchId: string } & BoardInk,
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    if (typeof body?.matchId !== 'string' || !Number.isInteger(body.round))
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['matchId, round required'],
      });
    try {
      return {
        ok: true,
        ...(await this.engine.boards.draw(body.matchId, client.data.userId, {
          round: body.round,
          lines: body.lines,
          undo: body.undo,
          clear: body.clear,
        })),
      };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  /** Draw and guess: another word, or the end of this turn. */
  @SubscribeMessage('match:draw_turn')
  async drawTurn(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { matchId: string; round: number; action: string },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    if (
      typeof body?.matchId !== 'string' ||
      !Number.isInteger(body.round) ||
      (body.action !== 'change' && body.action !== 'skip')
    )
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['matchId, round and action (change | skip) required'],
      });
    try {
      return {
        ok: true,
        ...(await this.engine.boards.drawTurn(
          body.matchId,
          client.data.userId,
          { round: body.round, action: body.action },
        )),
      };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  @SubscribeMessage('match:vote')
  async vote(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { matchId: string; difficulty: string },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    if (!body?.matchId || !['EASY', 'MEDIUM', 'HARD'].includes(body.difficulty))
      return fail(client.data.locale, 'BAD_REQUEST', undefined, {
        details: ['matchId and difficulty (EASY | MEDIUM | HARD) required'],
      });
    try {
      const res = await this.engine.vote(
        body.matchId,
        client.data.userId,
        body.difficulty as FinaleDifficulty,
      );
      return { ok: true, accepted: res.ok };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  /** Alias of `match:resync`. */
  @SubscribeMessage('match:sync')
  sync(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { matchId: string; lastSeq?: number },
  ): Promise<Ack> {
    return this.resync(client, body);
  }

  @SubscribeMessage('match:resync')
  async resync(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { matchId: string; lastSeq?: number },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    try {
      return {
        ok: true,
        snapshot: await this.engine.snapshot(body.matchId, client.data.userId),
      };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  @SubscribeMessage('match:media_ready')
  async mediaReady(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { matchId: string; itemIdx: number },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    // Readiness is counted per sender; a watcher must not open a question.
    if (client.data.watching) return { ok: true };
    try {
      await this.engine.mediaReady(
        body.matchId,
        client.data.userId,
        body.itemIdx,
      );
      return { ok: true };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  // ─── Showdown ─────────────────────────────────────────────────────

  @SubscribeMessage('showdown:queue')
  async showdownQueue(
    @ConnectedSocket() client: GameSocket,
    @MessageBody() body: { quizId?: string; lang?: string },
  ): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    try {
      return {
        ok: true,
        ...(await this.showdown.enqueue(client.data.userId, {
          quizId: body?.quizId,
          lang: body?.lang ?? client.data.locale,
        })),
      };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }

  @SubscribeMessage('showdown:cancel')
  async showdownCancel(@ConnectedSocket() client: GameSocket): Promise<Ack> {
    const g = this.guard(client);
    if (g) return g;
    try {
      return { ok: true, ...(await this.showdown.cancel(client.data.userId)) };
    } catch (err) {
      return fromError(err, client.data.locale);
    }
  }
}

/** The `room:settings` patch, from `{ patch }` or a flat body. */
export function settingsPatch(
  body: { patch?: Record<string, unknown> } & Record<string, unknown>,
): Record<string, unknown> {
  const raw: Record<string, unknown> =
    body?.patch ??
    Object.fromEntries(
      Object.entries(body ?? {}).filter(([k]) => k !== 'roomId'),
    );
  const { modeId, quizId, ...rest } = raw;
  return {
    ...rest,
    ...(modeId !== undefined && { nextModeId: modeId }),
    ...(quizId !== undefined && { nextQuizId: quizId }),
  };
}
