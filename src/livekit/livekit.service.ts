import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AccessToken,
  TrackSource,
  TrackType,
  WebhookReceiver,
  WebhookEvent,
} from 'livekit-server-sdk';
import { PrismaService } from '../prisma/prisma.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { RealtimeService } from '../realtime/realtime.service';
import { RoomService } from '../room/room.service';
import { EntitlementService } from '../subscription/entitlement.service';
import { randomBytes } from 'crypto';
import {
  CallRoomsService,
  isWatchIdentity,
  WATCH_IDENTITY_PREFIX,
} from './call-rooms.service';
import { coded } from '../i18n';
import { recordServerEvent } from '../analytics/server-events';

/**
 * The height a player on stage (the actor of an Aflam turn) may publish at,
 * whatever their plan: one stream at a time is drawn large for the whole room.
 */
export const STAGE_VIDEO_HEIGHT = 720;

/**
 * Audio/video rooms. The backend only mints tokens and controls rooms; media
 * flows between phones and LiveKit. One LiveKit room per social room so the
 * call survives "play again".
 */
@Injectable()
export class LivekitService {
  private readonly logger = new Logger(LivekitService.name);
  private readonly url: string;
  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly receiver: WebhookReceiver | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    private readonly realtime: RealtimeService,
    private readonly rooms: RoomService,
    private readonly entitlements: EntitlementService,
    private readonly calls: CallRoomsService,
    config: ConfigService,
  ) {
    this.url = config.get<string>('LIVEKIT_URL') || '';
    this.apiKey = config.get<string>('LIVEKIT_API_KEY') || '';
    this.apiSecret = config.get<string>('LIVEKIT_API_SECRET') || '';
    this.receiver = this.isConfigured()
      ? new WebhookReceiver(this.apiKey, this.apiSecret)
      : null;
    if (!this.isConfigured())
      this.logger.warn(
        'LiveKit not configured: audio/video rooms are disabled',
      );
  }

  isConfigured(): boolean {
    return !!this.url && !!this.apiKey && !!this.apiSecret;
  }

  roomName(roomId: string): string {
    return this.calls.roomName(roomId);
  }

  async token(userId: string, roomId: string) {
    if (!this.isConfigured())
      throw new ForbiddenException({
        message: 'Audio/video is not configured',
        code: 'LIVEKIT_OFF',
      });
    const member = await this.prisma.roomMember.findFirst({
      where: { roomId, userId, leftAt: null },
      select: {
        role: true,
        room: { select: { status: true, settings: true } },
        user: { select: { name: true, avatarUrl: true } },
      },
    });
    if (!member || member.room.status === 'CLOSED')
      throw new NotFoundException(coded('LIVEKIT_JOIN_ROOM_FIRST'));
    const settings = this.rooms.settingsOf(member.room);
    const canPublish = member.role !== 'SPECTATOR';
    const video =
      canPublish &&
      settings.videoEnabled &&
      this.flags.isEnabled('video_rooms');
    // The actor on stage in Aflam plays without a word: a token minted during
    // the turn must not hand the microphone back.
    const silenced = video && (await this.rooms.silencedIn(roomId)) === userId;
    const at = new AccessToken(this.apiKey, this.apiSecret, {
      identity: userId,
      name: member.user.name,
      ttl: '2h',
      metadata: JSON.stringify({
        role: member.role,
        avatarUrl: member.user.avatarUrl,
      }),
    });
    at.addGrant({
      roomJoin: true,
      room: this.roomName(roomId),
      canPublish,
      canSubscribe: true,
      canPublishData: false,
      canUpdateOwnMetadata: false,
      canPublishSources: silenced
        ? [TrackSource.CAMERA]
        : video
          ? undefined
          : [TrackSource.MICROPHONE],
    });
    const token = await at.toJwt();
    recordServerEvent(this.prisma, 'call_join', userId, { roomId, video });
    const limits = await this.entitlements.limitsFor(userId);
    await this.prisma.room.updateMany({
      where: { id: roomId, livekitRoom: null },
      data: { livekitRoom: this.roomName(roomId) },
    });
    return {
      url: this.url,
      token,
      roomName: this.roomName(roomId),
      canPublish,
      videoAllowed: video,
      policy: {
        maxVideoHeight: video ? limits.maxVideoHeight : 0,
        stageVideoHeight: video
          ? Math.max(limits.maxVideoHeight, STAGE_VIDEO_HEIGHT)
          : 0,
        simulcast: true,
        adaptiveStream: true,
        dynacast: true,
        audioOnlyAfterPoorMs: 5000,
      },
    };
  }

  /**
   * A moderator's seat in a room's call: subscribe only, and `hidden`, so
   * LiveKit lists it to nobody in the room. The identity is not the user id
   * (`WATCH_IDENTITY_PREFIX`), and the call is not marked as started by it.
   * Null when this server has no LiveKit.
   */
  async watchToken(watcherId: string, roomId: string, until: Date) {
    if (!this.isConfigured()) return null;
    const identity = `${WATCH_IDENTITY_PREFIX}${watcherId}-${randomBytes(4).toString('hex')}`;
    const at = new AccessToken(this.apiKey, this.apiSecret, {
      identity,
      name: 'Lamma',
      ttl: Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000)),
    });
    at.addGrant({
      roomJoin: true,
      room: this.roomName(roomId),
      hidden: true,
      canPublish: false,
      canSubscribe: true,
      canPublishData: false,
      canUpdateOwnMetadata: false,
    });
    return {
      url: this.url,
      token: await at.toJwt(),
      roomName: this.roomName(roomId),
      identity,
    };
  }

  async mute(hostId: string, roomId: string, userId?: string) {
    await this.rooms.assertHost(hostId, roomId);
    const client = this.calls.client;
    if (!client) return { muted: 0 };
    const room = this.roomName(roomId);
    const participants = await client.listParticipants(room).catch(() => []);
    let muted = 0;
    for (const p of participants) {
      if (isWatchIdentity(p.identity)) continue;
      if (userId && p.identity !== userId) continue;
      if (p.identity === hostId && !userId) continue;
      for (const t of p.tracks) {
        if (t.type === TrackType.AUDIO && !t.muted) {
          await client
            .mutePublishedTrack(room, p.identity, t.sid, true)
            .catch(() => undefined);
          muted += 1;
        }
      }
    }
    this.realtime.toRoom(roomId, 'media:muted', {
      byHost: true,
      userId: userId ?? null,
      serverNow: Date.now(),
    });
    return { muted };
  }

  async kick(hostId: string, roomId: string, userId: string) {
    await this.rooms.assertHost(hostId, roomId);
    await this.calls.remove(roomId, userId);
    return { removed: true };
  }

  /** Webhooks only mirror media state; Socket.IO is the truth for game membership. */
  async webhook(
    rawBody: string,
    authorization: string | undefined,
  ): Promise<{ ok: true; event: string }> {
    if (!this.receiver) throw new ForbiddenException(coded('LIVEKIT_OFF'));
    let event: WebhookEvent;
    try {
      event = await this.receiver.receive(rawBody, authorization ?? '');
    } catch (err) {
      throw new UnauthorizedException(
        coded('WEBHOOK_SIGNATURE_INVALID', undefined, {
          details: [(err as Error).message],
        }),
      );
    }
    const roomName = event.room?.name ?? '';
    const roomId = roomName.startsWith('room-') ? roomName.slice(5) : null;
    if (
      roomId &&
      (event.event === 'participant_joined' ||
        event.event === 'participant_left') &&
      !isWatchIdentity(event.participant?.identity)
    ) {
      this.realtime.toRoom(roomId, 'media:participant', {
        userId: event.participant?.identity ?? null,
        joined: event.event === 'participant_joined',
        serverNow: Date.now(),
      });
    }
    if (roomId && event.event === 'room_finished') {
      await this.prisma.room.updateMany({
        where: { id: roomId },
        data: { livekitRoom: null },
      });
    }
    return { ok: true, event: event.event };
  }
}
