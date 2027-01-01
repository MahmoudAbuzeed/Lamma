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
import { OccasionStore } from '../occasion/occasion.store';
import type { OccasionView } from '../occasion/occasion';
import {
  DECOR_FLAG,
  DECOR_SELECT,
  NOTHING_WORN,
  wearingOf,
} from '../decor/decor';
import { CreateRoomDto, RoomSettingsDto } from './dto/room.dto';
import { REACTIONS_FLAG, type ReactionKind } from './reactions';
import { coded, DEFAULT_LOCALE, toLocale } from '../i18n';
import { recordServerEvent } from '../analytics/server-events';
import { voiceById } from '../tts/voices';
import type { DifficultyChoice } from '../mode/difficulty';
import type { AnswerWay, BoardLength, PartyFlow } from '../mode/mode-rules';
import type { AflamTeam } from '../match/aflam/aflam.types';
import { isAflamTeam } from '../match/aflam/aflam-turns';
import { eveningKey, type Evening } from '../match/evening/evening';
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
  /** Players may throw reactions at one another (`room:react`). */
  reactions?: boolean;
  /** A private room on the home list (`Room.listed`); public rooms always are. */
  listed?: boolean;
  /** Lobby preview of what the host will start; `room:start` is still authoritative. */
  nextQuizId?: string | null;
  nextModeId?: string | null;
  /** The level the host will start at; RANDOM is drawn at `room:start`. */
  nextDifficulty?: DifficultyChoice | null;
  /** Start options of the next match; a rematch reads them again. */
  nextItemCount?: number | null;
  /** The extra set of the game with no quiz the host picked (`src/games/sets.ts`). */
  nextGameSet?: string | null;
  nextItemSeconds?: number | null;
  nextPartyFlow?: PartyFlow | null;
  nextHostPlays?: boolean | null;
  nextAnswerWay?: AnswerWay | null;
  /** Start options of the next Aflam match. */
  nextTargetScore?: number | null;
  nextActSeconds?: number | null;
  /** How long the next game with no quiz is. */
  nextBoardLength?: BoardLength | null;
}

export const DEFAULT_ROOM_SETTINGS: RoomSettings = {
  maxPlayers: 8,
  maxSpectators: 50,
  videoEnabled: true,
  allowLateJoin: true,
  lang: DEFAULT_LOCALE,
  autoRematch: false,
  reactions: true,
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

/** Players a pinned room remembers; one more can play and is not remembered. */
export const PINNED_ROOM_KEEPERS = 30;

/** Rooms one player can have pinned at a time. */
export const PINNED_ROOMS_PER_OWNER = 3;

/** A pinned room's players are called at most this often... */
export const ROOM_CALL_ROOM_SEC = 10 * 60;
/** ...and one player about the same room at most this often. */
export const ROOM_CALL_PLAYER_SEC = 30 * 60;

/** Rooms with somebody seated: a pinned room everyone left is not on any list. */
const SEATED = {
  some: { leftAt: null },
} satisfies Prisma.RoomMemberListRelationFilter;

const PLAYER_SELECT = {
  id: true,
  name: true,
  username: true,
  avatarUrl: true,
  country: true,
  xp: true,
  ...DECOR_SELECT,
} satisfies Prisma.UserSelect;

export interface RoomPlayer {
  userId: string;
  name: string;
  username: string | null;
  avatarUrl: string | null;
  role: MemberRole;
  connected: boolean;
  joinedAt: Date;
  /** The frame around their picture, and what everyone sees when they win. */
  frame: string | null;
  celebration: string | null;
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
    /** The owner of a pinned room, which stays when everyone leaves; else null. */
    ownerUserId: string | null;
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
  /** The night of four games this room is in the middle of, or has just finished. */
  evening: Evening | null;
  /** What the room is laid on: the table its host bought with coins. */
  table: string | null;
  /** What the pack picked next dresses the room for; only for whoever is in it. */
  occasion: OccasionView | null;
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

/** A room's name as it is stored: one line, checked against the content policy. */
export function roomTitle(raw?: string | null): string | null {
  const title = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!title) return null;
  const { blocked } = checkContent({ title }, quranIndex());
  if (blocked.length)
    throw new BadRequestException(
      coded('CONTENT_POLICY', undefined, {
        errors: blocked.map((hit) => violationOf({ ...hit, path: 'title' })),
      }),
    );
  return title;
}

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
    private readonly occasions: OccasionStore,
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
    const title = roomTitle(dto.title);
    let room: Room | null = null;
    for (let attempt = 0; attempt < ROOM_CODE_ATTEMPTS && !room; attempt++) {
      try {
        room = await this.prisma.room.create({
          data: {
            code: this.code(),
            hostUserId: userId,
            title,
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
    const dressed = this.flags.isExplicitlyEnabled(DECOR_FLAG);
    const worn = (u: Parameters<typeof wearingOf>[0]) =>
      dressed ? wearingOf(u) : NOTHING_WORN;
    const host = room.members.find((m) => m.userId === room.hostUserId);
    const toPlayer = (m: (typeof room.members)[number]): RoomPlayer => ({
      userId: m.userId,
      name: m.user.name,
      username: m.user.username,
      avatarUrl: m.user.avatarUrl,
      role: m.role,
      connected: connected.has(m.userId),
      joinedAt: m.joinedAt,
      frame: worn(m.user).frame,
      celebration: worn(m.user).celebration,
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
        ownerUserId: room.pinnedById ?? null,
      },
      players,
      spectators,
      teams,
      teamInfo: info,
      scheduledRematch: await this.pendingRematch(roomId),
      joinRequests,
      evening: await this.eveningOf(roomId),
      table: host ? worn(host.user).table : null,
      occasion: me
        ? await this.occasions.dressOf(this.settingsOf(room).nextQuizId)
        : null,
      ...(me && { me: { role: me.role } }),
    };
  }

  /** Written by `EveningEngine`. */
  private async eveningOf(roomId: string): Promise<Evening | null> {
    const raw = await this.redis.client.get(eveningKey(roomId));
    return raw ? (JSON.parse(raw) as Evening) : null;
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
    const owner = room.pinnedById ?? null;
    const existing = room.members.find((m) => m.userId === userId);
    if (!existing) {
      // Someone in the room blocked the joiner, or the joiner blocked them: the
      // two never share a room again. The code does not say which side, or who.
      if (
        await this.blockedAcross(
          userId,
          // A pinned room is its owner's, there or not.
          [...room.members.map((m) => m.userId), ...(owner ? [owner] : [])],
        )
      )
        throw new ForbiddenException(coded('ROOM_UNAVAILABLE'));
      const kept = owner ? await this.keeps(userId, roomId) : false;
      if (room.visibility === 'PRIVATE') {
        const ok =
          userId === owner ||
          kept ||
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
      if (
        role === 'SPECTATOR' &&
        spectators >= settings.maxSpectators &&
        userId !== owner
      )
        throw new ForbiddenException(coded('ROOM_FULL'));
      // Whoever plays in a pinned room keeps it, up to its limit of players.
      const keptAt =
        owner && !kept && (await this.keepsRoom(roomId)) ? new Date() : null;
      await this.prisma.roomMember.upsert({
        where: { roomId_userId: { roomId, userId } },
        update: {
          role,
          leftAt: null,
          joinedAt: new Date(),
          ...(keptAt && { keptAt }),
        },
        create: { roomId, userId, role, ...(keptAt && { keptAt }) },
      });
      await this.prisma.room.update({
        where: { id: roomId },
        data: { lastActivityAt: new Date() },
      });
    }
    await this.markConnected(roomId, userId, true);
    if (owner) await this.settleHost(roomId, userId);
    return this.state(roomId, userId);
  }

  /** Whether the player keeps this pinned room, so they come back without a code. */
  private async keeps(userId: string, roomId: string): Promise<boolean> {
    const row = await this.prisma.roomMember.findUnique({
      where: { roomId_userId: { roomId, userId } },
      select: { keptAt: true },
    });
    return row?.keptAt != null;
  }

  /** Whether a pinned room still takes one more player to remember. */
  private async keepsRoom(roomId: string): Promise<boolean> {
    const kept = await this.prisma.roomMember.count({
      where: { roomId, keptAt: { not: null } },
    });
    return kept < PINNED_ROOM_KEEPERS;
  }

  /**
   * Who runs a pinned room: its owner whenever they are in it, else its host
   * for as long as that player is here, else the earliest-joined player who is.
   * During a match only an empty chair is filled: a host whose socket dropped
   * has the engine's grace to come back, and a party's table is not handed over
   * under its players. No change to a room that is not pinned.
   */
  async settleHost(roomId: string, arriving?: string): Promise<void> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: {
        hostUserId: true,
        pinnedById: true,
        status: true,
        members: {
          where: { leftAt: null },
          orderBy: { joinedAt: 'asc' },
          select: { userId: true, role: true },
        },
      },
    });
    if (!room?.pinnedById || room.status === 'CLOSED') return;
    const seated = room.members ?? [];
    const playing = room.status !== 'OPEN';
    if (playing && seated.some((m) => m.userId === room.hostUserId)) return;
    let connected = await this.connectedSet(roomId);
    // The set is a record and the sockets are the truth: a record left behind
    // by a restart must not keep an empty room from the player who enters it.
    if (arriving && (await this.realtime.memberSockets(roomId)) === 0)
      connected = new Set([arriving]);
    const here = seated.filter((m) => connected.has(m.userId));
    const byId = (id: string) => here.find((m) => m.userId === id);
    const next =
      byId(room.pinnedById) ??
      byId(room.hostUserId) ??
      here.find((m) => m.role !== 'SPECTATOR') ??
      here[0];
    if (!next) return;
    if (next.userId === room.hostUserId && next.role === 'HOST') return;
    await this.handHost(roomId, next.userId);
  }

  /**
   * A reaction from a member of the room, to one other member or to everyone.
   * Two players who blocked one another do not reach each other with it; the
   * sender is not told, as with every other sign of a block.
   */
  async react(
    userId: string,
    roomId: string,
    kind: ReactionKind,
    toUserId: string | null,
  ): Promise<{ sent: boolean }> {
    if (!this.flags.isExplicitlyEnabled(REACTIONS_FLAG))
      throw new ForbiddenException(coded('REACTIONS_OFF'));
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: {
        status: true,
        settings: true,
        members: {
          where: {
            leftAt: null,
            userId: { in: toUserId ? [userId, toUserId] : [userId] },
          },
          select: { userId: true },
        },
      },
    });
    if (!room || room.status === 'CLOSED')
      throw new NotFoundException(coded('ROOM_NOT_FOUND'));
    const here = new Set(room.members.map((m) => m.userId));
    if (!here.has(userId))
      throw new ForbiddenException(coded('ROOM_UNAVAILABLE'));
    if (this.settingsOf(room).reactions === false)
      throw new ForbiddenException(coded('REACTIONS_OFF'));
    // They left while it was on its way.
    if (toUserId && !here.has(toUserId)) return { sent: false };
    if (toUserId && (await this.blockedAcross(userId, [toUserId])))
      return { sent: false };
    this.realtime.toRoom(roomId, 'room:reaction', {
      userId,
      toUserId,
      kind,
      serverNow: Date.now(),
    });
    return { sent: true };
  }

  /** Whether [userId] and any of [others] have blocked one another. */
  async blockedAcross(userId: string, others: string[]) {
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
      // A pinned room is run by whoever is still in it, a spectator too, and
      // waits for its players instead of closing.
      const watching = await this.watcherOfPinned(roomId, connected);
      if (watching) {
        await this.handHost(roomId, watching);
        return watching;
      }
      if (await this.rest(roomId)) return null;
      await this.close(roomId);
      return null;
    }
    await this.handHost(roomId, next.userId);
    return next.userId;
  }

  /** The first connected spectator of a pinned room; null for any other room. */
  private async watcherOfPinned(roomId: string, connected: Set<string>) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: {
        pinnedById: true,
        members: {
          where: { leftAt: null, role: 'SPECTATOR' },
          orderBy: { joinedAt: 'asc' },
          select: { userId: true },
        },
      },
    });
    if (!room?.pinnedById) return null;
    return room.members.find((m) => connected.has(m.userId))?.userId ?? null;
  }

  /** Makes a seated player the host, and tells the room. */
  private async handHost(roomId: string, userId: string) {
    await this.prisma.$transaction([
      this.prisma.room.update({
        where: { id: roomId },
        data: { hostUserId: userId },
      }),
      this.prisma.roomMember.updateMany({
        where: { roomId, role: 'HOST' },
        data: { role: 'PLAYER' },
      }),
      this.prisma.roomMember.update({
        where: { roomId_userId: { roomId, userId } },
        data: { role: 'HOST' },
      }),
    ]);
    this.realtime.toRoom(roomId, 'room:host_changed', {
      hostUserId: userId,
      serverNow: Date.now(),
    });
  }

  /**
   * Empties a pinned room nobody is playing in and leaves it open for its
   * players: every seat is free, the owner is the host again and what the last
   * evening left behind (sides, a countdown, the call) is gone. False for a
   * room that is not pinned. A match still running is left to the engine,
   * whose pause timer ends it and opens the room again.
   */
  async rest(roomId: string): Promise<boolean> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { pinnedById: true, status: true },
    });
    if (!room?.pinnedById || room.status === 'CLOSED') return false;
    await this.prisma.$transaction([
      this.prisma.roomMember.updateMany({
        where: { roomId, leftAt: null },
        data: { leftAt: new Date() },
      }),
      this.prisma.roomMember.updateMany({
        where: { roomId, role: 'HOST' },
        data: { role: 'PLAYER' },
      }),
      this.prisma.room.update({
        where: { id: roomId },
        data: {
          hostUserId: room.pinnedById,
          ...(!(await this.currentMatchId(roomId)) && { status: 'OPEN' }),
        },
      }),
      // Nobody is left to answer them.
      this.prisma.roomJoinRequest.updateMany({
        where: { roomId, status: { in: ['PENDING', 'APPROVED'] } },
        data: { status: 'EXPIRED' },
      }),
    ]);
    await this.redis.client.del(
      `room:${roomId}:connected`,
      `room:${roomId}:empty-at`,
      `room:${roomId}:teams`,
      `room:${roomId}:team-info`,
      `room:${roomId}:silenced`,
      `room:${roomId}:rematch`,
    );
    void this.calls.close(roomId);
    return true;
  }

  /**
   * Pins the room to its host, who owns it from then on: it stays when everyone
   * leaves, and everyone seated now keeps it on their home. Pinning it again
   * only renames it.
   */
  async pin(
    userId: string,
    roomId: string,
    title?: string,
  ): Promise<RoomState> {
    const room = await this.openRoom(roomId);
    if (room.pinnedById && room.pinnedById !== userId)
      throw new ForbiddenException(coded('NOT_ROOM_OWNER'));
    if (!room.pinnedById && room.hostUserId !== userId)
      throw new ForbiddenException(coded('NOT_HOST'));
    // A 1v1 room is made for its one match and is over with it.
    if (room.code.startsWith('SD') && room.title === 'Showdown')
      throw new BadRequestException(
        coded('BAD_REQUEST', undefined, {
          details: ['a showdown room cannot be pinned'],
        }),
      );
    const name = title === undefined ? room.title : roomTitle(title);
    if (!room.pinnedById) {
      const pinned = await this.prisma.room.count({
        where: { pinnedById: userId, status: { not: 'CLOSED' } },
      });
      if (pinned >= PINNED_ROOMS_PER_OWNER)
        throw new ConflictException(
          coded('PINNED_ROOMS_LIMIT', { max: PINNED_ROOMS_PER_OWNER }),
        );
    }
    const now = new Date();
    const seated = await this.prisma.roomMember.findMany({
      where: { roomId, leftAt: null },
      orderBy: { joinedAt: 'asc' },
      select: { userId: true },
    });
    const keepers = [
      userId,
      ...seated.map((m) => m.userId).filter((id) => id !== userId),
    ].slice(0, PINNED_ROOM_KEEPERS);
    await this.prisma.$transaction([
      this.prisma.room.update({
        where: { id: roomId },
        data: {
          title: name,
          ...(!room.pinnedById && { pinnedById: userId, pinnedAt: now }),
        },
      }),
      ...(room.pinnedById
        ? []
        : [
            this.prisma.roomMember.updateMany({
              where: { roomId, userId: { in: keepers } },
              data: { keptAt: now },
            }),
          ]),
    ]);
    this.tellInfo(roomId, name, userId);
    return this.state(roomId, userId);
  }

  /**
   * The owner lets a pinned room go: it is an ordinary room again, on nobody's
   * home but of those seated in it, and closes at once when nobody is.
   */
  async unpin(userId: string, roomId: string): Promise<{ closed: boolean }> {
    const room = await this.openRoom(roomId);
    if (!room.pinnedById) throw new ConflictException(coded('ROOM_NOT_PINNED'));
    if (room.pinnedById !== userId)
      throw new ForbiddenException(coded('NOT_ROOM_OWNER'));
    const seated = await this.prisma.roomMember.count({
      where: { roomId, leftAt: null },
    });
    if (!seated) {
      await this.close(roomId);
      return { closed: true };
    }
    await this.prisma.$transaction([
      this.prisma.room.update({
        where: { id: roomId },
        data: { pinnedById: null, pinnedAt: null },
      }),
      this.prisma.roomMember.updateMany({
        where: { roomId, keptAt: { not: null } },
        data: { keptAt: null },
      }),
    ]);
    this.tellInfo(roomId, room.title, null);
    return { closed: false };
  }

  /**
   * A player takes a pinned room off their home: they need its code to come
   * back. Its owner has `unpin` for that.
   */
  async forget(userId: string, roomId: string): Promise<{ removed: true }> {
    const room = await this.openRoom(roomId);
    if (room.pinnedById === userId)
      throw new BadRequestException(
        coded('BAD_REQUEST', undefined, {
          details: ['the owner unpins the room instead'],
        }),
      );
    await this.prisma.roomMember.updateMany({
      where: { roomId, userId },
      data: { keptAt: null },
    });
    return { removed: true };
  }

  /** A pinned room is named by its owner, any other by its host. */
  async rename(
    userId: string,
    roomId: string,
    title: string,
  ): Promise<{ title: string | null }> {
    const room = await this.openRoom(roomId);
    if (room.pinnedById && room.pinnedById !== userId)
      throw new ForbiddenException(coded('NOT_ROOM_OWNER'));
    if (!room.pinnedById && room.hostUserId !== userId)
      throw new ForbiddenException(coded('NOT_HOST'));
    const name = roomTitle(title);
    await this.prisma.room.update({
      where: { id: roomId },
      data: { title: name },
    });
    this.tellInfo(roomId, name, room.pinnedById);
    return { title: name };
  }

  /**
   * «نادي الناس»: tells the players who keep a pinned room and are not in it
   * that [userId] is there and wants to play. One call a room every
   * `ROOM_CALL_ROOM_SEC`, and no player hears about the same room twice within
   * `ROOM_CALL_PLAYER_SEC`. A call that reached nobody starts no wait.
   */
  async callPlayers(
    userId: string,
    roomId: string,
  ): Promise<{ notified: number; away: number; nextCallAt: number | null }> {
    const room = await this.openRoom(roomId);
    if (!room.pinnedById) throw new ConflictException(coded('ROOM_NOT_PINNED'));
    const rows = await this.prisma.roomMember.findMany({
      where: { roomId, OR: [{ leftAt: null }, { keptAt: { not: null } }] },
      select: { userId: true, leftAt: true, keptAt: true },
    });
    if (!rows.some((m) => m.userId === userId && m.leftAt === null))
      throw new ForbiddenException(coded('JOIN_ROOM_FIRST'));
    const roomKey = `room:${roomId}:called`;
    const claimed = await this.redis.client.set(
      roomKey,
      '1',
      'EX',
      ROOM_CALL_ROOM_SEC,
      'NX',
    );
    if (!claimed) {
      const seconds = Math.max(1, await this.redis.client.ttl(roomKey));
      throw new ConflictException(
        coded('ROOM_CALL_COOLDOWN', {
          minutes: Math.ceil(seconds / 60),
          seconds,
        }),
      );
    }
    const [here, blocked, caller] = await Promise.all([
      this.connectedSet(roomId),
      this.blockedWith(userId),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true },
      }),
    ]);
    const away = rows
      .filter((m) => m.keptAt !== null)
      .map((m) => m.userId)
      .filter((id) => id !== userId && !here.has(id) && !blocked.includes(id));
    const told = await Promise.all(
      away.map((id) => this.callOne(id, roomId, room, caller?.name)),
    );
    const notified = told.filter(Boolean).length;
    if (!notified) await this.redis.client.del(roomKey);
    return {
      notified,
      away: away.length,
      nextCallAt: notified ? Date.now() + ROOM_CALL_ROOM_SEC * 1000 : null,
    };
  }

  private async callOne(
    userId: string,
    roomId: string,
    room: { code: string; title: string | null },
    callerName?: string | null,
  ): Promise<boolean> {
    const key = `room:${roomId}:called:${userId}`;
    const first = await this.redis.client.set(
      key,
      '1',
      'EX',
      ROOM_CALL_PLAYER_SEC,
      'NX',
    );
    if (!first) return false;
    const how = await this.push
      .send(userId, {
        kind: 'room_call',
        vars: { name: callerName, room: room.title ?? room.code },
        data: { roomId, roomCode: room.code },
      })
      .catch(() => 'skipped' as const);
    if (how !== 'skipped') return true;
    await this.redis.client.del(key);
    return false;
  }

  /** Who may close the room: the owner of a pinned one, the host of another. */
  async assertCanClose(userId: string, roomId: string) {
    const room = await this.openRoom(roomId);
    if (room.pinnedById) {
      if (room.pinnedById !== userId)
        throw new ForbiddenException(coded('NOT_ROOM_OWNER'));
    } else if (room.hostUserId !== userId)
      throw new ForbiddenException(coded('NOT_HOST'));
  }

  private async openRoom(roomId: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: {
        code: true,
        title: true,
        status: true,
        hostUserId: true,
        pinnedById: true,
      },
    });
    if (!room || room.status === 'CLOSED')
      throw new NotFoundException(coded('ROOM_NOT_FOUND'));
    return room;
  }

  private tellInfo(
    roomId: string,
    title: string | null,
    ownerUserId: string | null,
  ) {
    this.realtime.toRoom(roomId, 'room:info_changed', {
      title,
      ownerUserId,
      serverNow: Date.now(),
    });
  }

  async assertHost(userId: string, roomId: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: {
        hostUserId: true,
        status: true,
        settings: true,
        visibility: true,
        pinnedById: true,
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
      occasion: await this.occasions.dressOf(settings.nextQuizId),
      serverNow: Date.now(),
    });
    if (before.autoRematch && !settings.autoRematch)
      await this.cancelPendingRematch(roomId, 'disabled');
    return settings;
  }

  async kick(hostId: string, roomId: string, userId: string) {
    const room = await this.assertHost(hostId, roomId);
    if (userId === hostId)
      throw new BadRequestException(coded('CANNOT_KICK_SELF'));
    // Whoever runs a pinned room for now cannot put its owner out.
    if (userId === room.pinnedById)
      throw new ForbiddenException(coded('NOT_ROOM_OWNER'));
    await this.prisma.roomMember.updateMany({
      where: { roomId, userId, leftAt: null },
      data: { leftAt: new Date(), keptAt: null },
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
      data: {
        status: 'CLOSED',
        closedAt: new Date(),
        pinnedById: null,
        pinnedAt: null,
      },
    });
    await this.prisma.roomMember.updateMany({
      where: { roomId, keptAt: { not: null } },
      data: { keptAt: null },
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
    // The owner of a pinned room who came in during the match runs it from here.
    if (status === 'OPEN') await this.settleHost(roomId);
  }

  async publicRooms(lang?: string, cursor?: string, limit = 20) {
    const rows = await this.prisma.room.findMany({
      where: {
        visibility: 'PUBLIC',
        status: { not: 'CLOSED' },
        members: SEATED,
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

  /**
   * The rooms I have a seat in and the pinned rooms I keep, pinned first. A
   * pinned room can have nobody in it. One whose owner and I blocked one
   * another is left out: its door is shut both ways.
   */
  async myRooms(userId: string) {
    const blocked = await this.blockedWith(userId);
    const rows = await this.prisma.roomMember.findMany({
      where: {
        userId,
        OR: [{ leftAt: null }, { keptAt: { not: null } }],
        room: {
          status: { not: 'CLOSED' },
          ...(blocked.length && {
            OR: [{ pinnedById: null }, { pinnedById: { notIn: blocked } }],
          }),
        },
      },
      orderBy: [
        { room: { pinnedAt: { sort: 'desc', nulls: 'last' } } },
        { room: { lastActivityAt: 'desc' } },
      ],
      take: 20,
      select: {
        role: true,
        leftAt: true,
        room: {
          select: {
            id: true,
            code: true,
            title: true,
            lang: true,
            status: true,
            visibility: true,
            hostUserId: true,
            pinnedById: true,
            lastActivityAt: true,
            _count: { select: { members: { where: { leftAt: null } } } },
          },
        },
      },
    });
    const here = await this.connectedCounts(rows.map((r) => r.room.id));
    return rows.map(({ role, leftAt, room: { pinnedById, ...room } }) => ({
      ...room,
      members: room._count.members,
      myRole: role,
      ownerUserId: pinnedById ?? null,
      seated: leftAt === null,
      connected: here.get(room.id) ?? 0,
    }));
  }

  /** Everyone the player and another blocked, whichever side did it. */
  async blockedWith(userId: string): Promise<string[]> {
    const rows = await this.prisma.friendship.findMany({
      where: {
        status: 'BLOCKED',
        OR: [{ requesterId: userId }, { addresseeId: userId }],
      },
      select: { requesterId: true, addresseeId: true },
    });
    return rows.map((b) =>
      b.requesterId === userId ? b.addresseeId : b.requesterId,
    );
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
    const blocked = await this.blockedWith(viewerId);
    const rows = await this.prisma.room.findMany({
      where: {
        status: { not: 'CLOSED' },
        OR: [{ visibility: 'PUBLIC' }, { visibility: 'PRIVATE', listed: true }],
        host: { isBanned: false },
        members: SEATED,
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
