import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  JoinRequestStatus,
  MemberRole,
  Prisma,
  Room,
  RoomStatus,
} from '@prisma/client';
import { randomBytes, randomInt } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { JsonSchemaService } from '../common/schema/json-schema.service';
import { RealtimeService } from '../realtime/realtime.service';
import { EntitlementService } from '../subscription/entitlement.service';
import { PushService } from '../push/push.service';
import { CallRoomsService } from '../livekit/call-rooms.service';
import { CreateRoomDto, RoomSettingsDto } from './dto/room.dto';
import { coded, DEFAULT_LOCALE, toLocale } from '../i18n';
import { recordServerEvent } from '../analytics/server-events';
import { voiceById } from '../tts/voices';
import type { DifficultyChoice } from '../mode/difficulty';
import type { PartyFlow } from '../mode/mode-rules';
import type { AflamTeam } from '../match/aflam/aflam.types';
import { isAflamTeam } from '../match/aflam/aflam-turns';
import {
  TEAM_NAME_MAX,
  TEAM_SIDES,
  cleanTeamName,
  shuffleSides,
  teamInfo,
  teamNameProblem,
} from '../match/team-play/team-play';
import type { TeamInfo } from '../match/team-play/team-play.types';
import { checkContent } from '../content-policy/content-policy';
import { violationOf } from '../content-policy/policy-report';
import { quranIndex } from '../content-policy/quran-corpus';

export interface RoomSettings {
  /** Player seats; `null` is no limit, which the server ceiling still bounds. */
  maxPlayers: number | null;
  maxSpectators: number;
  videoEnabled: boolean;
  allowLateJoin: boolean;
  lang: string;
  hostVoice?: string;
  autoRematch?: boolean;
  /** A private room on the home list (`Room.listed`); public rooms always are. */
  listed?: boolean;
  /** Lobby preview of what the host will start; `room:start` is still authoritative. */
  nextQuizId?: string | null;
  nextModeId?: string | null;
  /** The level the host will start at; RANDOM is drawn at `room:start`. */
  nextDifficulty?: DifficultyChoice | null;
  /** Start options of the next match; a rematch reads them again. */
  nextItemCount?: number | null;
  nextItemSeconds?: number | null;
  nextPartyFlow?: PartyFlow | null;
  nextHostPlays?: boolean | null;
  /** Start options of the next Aflam match. */
  nextTargetScore?: number | null;
  nextActSeconds?: number | null;
}

export const DEFAULT_ROOM_SETTINGS: RoomSettings = {
  maxPlayers: 8,
  maxSpectators: 50,
  videoEnabled: true,
  allowLateJoin: true,
  lang: DEFAULT_LOCALE,
  autoRematch: false,
  listed: true,
};

/** How long a player the host turned down waits before asking again. */
/** Fail-closed: the home list and join requests wait for the app's screens. */
export const ROOM_LOBBY_FLAG = 'room_lobby';
export const JOIN_REQUEST_COOLDOWN_MS = 10 * 60_000;

/** What a player may do about a room on the home list. */
export type LobbyAccess =
  'OPEN' | 'MEMBER' | 'REQUEST' | 'PENDING' | 'APPROVED' | 'REJECTED';

/** A request as its room's host sees it. */
export interface JoinRequestView {
  id: string;
  user: {
    id: string;
    name: string;
    username: string | null;
    avatarUrl: string | null;
  };
  createdAt: Date;
}

/**
 * Seats in a room with no player limit unless `ROOM_PLAYER_CEILING` says otherwise.
 * Every score update goes to every member, so one room cannot grow without bound.
 */
export const DEFAULT_ROOM_PLAYER_CEILING = 100;

/** Tries at making a free room code before `ROOM_CODE_UNAVAILABLE`. */
export const ROOM_CODE_ATTEMPTS = 10;

/**
 * How long a room stays open with nobody connected to it. A dropped socket
 * keeps its seat, so a player whose app went away can come back to the same
 * room and code within this time; `RoomSweepService` closes the room after it.
 */
export const ROOM_EMPTY_CLOSE_MS = 30 * 60_000;
const PLAYER_SELECT = {
  id: true,
  name: true,
  username: true,
  avatarUrl: true,
  country: true,
  xp: true,
} satisfies Prisma.UserSelect;

export interface RoomPlayer {
  userId: string;
  name: string;
  username: string | null;
  avatarUrl: string | null;
  role: MemberRole;
  connected: boolean;
  joinedAt: Date;
}

export interface RoomState {
  room: {
    id: string;
    /** Null for someone outside a private room: the code opens it. */
    code: string | null;
    title: string | null;
    lang: string;
    visibility: string;
    status: RoomStatus;
    hostUserId: string;
    settings: RoomSettings;
    createdAt: Date;
    livekitRoom: string | null;
    currentMatchId: string | null;
  };
  players: RoomPlayer[];
  spectators: RoomPlayer[];
  /** The side each player chose (Aflam, Teams); a player who chose none is absent. */
  teams: Record<string, AflamTeam>;
  /** Both sides' names and captains; a null name shows the colour's default. */
  teamInfo: TeamInfo[];
  /** The auto-rematch countdown in progress, so a client that rejoins can show it. */
  scheduledRematch: ScheduledRematch | null;
  /** Pending requests to join, for the host only; empty for everyone else. */
  joinRequests: JoinRequestView[];
  /** `OBSERVER`: a moderator watching unseen (`mod:watch`). */
  me?: { role: MemberRole | 'OBSERVER' };
}

/** What `room:rematch_scheduled` announced, kept until the rematch starts or is cancelled. */
export interface ScheduledRematch {
  afterMatchId: string;
  quizId: string;
  modeId: string;
  difficulty: DifficultyChoice;
  startsAt: number;
}

export type RematchCancelReason =
  'disabled' | 'host_away' | 'not_enough_players' | 'start_failed';

/** What the viewer can do about a room on the home list. */
export function lobbyAccess(
  visibility: 'PRIVATE' | 'PUBLIC',
  isMember: boolean,
  request?: { status: JoinRequestStatus; decidedAt: Date | null },
  now = Date.now(),
): LobbyAccess {
  if (isMember) return 'MEMBER';
  if (visibility === 'PUBLIC') return 'OPEN';
  switch (request?.status) {
    case 'PENDING':
      return 'PENDING';
    case 'APPROVED':
      return 'APPROVED';
    case 'REJECTED':
      return request.decidedAt &&
        request.decidedAt.getTime() + JOIN_REQUEST_COOLDOWN_MS > now
        ? 'REJECTED'
        : 'REQUEST';
    default:
      return 'REQUEST';
  }
}

@Injectable()
export class RoomService {
  private readonly linkBase: string;
  private readonly playerCeiling: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly flags: FeatureFlagService,
    private readonly schema: JsonSchemaService,
    private readonly realtime: RealtimeService,
    private readonly entitlements: EntitlementService,
    private readonly push: PushService,
    private readonly calls: CallRoomsService,
    config: ConfigService,
  ) {
    this.linkBase = (
      config.get<string>('APP_LINK_BASE') || 'https://app.example.com'
    ).replace(/\/$/, '');
    this.playerCeiling =
      Number(config.get('ROOM_PLAYER_CEILING')) || DEFAULT_ROOM_PLAYER_CEILING;
  }

  // ─── Helpers ──────────────────────────────────────────────────────

  /** Players a room seats before newcomers become spectators. */
  playerSeats(settings: RoomSettings): number {
    return settings.maxPlayers ?? this.playerCeiling;
  }

  /**
   * A new room's code: six digits, typed on a number pad. Rooms made before
   * keep their letter codes, and `byCode` and joining still find them.
   */
  private code(): string {
    return String(randomInt(1_000_000)).padStart(6, '0');
  }

  settingsOf(room: { settings: Prisma.JsonValue }): RoomSettings {
    const stored = (room.settings as Partial<RoomSettings>) ?? {};
    return {
      ...DEFAULT_ROOM_SETTINGS,
      ...stored,
      lang: toLocale(stored.lang ?? DEFAULT_ROOM_SETTINGS.lang),
    };
  }

  private async validateSettings(
    partial: RoomSettingsDto,
    base: RoomSettings,
    hostId: string,
    visibility: 'PRIVATE' | 'PUBLIC',
  ): Promise<RoomSettings> {
    const merged = {
      ...base,
      ...partial,
      lang: toLocale(partial.lang ?? base.lang),
    };
    const errors = this.schema.validate('room-settings', merged);
    if (merged.hostVoice) {
      const voice = voiceById(merged.hostVoice);
      if (!voice || voice.locale !== merged.lang)
        errors.push(
          `/hostVoice must be a voice for ${merged.lang} (see GET /studio/voices)`,
        );
    }
    if (errors.length)
      throw new BadRequestException(
        coded('INVALID_ROOM_SETTINGS', undefined, { errors }),
      );
    const limits = await this.entitlements.limitsFor(hostId);
    if (
      limits.maxPlayers !== null &&
      (merged.maxPlayers === null || merged.maxPlayers > limits.maxPlayers)
    ) {
      throw new BadRequestException(
        coded('ROOM_SIZE_PLAN', { max: limits.maxPlayers }),
      );
    }
    if (!this.flags.isEnabled('video_rooms')) merged.videoEnabled = false;
    // Public rooms stay audio-only until moderation tooling matures.
    if (visibility === 'PUBLIC') merged.videoEnabled = false;
    // A video grid stops working past a dozen tiles, so a room with no limit is audio-only.
    if (merged.maxPlayers === null) merged.videoEnabled = false;
    return merged;
  }

  /** A premium pack plays in a room whose host's plan has `premiumPacks`. */
  hostHasPremiumPacks(hostId: string): Promise<boolean> {
    return this.entitlements.has(hostId, 'premiumPacks');
  }

  async connectedSet(roomId: string): Promise<Set<string>> {
    return new Set(
      await this.redis.client.smembers(`room:${roomId}:connected`),
    );
  }

  async markConnected(roomId: string, userId: string, connected: boolean) {
    const key = `room:${roomId}:connected`;
    if (connected) {
      await this.redis.client.sadd(key, userId);
      await this.redis.client.expire(key, 24 * 3600);
    } else {
      await this.redis.client.srem(key, userId);
      // The last one out starts the room's wait to be closed.
      if (!(await this.redis.client.scard(key)))
        await this.redis.client.set(
          `room:${roomId}:empty-at`,
          Date.now(),
          'EX',
          24 * 3600,
        );
    }
  }

  /**
   * When the room was last left with nobody connected (ms), or null when
   * nothing recorded it. It says nothing while someone is connected: it is
   * written again when they go.
   */
  async emptySince(roomId: string): Promise<number | null> {
    const at = Number(await this.redis.client.get(`room:${roomId}:empty-at`));
    return Number.isFinite(at) && at > 0 ? at : null;
  }

  /**
   * Starts the wait of a room found empty with no record of when it emptied
   * (made before the record was kept, or Redis lost it). A record written
   * meanwhile by a member going away is kept.
   */
  async markEmpty(roomId: string, at: number) {
    await this.redis.client.set(
      `room:${roomId}:empty-at`,
      at,
      'EX',
      24 * 3600,
      'NX',
    );
  }

  /** How many members of each room are connected now. */
  async connectedCounts(roomIds: string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (!roomIds.length) return counts;
    const pipe = this.redis.client.pipeline();
    for (const id of roomIds) pipe.scard(`room:${id}:connected`);
    const res = (await pipe.exec()) ?? [];
    roomIds.forEach((id, i) => counts.set(id, Number(res[i]?.[1] ?? 0)));
    return counts;
  }

  async pendingRematch(roomId: string): Promise<ScheduledRematch | null> {
    const raw = await this.redis.client.get(`room:${roomId}:rematch`);
    return raw ? (JSON.parse(raw) as ScheduledRematch) : null;
  }

  async setPendingRematch(roomId: string, rematch: ScheduledRematch) {
    const ttlMs = Math.max(0, rematch.startsAt - Date.now()) + 30_000;
    await this.redis.client.set(
      `room:${roomId}:rematch`,
      JSON.stringify(rematch),
      'PX',
      ttlMs,
    );
  }

  /**
   * Claims the countdown for the job that fires it. False when it was
   * cancelled meanwhile, so the job does nothing.
   */
  async takePendingRematch(
    roomId: string,
    afterMatchId: string,
  ): Promise<boolean> {
    const pending = await this.pendingRematch(roomId);
    if (pending?.afterMatchId !== afterMatchId) return false;
    return (await this.redis.client.del(`room:${roomId}:rematch`)) === 1;
  }

  /** Stops a countdown in progress; the queued job finds nothing to claim. */
  async cancelPendingRematch(
    roomId: string,
    reason: RematchCancelReason,
  ): Promise<boolean> {
    if ((await this.redis.client.del(`room:${roomId}:rematch`)) !== 1)
      return false;
    this.realtime.toRoom(roomId, 'room:rematch_cancelled', {
      roomId,
      reason,
      serverNow: Date.now(),
    });
    return true;
  }

  /**
   * A member went away (socket dropped, left or was kicked) during a rematch
   * countdown. A host who went away hands the room to the earliest-joined
   * connected player and the countdown goes on; with nobody to take over, or
   * fewer than two players still here, the countdown stops at once.
   * Returns the new host when the room changed hands.
   */
  async onMemberGoneDuringRematch(
    roomId: string,
    userId: string,
  ): Promise<string | null> {
    if (!(await this.pendingRematch(roomId))) return null;
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { hostUserId: true, status: true },
    });
    if (!room || room.status === 'CLOSED') return null;
    const connected = await this.connectedSet(roomId);
    connected.delete(userId);
    let newHost: string | null = null;
    if (!connected.has(room.hostUserId)) {
      newHost = await this.migrateHost(roomId, { connectedOnly: true });
      if (!newHost) {
        await this.cancelPendingRematch(roomId, 'host_away');
        return null;
      }
    }
    const members = await this.prisma.roomMember.findMany({
      where: { roomId, leftAt: null, role: { not: 'SPECTATOR' } },
      select: { userId: true },
    });
    if (members.filter((m) => connected.has(m.userId)).length < 2)
      await this.cancelPendingRematch(roomId, 'not_enough_players');
    return newHost;
  }

  /** The side each member chose for Aflam, as stored (members who left included). */
  async teamsOf(roomId: string): Promise<Record<string, AflamTeam>> {
    const stored = await this.redis.client.hgetall(`room:${roomId}:teams`);
    const teams: Record<string, AflamTeam> = {};
    for (const [userId, raw] of Object.entries(stored ?? {})) {
      const team = Number(raw);
      if (isAflamTeam(team)) teams[userId] = team;
    }
    return teams;
  }

  /** Writes the sides a match was started with over the lobby's choices. */
  async saveTeams(roomId: string, teams: Record<string, AflamTeam>) {
    const key = `room:${roomId}:teams`;
    const sides: Record<string, string> = {};
    for (const [userId, team] of Object.entries(teams))
      sides[userId] = String(team);
    if (!Object.keys(sides).length) return;
    await this.redis.client.hset(key, sides);
    await this.redis.client.expire(key, 24 * 3600);
  }

  /** Takes a member off their side; the room is told when they held one. */
  private async clearTeam(roomId: string, userId: string) {
    const held = await this.redis.client.hdel(`room:${roomId}:teams`, userId);
    if (held) await this.tellRoster(roomId);
  }

  /**
   * Puts a player on a side for the next match played in two teams (Aflam,
   * Teams), or on none with `null`. Players choose their own side; the host
   * may place anyone.
   */
  async setTeam(
    byUserId: string,
    roomId: string,
    team: AflamTeam | null,
    userId: string = byUserId,
  ): Promise<Record<string, AflamTeam>> {
    if (team !== null && !isAflamTeam(team))
      throw new BadRequestException(
        coded('BAD_REQUEST', undefined, { details: ['team must be 0 or 1'] }),
      );
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { hostUserId: true, status: true },
    });
    if (!room || room.status === 'CLOSED')
      throw new NotFoundException(coded('ROOM_NOT_FOUND'));
    if (userId !== byUserId && room.hostUserId !== byUserId)
      throw new ForbiddenException(coded('NOT_HOST'));
    // The sides of a running match were fixed when it started.
    if (await this.currentMatchId(roomId))
      throw new BadRequestException(coded('MATCH_RUNNING'));
    const member = await this.prisma.roomMember.findFirst({
      where: { roomId, userId, leftAt: null },
      select: { role: true },
    });
    if (!member) throw new NotFoundException(coded('JOIN_ROOM_FIRST'));
    if (member.role === 'SPECTATOR')
      throw new BadRequestException(
        coded('BAD_REQUEST', undefined, {
          details: ['spectators have no team'],
        }),
      );
    const key = `room:${roomId}:teams`;
    if (team === null) await this.redis.client.hdel(key, userId);
    else {
      await this.redis.client.hset(key, userId, String(team));
      await this.redis.client.expire(key, 24 * 3600);
    }
    return (await this.tellRoster(roomId)).teams;
  }

  /** The chosen sides of the members who are players now, and those players in seat order. */
  private async roster(
    roomId: string,
  ): Promise<{ teams: Record<string, AflamTeam>; order: string[] }> {
    const [stored, members] = await Promise.all([
      this.teamsOf(roomId),
      this.prisma.roomMember.findMany({
        where: { roomId, leftAt: null, role: { not: 'SPECTATOR' } },
        orderBy: { joinedAt: 'asc' },
        select: { userId: true },
      }),
    ]);
    const teams: Record<string, AflamTeam> = {};
    for (const m of members)
      if (m.userId in stored) teams[m.userId] = stored[m.userId];
    return { teams, order: members.map((m) => m.userId) };
  }

  /** Sends the sides as they are now to the room. */
  private async tellRoster(roomId: string) {
    const { teams, order } = await this.roster(roomId);
    const info = teamInfo(order, teams, await this.storedTeamInfo(roomId));
    this.realtime.toRoom(roomId, 'room:teams_changed', {
      teams,
      teamInfo: info,
      serverNow: Date.now(),
    });
    return { teams, teamInfo: info };
  }

  /** The name and the captain each side chose, as stored; null where it chose none. */
  async storedTeamInfo(roomId: string): Promise<{
    names: Array<string | null>;
    captains: Array<string | null>;
  }> {
    const h =
      (await this.redis.client.hgetall(`room:${roomId}:team-info`)) ?? {};
    return {
      names: TEAM_SIDES.map((team) => h[`name:${team}`] || null),
      captains: TEAM_SIDES.map((team) => h[`captain:${team}`] || null),
    };
  }

  /** A room whose sides may be arranged: open, with no match running. */
  private async lobbyOf(roomId: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { hostUserId: true, status: true },
    });
    if (!room || room.status === 'CLOSED')
      throw new NotFoundException(coded('ROOM_NOT_FOUND'));
    if (await this.currentMatchId(roomId))
      throw new BadRequestException(coded('MATCH_RUNNING'));
    return room;
  }

  /**
   * Names a side or hands its armband over, for the next match two teams
   * answer together. The side's captain and the host may; an empty name goes
   * back to the default.
   */
  async editTeam(
    byUserId: string,
    roomId: string,
    team: AflamTeam,
    patch: { name?: string | null; captainId?: string },
  ) {
    const bad = (...details: string[]) =>
      new BadRequestException(coded('BAD_REQUEST', undefined, { details }));
    if (!isAflamTeam(team)) throw bad('team must be 0 or 1');
    const room = await this.lobbyOf(roomId);
    const { teams, order } = await this.roster(roomId);
    const stored = await this.storedTeamInfo(roomId);
    const captainId = teamInfo(order, teams, stored)[team].captainId;
    if (byUserId !== room.hostUserId && byUserId !== captainId)
      throw new ForbiddenException(coded('NOT_CAPTAIN'));
    const key = `room:${roomId}:team-info`;
    if (patch.name !== undefined) {
      const name = cleanTeamName(patch.name);
      if (!name) await this.redis.client.hdel(key, `name:${team}`);
      else {
        const problem = teamNameProblem(name, quranIndex());
        if (problem === 'length')
          throw bad(`name must be at most ${TEAM_NAME_MAX} characters`);
        if (problem === 'policy')
          throw new BadRequestException(
            coded('CONTENT_POLICY', undefined, {
              errors: checkContent({ title: name }, quranIndex()).blocked.map(
                (hit) => violationOf({ ...hit, path: 'name' }),
              ),
            }),
          );
        await this.redis.client.hset(key, `name:${team}`, name);
      }
    }
    if (patch.captainId !== undefined) {
      if (teams[patch.captainId] !== team)
        throw bad('captainId must be a player of that team');
      await this.redis.client.hset(key, `captain:${team}`, patch.captainId);
    }
    await this.redis.client.expire(key, 24 * 3600);
    return this.tellRoster(roomId);
  }

  /** The host deals every player a side at random, or takes everyone off theirs. */
  async arrangeTeams(
    hostId: string,
    roomId: string,
    action: 'shuffle' | 'clear',
  ) {
    if (action !== 'shuffle' && action !== 'clear')
      throw new BadRequestException(
        coded('BAD_REQUEST', undefined, {
          details: ['action must be shuffle or clear'],
        }),
      );
    const room = await this.lobbyOf(roomId);
    if (room.hostUserId !== hostId)
      throw new ForbiddenException(coded('NOT_HOST'));
    const key = `room:${roomId}:teams`;
    await this.redis.client.del(key);
    if (action === 'shuffle') {
      const { order } = await this.roster(roomId);
      await this.saveTeams(roomId, shuffleSides(order));
    }
    return this.tellRoster(roomId);
  }

  /** The member whose microphone is taken for now: the actor on stage in Aflam. */
  async silencedIn(roomId: string): Promise<string | null> {
    return this.redis.client.get(`room:${roomId}:silenced`);
  }

  /**
   * Aflam: takes the actor's microphone for the turn. The key outlives the
   * turn by a little so a call token minted meanwhile is camera-only too.
   */
  async silence(roomId: string, userId: string, seconds: number) {
    await this.redis.client.set(
      `room:${roomId}:silenced`,
      userId,
      'EX',
      Math.max(1, Math.ceil(seconds)),
    );
    void this.calls.silence(roomId, userId);
  }

  /** Gives a silenced member the microphone back, as their role allows. */
  async unsilence(roomId: string, userId: string) {
    const key = `room:${roomId}:silenced`;
    if ((await this.redis.client.get(key)) === userId)
      await this.redis.client.del(key);
    const member = await this.prisma.roomMember.findFirst({
      where: { roomId, userId, leftAt: null },
      select: { role: true, room: { select: { settings: true } } },
    });
    if (!member) return;
    void this.calls.setPublish(roomId, userId, {
      canPublish: member.role !== 'SPECTATOR',
      video:
        this.settingsOf(member.room).videoEnabled &&
        this.flags.isEnabled('video_rooms'),
    });
  }

  async currentMatchId(roomId: string): Promise<string | null> {
    return this.redis.client.get(`room:${roomId}:match`);
  }

  async setCurrentMatch(roomId: string, matchId: string | null) {
    if (matchId)
      await this.redis.client.set(
        `room:${roomId}:match`,
        matchId,
        'EX',
        6 * 3600,
      );
    else await this.redis.client.del(`room:${roomId}:match`);
  }

  // ─── CRUD ─────────────────────────────────────────────────────────

  async create(userId: string, dto: CreateRoomDto): Promise<RoomState> {
    if (!this.flags.isEnabled('rooms'))
      throw new ForbiddenException(coded('ROOMS_OFF'));
    if (dto.visibility === 'PUBLIC' && !this.flags.isEnabled('public_rooms'))
      throw new ForbiddenException(coded('PUBLIC_ROOMS_OFF'));
    const settings = await this.validateSettings(
      {
        ...(dto.settings ?? {}),
        lang: dto.settings?.lang ?? dto.lang ?? DEFAULT_LOCALE,
      },
      DEFAULT_ROOM_SETTINGS,
      userId,
      dto.visibility ?? 'PRIVATE',
    );
    let room: Room | null = null;
    for (let attempt = 0; attempt < ROOM_CODE_ATTEMPTS && !room; attempt++) {
      try {
        room = await this.prisma.room.create({
          data: {
            code: this.code(),
            hostUserId: userId,
            title: dto.title,
            lang: settings.lang,
            visibility: dto.visibility ?? 'PRIVATE',
            settings: settings as unknown as Prisma.InputJsonValue,
            listed: settings.listed !== false,
            members: { create: { userId, role: 'HOST' } },
          },
        });
      } catch (err) {
        if ((err as { code?: string }).code !== 'P2002') throw err;
      }
    }
    if (!room) throw new BadRequestException(coded('ROOM_CODE_UNAVAILABLE'));
    return this.state(room.id, userId);
  }

  async byCode(code: string) {
    const room = await this.prisma.room.findUnique({
      where: { code: code.toUpperCase() },
      select: { id: true, status: true },
    });
    if (!room || room.status === 'CLOSED')
      throw new NotFoundException(coded('ROOM_NOT_FOUND'));
    return room;
  }

  async state(roomId: string, userId?: string): Promise<RoomState> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        members: {
          where: { leftAt: null },
          include: { user: { select: PLAYER_SELECT } },
          orderBy: { joinedAt: 'asc' },
        },
      },
    });
    if (!room) throw new NotFoundException(coded('ROOM_NOT_FOUND'));
    const connected = await this.connectedSet(roomId);
    const toPlayer = (m: (typeof room.members)[number]): RoomPlayer => ({
      userId: m.userId,
      name: m.user.name,
      username: m.user.username,
      avatarUrl: m.user.avatarUrl,
      role: m.role,
      connected: connected.has(m.userId),
      joinedAt: m.joinedAt,
    });
    const players = room.members
      .filter((m) => m.role !== 'SPECTATOR')
      .map(toPlayer);
    const spectators = room.members
      .filter((m) => m.role === 'SPECTATOR')
      .map(toPlayer);
    const me = userId
      ? room.members.find((m) => m.userId === userId)
      : undefined;
    const chosen = await this.teamsOf(roomId);
    const teams: Record<string, AflamTeam> = {};
    for (const p of players)
      if (p.userId in chosen) teams[p.userId] = chosen[p.userId];
    const info = teamInfo(
      players.map((p) => p.userId),
      teams,
      await this.storedTeamInfo(roomId),
    );
    // Private rooms are listed on home, so their ids are public: the code,
    // which opens the room, goes only to whoever is already in it.
    const outsider =
      userId !== undefined && !me && room.visibility === 'PRIVATE';
    const joinRequests =
      userId !== undefined && userId === room.hostUserId
        ? await this.pendingRequests(roomId)
        : [];
    return {
      room: {
        id: room.id,
        code: outsider ? null : room.code,
        title: room.title,
        lang: room.lang,
        visibility: room.visibility,
        status: room.status,
        hostUserId: room.hostUserId,
        settings: this.settingsOf(room),
        createdAt: room.createdAt,
        livekitRoom: room.livekitRoom,
        currentMatchId: await this.currentMatchId(roomId),
      },
      players,
      spectators,
      teams,
      teamInfo: info,
      scheduledRematch: await this.pendingRematch(roomId),
      joinRequests,
      ...(me && { me: { role: me.role } }),
    };
  }

  /** Joining is idempotent. Private rooms need the code or an invite code. */
  async join(
    userId: string,
    roomId: string,
    inviteCode?: string,
  ): Promise<RoomState> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      include: {
        members: {
          where: { leftAt: null },
          select: { userId: true, role: true },
        },
      },
    });
    if (!room || room.status === 'CLOSED')
      throw new NotFoundException(coded('ROOM_NOT_FOUND'));
    const existing = room.members.find((m) => m.userId === userId);
    if (!existing) {
      // Someone in the room blocked the joiner, or the joiner blocked them: the
      // two never share a room again. The code does not say which side, or who.
      if (
        await this.blockedAcross(
          userId,
          room.members.map((m) => m.userId),
        )
      )
        throw new ForbiddenException(coded('ROOM_UNAVAILABLE'));
      if (room.visibility === 'PRIVATE') {
        const ok =
          (inviteCode &&
            (inviteCode.toUpperCase() === room.code ||
              (await this.consumeInvite(inviteCode, roomId, userId)))) ||
          (await this.hasApprovedRequest(roomId, userId));
        if (!ok) throw new ForbiddenException(coded('ROOM_PRIVATE'));
      }
      const settings = this.settingsOf(room);
      const players = room.members.filter((m) => m.role !== 'SPECTATOR').length;
      const spectators = room.members.filter(
        (m) => m.role === 'SPECTATOR',
      ).length;
      const matchRunning = room.status === 'IN_MATCH';
      let role: MemberRole = 'PLAYER';
      const seats = this.playerSeats(settings);
      if (players >= seats)
        recordServerEvent(this.prisma, 'room_seats_full', room.hostUserId, {
          roomId,
          seats,
          noLimit: settings.maxPlayers === null,
        });
      if (players >= seats || (matchRunning && !settings.allowLateJoin))
        role = 'SPECTATOR';
      if (role === 'SPECTATOR' && spectators >= settings.maxSpectators)
        throw new ForbiddenException(coded('ROOM_FULL'));
      await this.prisma.roomMember.upsert({
        where: { roomId_userId: { roomId, userId } },
        update: { role, leftAt: null, joinedAt: new Date() },
        create: { roomId, userId, role },
      });
      await this.prisma.room.update({
        where: { id: roomId },
        data: { lastActivityAt: new Date() },
      });
    }
    await this.markConnected(roomId, userId, true);
    return this.state(roomId, userId);
  }

  /** Whether [userId] and any of [others] have blocked one another. */
  private async blockedAcross(userId: string, others: string[]) {
    const ids = others.filter((id) => id !== userId);
    if (!ids.length) return false;
    const block = await this.prisma.friendship.findFirst({
      where: {
        status: 'BLOCKED',
        OR: [
          { requesterId: userId, addresseeId: { in: ids } },
          { addresseeId: userId, requesterId: { in: ids } },
        ],
      },
      select: { id: true },
    });
    return block != null;
  }

  async leave(
    userId: string,
    roomId: string,
  ): Promise<{ left: boolean; newHostUserId?: string }> {
    await this.markConnected(roomId, userId, false);
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { hostUserId: true, status: true },
    });
    if (!room) return { left: true };
    await this.prisma.roomMember.updateMany({
      where: { roomId, userId, leftAt: null },
      data: { leftAt: new Date() },
    });
    await this.clearTeam(roomId, userId);
    void this.calls.remove(roomId, userId);
    const handedTo = await this.onMemberGoneDuringRematch(roomId, userId);
    if (handedTo) return { left: true, newHostUserId: handedTo };
    if (room.hostUserId === userId) {
      const next = await this.migrateHost(roomId);
      return { left: true, newHostUserId: next ?? undefined };
    }
    return { left: true };
  }

  /**
   * Earliest-joined connected player becomes host; closes the room when nobody
   * is left. With `connectedOnly`, nobody connected means no change and null.
   */
  async migrateHost(
    roomId: string,
    opts: { connectedOnly?: boolean } = {},
  ): Promise<string | null> {
    const connected = await this.connectedSet(roomId);
    const candidates = await this.prisma.roomMember.findMany({
      where: { roomId, leftAt: null, role: { not: 'SPECTATOR' } },
      orderBy: { joinedAt: 'asc' },
      select: { userId: true },
    });
    const live = candidates.find((c) => connected.has(c.userId));
    if (opts.connectedOnly && !live) return null;
    const next = live ?? candidates[0];
    if (!next) {
      await this.close(roomId);
      return null;
    }
    await this.prisma.$transaction([
      this.prisma.room.update({
        where: { id: roomId },
        data: { hostUserId: next.userId },
      }),
      this.prisma.roomMember.updateMany({
        where: { roomId, role: 'HOST' },
        data: { role: 'PLAYER' },
      }),
      this.prisma.roomMember.update({
        where: { roomId_userId: { roomId, userId: next.userId } },
        data: { role: 'HOST' },
      }),
    ]);
    this.realtime.toRoom(roomId, 'room:host_changed', {
      hostUserId: next.userId,
      serverNow: Date.now(),
    });
    return next.userId;
  }

  async assertHost(userId: string, roomId: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: {
        hostUserId: true,
        status: true,
        settings: true,
        visibility: true,
      },
    });
    if (!room || room.status === 'CLOSED')
      throw new NotFoundException(coded('ROOM_NOT_FOUND'));
    if (room.hostUserId !== userId)
      throw new ForbiddenException(coded('NOT_HOST'));
    return room;
  }

  async updateSettings(
    userId: string,
    roomId: string,
    patch: RoomSettingsDto,
  ): Promise<RoomSettings> {
    const room = await this.assertHost(userId, roomId);
    const before = this.settingsOf(room);
    const settings = await this.validateSettings(
      patch,
      before,
      userId,
      room.visibility,
    );
    await this.prisma.room.update({
      where: { id: roomId },
      data: {
        settings: settings as unknown as Prisma.InputJsonValue,
        lang: settings.lang,
        listed: settings.listed !== false,
      },
    });
    this.realtime.toRoom(roomId, 'room:settings_changed', {
      settings,
      serverNow: Date.now(),
    });
    if (before.autoRematch && !settings.autoRematch)
      await this.cancelPendingRematch(roomId, 'disabled');
    return settings;
  }

  async kick(hostId: string, roomId: string, userId: string) {
    await this.assertHost(hostId, roomId);
    if (userId === hostId)
      throw new BadRequestException(coded('CANNOT_KICK_SELF'));
    await this.prisma.roomMember.updateMany({
      where: { roomId, userId, leftAt: null },
      data: { leftAt: new Date() },
    });
    // An approval would let them straight back in.
    await this.prisma.roomJoinRequest.updateMany({
      where: { roomId, userId, status: { in: ['PENDING', 'APPROVED'] } },
      data: { status: 'REJECTED', decidedById: hostId, decidedAt: new Date() },
    });
    await this.markConnected(roomId, userId, false);
    await this.clearTeam(roomId, userId);
    void this.calls.remove(roomId, userId);
    this.realtime.toRoom(roomId, 'room:player_left', {
      userId,
      kicked: true,
      serverNow: Date.now(),
    });
    this.realtime.toUser(userId, 'room:kicked', { roomId });
    await this.onMemberGoneDuringRematch(roomId, userId);
    return { kicked: true };
  }

  async promote(
    hostId: string,
    roomId: string,
    userId: string,
    role: 'PLAYER' | 'SPECTATOR',
  ) {
    const room = await this.assertHost(hostId, roomId);
    const settings = this.settingsOf(room);
    if (role === 'PLAYER') {
      const players = await this.prisma.roomMember.count({
        where: { roomId, leftAt: null, role: { not: 'SPECTATOR' } },
      });
      if (players >= this.playerSeats(settings))
        throw new BadRequestException(coded('ROOM_FULL'));
    }
    await this.prisma.roomMember.update({
      where: { roomId_userId: { roomId, userId } },
      data: { role },
    });
    if (role === 'SPECTATOR') await this.clearTeam(roomId, userId);
    void this.calls.setPublish(roomId, userId, {
      canPublish: role !== 'SPECTATOR',
      video: settings.videoEnabled && this.flags.isEnabled('video_rooms'),
    });
    this.realtime.toRoom(roomId, 'room:role_changed', {
      userId,
      role,
      serverNow: Date.now(),
    });
    return { role };
  }

  async close(roomId: string) {
    await this.prisma.room.update({
      where: { id: roomId },
      data: { status: 'CLOSED', closedAt: new Date() },
    });
    await this.prisma.roomJoinRequest.updateMany({
      where: { roomId, status: { in: ['PENDING', 'APPROVED'] } },
      data: { status: 'EXPIRED' },
    });
    await this.redis.client.del(
      `room:${roomId}:connected`,
      `room:${roomId}:empty-at`,
      `room:${roomId}:match`,
      `room:${roomId}:teams`,
      `room:${roomId}:team-info`,
      `room:${roomId}:silenced`,
    );
    void this.calls.close(roomId);
    this.realtime.toRoom(roomId, 'room:closed', {
      roomId,
      serverNow: Date.now(),
    });
    return { closed: true };
  }

  async setStatus(roomId: string, status: RoomStatus) {
    await this.prisma.room.updateMany({
      where: { id: roomId, status: { not: 'CLOSED' } },
      data: { status, lastActivityAt: new Date() },
    });
  }

  async publicRooms(lang?: string, cursor?: string, limit = 20) {
    const rows = await this.prisma.room.findMany({
      where: {
        visibility: 'PUBLIC',
        status: { not: 'CLOSED' },
        ...(lang && { lang }),
      },
      orderBy: [{ lastActivityAt: 'desc' }, { id: 'asc' }],
      take: limit + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select: {
        id: true,
        code: true,
        title: true,
        lang: true,
        status: true,
        settings: true,
        createdAt: true,
        lastActivityAt: true,
        host: { select: PLAYER_SELECT },
        _count: { select: { members: { where: { leftAt: null } } } },
      },
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      items: page.map((r) => ({
        ...r,
        settings: this.settingsOf(r),
        members: r._count.members,
      })),
      nextCursor: hasMore ? page[page.length - 1].id : null,
    };
  }

  async myRooms(userId: string) {
    const rows = await this.prisma.roomMember.findMany({
      where: { userId, leftAt: null, room: { status: { not: 'CLOSED' } } },
      orderBy: { room: { lastActivityAt: 'desc' } },
      take: 20,
      select: {
        role: true,
        room: {
          select: {
            id: true,
            code: true,
            title: true,
            lang: true,
            status: true,
            visibility: true,
            hostUserId: true,
            lastActivityAt: true,
            _count: { select: { members: { where: { leftAt: null } } } },
          },
        },
      },
    });
    return rows.map((r) => ({
      ...r.room,
      members: r.room._count.members,
      myRole: r.role,
    }));
  }

  // ─── Home list and join requests ──────────────────────────────────

  /**
   * The rooms on home: open public rooms and the private rooms their hosts
   * list, newest activity first. Rooms of a banned host and rooms whose host
   * and the viewer blocked one another are left out. A private room's code is
   * never in it; `access` says what the viewer can do.
   */
  async lobby(viewerId: string, lang?: string, cursor?: string, limit = 20) {
    if (!this.flags.isExplicitlyEnabled(ROOM_LOBBY_FLAG))
      throw new ForbiddenException(coded('ROOM_LOBBY_OFF'));
    const blocks = await this.prisma.friendship.findMany({
      where: {
        status: 'BLOCKED',
        OR: [{ requesterId: viewerId }, { addresseeId: viewerId }],
      },
      select: { requesterId: true, addresseeId: true },
    });
    const blocked = blocks.map((b) =>
      b.requesterId === viewerId ? b.addresseeId : b.requesterId,
    );
    const rows = await this.prisma.room.findMany({
      where: {
        status: { not: 'CLOSED' },
        OR: [{ visibility: 'PUBLIC' }, { visibility: 'PRIVATE', listed: true }],
        host: { isBanned: false },
        ...(blocked.length && { hostUserId: { notIn: blocked } }),
        ...(lang && { lang }),
      },
      orderBy: [{ lastActivityAt: 'desc' }, { id: 'asc' }],
      take: limit + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select: {
        id: true,
        code: true,
        title: true,
        lang: true,
        visibility: true,
        status: true,
        settings: true,
        createdAt: true,
        lastActivityAt: true,
        host: { select: PLAYER_SELECT },
        _count: { select: { members: { where: { leftAt: null } } } },
        members: {
          where: { userId: viewerId, leftAt: null },
          select: { role: true },
        },
        joinRequests: {
          where: { userId: viewerId },
          select: { status: true, decidedAt: true },
        },
      },
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      items: page.map(
        ({ _count, members, joinRequests, code, settings, ...r }) => ({
          ...r,
          code: r.visibility === 'PUBLIC' ? code : null,
          settings: this.settingsOf({ settings }),
          members: _count.members,
          access: lobbyAccess(
            r.visibility,
            members.length > 0,
            joinRequests[0],
          ),
        }),
      ),
      nextCursor: hasMore ? page[page.length - 1].id : null,
    };
  }

  /** Asks a listed private room's host to let the player in. */
  async requestJoin(userId: string, roomId: string) {
    if (!this.flags.isExplicitlyEnabled(ROOM_LOBBY_FLAG))
      throw new ForbiddenException(coded('ROOM_LOBBY_OFF'));
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: {
        id: true,
        status: true,
        visibility: true,
        listed: true,
        hostUserId: true,
        members: { where: { leftAt: null }, select: { userId: true } },
      },
    });
    if (!room || room.status === 'CLOSED')
      throw new NotFoundException(coded('ROOM_NOT_FOUND'));
    if (room.members.some((m) => m.userId === userId))
      throw new ConflictException(coded('ALREADY_IN_ROOM'));
    if (room.visibility === 'PUBLIC')
      throw new ConflictException(coded('JOIN_REQUEST_NOT_NEEDED'));
    if (!room.listed) throw new ForbiddenException(coded('ROOM_NOT_LISTED'));
    if (
      await this.blockedAcross(userId, [
        room.hostUserId,
        ...room.members.map((m) => m.userId),
      ])
    )
      throw new ForbiddenException(coded('ROOM_UNAVAILABLE'));

    const existing = await this.prisma.roomJoinRequest.findUnique({
      where: { roomId_userId: { roomId, userId } },
      select: { id: true, status: true, createdAt: true, decidedAt: true },
    });
    if (existing?.status === 'PENDING' || existing?.status === 'APPROVED')
      return { request: existing };
    if (existing?.status === 'REJECTED' && existing.decidedAt) {
      const waitMs =
        existing.decidedAt.getTime() + JOIN_REQUEST_COOLDOWN_MS - Date.now();
      if (waitMs > 0)
        throw new ForbiddenException(
          coded('JOIN_REQUEST_COOLDOWN', {
            minutes: Math.ceil(waitMs / 60_000),
          }),
        );
    }
    const fresh = {
      status: 'PENDING' as const,
      createdAt: new Date(),
      decidedAt: null,
      decidedById: null,
    };
    const request = await this.prisma.roomJoinRequest.upsert({
      where: { roomId_userId: { roomId, userId } },
      update: fresh,
      create: { roomId, userId, ...fresh },
      select: {
        id: true,
        status: true,
        createdAt: true,
        decidedAt: true,
        user: {
          select: { id: true, name: true, username: true, avatarUrl: true },
        },
      },
    });
    const pending = await this.pendingCount(roomId);
    this.realtime.toUser(room.hostUserId, 'room:join_request', {
      roomId,
      request: {
        id: request.id,
        user: request.user,
        createdAt: request.createdAt,
      },
      pending,
      serverNow: Date.now(),
    });
    // Online, the host has the event above; the push is for a closed app.
    if (!(await this.realtime.isOnline(room.hostUserId)))
      await this.push
        .send(room.hostUserId, {
          kind: 'join_request',
          vars: { name: request.user.name },
          data: { roomId, requestId: request.id },
        })
        .catch(() => undefined);
    const { user: _user, ...view } = request;
    return { request: view };
  }

  /** The player takes back a request the host has not answered. */
  async cancelJoinRequest(userId: string, roomId: string) {
    const request = await this.prisma.roomJoinRequest.findUnique({
      where: { roomId_userId: { roomId, userId } },
      select: {
        id: true,
        status: true,
        room: { select: { hostUserId: true } },
      },
    });
    if (request?.status !== 'PENDING') return { cancelled: false };
    await this.prisma.roomJoinRequest.update({
      where: { id: request.id },
      data: { status: 'CANCELLED' },
    });
    this.realtime.toUser(
      request.room.hostUserId,
      'room:join_request_cancelled',
      {
        roomId,
        requestId: request.id,
        pending: await this.pendingCount(roomId),
        serverNow: Date.now(),
      },
    );
    return { cancelled: true };
  }

  /** Host: the requests still waiting for an answer, oldest first. */
  async joinRequests(hostId: string, roomId: string) {
    await this.assertHost(hostId, roomId);
    return { items: await this.pendingRequests(roomId) };
  }

  /** Host: lets a player in, or turns them down. */
  async decideJoinRequest(
    hostId: string,
    roomId: string,
    requestId: string,
    approve: boolean,
  ) {
    await this.assertHost(hostId, roomId);
    const status: JoinRequestStatus = approve ? 'APPROVED' : 'REJECTED';
    const { count } = await this.prisma.roomJoinRequest.updateMany({
      where: { id: requestId, roomId, status: 'PENDING' },
      data: { status, decidedById: hostId, decidedAt: new Date() },
    });
    if (!count) throw new NotFoundException(coded('JOIN_REQUEST_NOT_FOUND'));
    const request = await this.prisma.roomJoinRequest.findUniqueOrThrow({
      where: { id: requestId },
      select: { id: true, userId: true, status: true, decidedAt: true },
    });
    this.realtime.toUser(request.userId, 'room:join_request_decided', {
      roomId,
      requestId,
      status,
      serverNow: Date.now(),
    });
    if (approve && !(await this.realtime.isOnline(request.userId)))
      await this.push
        .send(request.userId, {
          kind: 'join_request_approved',
          data: { roomId },
        })
        .catch(() => undefined);
    return {
      request: {
        id: request.id,
        status: request.status,
        decidedAt: request.decidedAt,
      },
      pending: await this.pendingCount(roomId),
    };
  }

  /** A banned player's open requests end, and their hosts are told. */
  async cancelJoinRequestsOf(userId: string) {
    const open = await this.prisma.roomJoinRequest.findMany({
      where: { userId, status: { in: ['PENDING', 'APPROVED'] } },
      select: {
        id: true,
        roomId: true,
        room: { select: { hostUserId: true } },
      },
    });
    if (!open.length) return;
    await this.prisma.roomJoinRequest.updateMany({
      where: { id: { in: open.map((r) => r.id) } },
      data: { status: 'CANCELLED' },
    });
    for (const r of open)
      this.realtime.toUser(r.room.hostUserId, 'room:join_request_cancelled', {
        roomId: r.roomId,
        requestId: r.id,
        pending: await this.pendingCount(r.roomId),
        serverNow: Date.now(),
      });
  }

  private async pendingRequests(roomId: string): Promise<JoinRequestView[]> {
    const rows = await this.prisma.roomJoinRequest.findMany({
      where: { roomId, status: 'PENDING' },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        createdAt: true,
        user: {
          select: { id: true, name: true, username: true, avatarUrl: true },
        },
      },
    });
    return rows;
  }

  private pendingCount(roomId: string): Promise<number> {
    return this.prisma.roomJoinRequest.count({
      where: { roomId, status: 'PENDING' },
    });
  }

  private async hasApprovedRequest(roomId: string, userId: string) {
    const row = await this.prisma.roomJoinRequest.findUnique({
      where: { roomId_userId: { roomId, userId } },
      select: { status: true },
    });
    return row?.status === 'APPROVED';
  }

  // ─── Invites ──────────────────────────────────────────────────────

  async createInvite(userId: string, roomId: string, toUserId?: string) {
    const member = await this.prisma.roomMember.findFirst({
      where: { roomId, userId, leftAt: null },
      select: { id: true },
    });
    if (!member) throw new ForbiddenException(coded('JOIN_ROOM_FIRST'));
    const code = randomBytes(6)
      .toString('base64url')
      .replace(/[-_]/g, 'x')
      .slice(0, 8)
      .toUpperCase();
    const invite = await this.prisma.invite.create({
      data: {
        kind: 'ROOM',
        code,
        roomId,
        fromUserId: userId,
        toUserId,
        expiresAt: new Date(Date.now() + 24 * 3600 * 1000),
      },
    });
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { code: true, title: true, lang: true },
    });
    const link = `${this.linkBase}/r/${room?.code}?i=${invite.code}`;
    let delivery: 'socket' | 'push' | 'skipped' | null = null;
    if (toUserId) {
      const from = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, name: true, username: true, avatarUrl: true },
      });
      if (await this.realtime.isOnline(toUserId)) {
        this.realtime.toUser(toUserId, 'social:invite', {
          invite: {
            code: invite.code,
            roomId,
            roomCode: room?.code,
            title: room?.title,
            fromUser: from,
          },
          serverNow: Date.now(),
        });
        delivery = 'socket';
      } else {
        delivery = await this.push.send(toUserId, {
          kind: 'invite',
          vars: { name: from?.name },
          bodyOverride: room?.title ?? undefined,
          data: { roomId, roomCode: room?.code ?? '', inviteCode: invite.code },
        });
      }
    }
    return {
      code: invite.code,
      link,
      whatsapp: `https://wa.me/?text=${encodeURIComponent(`${room?.title ?? 'Lamma'}: ${link}`)}`,
      expiresAt: invite.expiresAt,
      delivery,
    };
  }

  private async consumeInvite(
    code: string,
    roomId: string,
    userId: string,
  ): Promise<boolean> {
    const invite = await this.prisma.invite.findUnique({
      where: { code: code.toUpperCase() },
    });
    if (
      !invite ||
      invite.roomId !== roomId ||
      (invite.toUserId && invite.toUserId !== userId)
    )
      return false;
    // The limits are re-checked inside the UPDATE so concurrent joins cannot
    // both take the last use.
    const now = new Date();
    const { count } = await this.prisma.invite.updateMany({
      where: {
        id: invite.id,
        expiresAt: { gt: now },
        uses: { lt: invite.maxUses },
      },
      data: { uses: { increment: 1 }, consumedAt: now },
    });
    return count === 1;
  }

  async resolveInvite(code: string) {
    const invite = await this.prisma.invite.findUnique({
      where: { code: code.toUpperCase() },
      include: {
        room: {
          select: {
            id: true,
            code: true,
            title: true,
            lang: true,
            status: true,
            host: { select: PLAYER_SELECT },
          },
        },
        fromUser: { select: PLAYER_SELECT },
      },
    });
    if (!invite || invite.expiresAt < new Date())
      throw new NotFoundException(coded('INVITE_EXPIRED'));
    return {
      kind: invite.kind,
      room: invite.room,
      fromUser: invite.fromUser,
      expiresAt: invite.expiresAt,
    };
  }
}
