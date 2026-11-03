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
  RoomServiceClient,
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
import { coded } from '../i18n';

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
  private readonly client: RoomServiceClient | null;
  private readonly receiver: WebhookReceiver | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    private readonly realtime: RealtimeService,
    private readonly rooms: RoomService,
    private readonly entitlements: EntitlementService,
    config: ConfigService,
  ) {
    this.url = config.get<string>('LIVEKIT_URL') || '';
    this.apiKey = config.get<string>('LIVEKIT_API_KEY') || '';
    this.apiSecret = config.get<string>('LIVEKIT_API_SECRET') || '';
    const httpUrl = this.url.replace(/^ws/, 'http');
    this.client = this.isConfigured()
      ? new RoomServiceClient(httpUrl, this.apiKey, this.apiSecret)
      : null;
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
    return `room-${roomId}`;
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
      canPublishSources: video ? undefined : [TrackSource.MICROPHONE],
    });
    const token = await at.toJwt();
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
        simulcast: true,
        adaptiveStream: true,
        dynacast: true,
        audioOnlyAfterPoorMs: 5000,
      },
    };
  }

  async mute(hostId: string, roomId: string, userId?: string) {
    await this.rooms.assertHost(hostId, roomId);
    if (!this.client) return { muted: 0 };
    const room = this.roomName(roomId);
    const participants = await this.client
      .listParticipants(room)
      .catch(() => []);
    let muted = 0;
    for (const p of participants) {
      if (userId && p.identity !== userId) continue;
      if (p.identity === hostId && !userId) continue;
      for (const t of p.tracks) {
        if (t.type === TrackType.AUDIO && !t.muted) {
          await this.client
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
    if (this.client)
      await this.client
        .removeParticipant(this.roomName(roomId), userId)
        .catch(() => undefined);
    return { removed: true };
  }

  async closeRoom(roomId: string) {
    if (this.client)
      await this.client
        .deleteRoom(this.roomName(roomId))
        .catch(() => undefined);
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
        event.event === 'participant_left')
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
