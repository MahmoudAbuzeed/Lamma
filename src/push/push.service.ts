import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DevicePlatform } from '@prisma/client';
import * as admin from 'firebase-admin';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { RealtimeService } from '../realtime/realtime.service';

export interface PushMessage {
  kind:
    | 'invite'
    | 'room_opened_by_friend'
    | 'match_starting'
    | 'friend_request'
    | 'friend_accepted'
    | 'friend_joined_app'
    | 'generic';
  title: string;
  body: string;
  data?: Record<string, string>;
}

/** Socket first when the user is online; FCM (APNs through FCM) otherwise. */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  private readonly app: admin.app.App | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly flags: FeatureFlagService,
    private readonly realtime: RealtimeService,
    config: ConfigService,
  ) {
    const b64 = config.get<string>('FIREBASE_SERVICE_ACCOUNT_B64') || '';
    let app: admin.app.App | null = null;
    if (b64) {
      try {
        const creds = JSON.parse(
          Buffer.from(b64, 'base64').toString('utf8'),
        ) as admin.ServiceAccount;
        app = admin.apps.length
          ? admin.app()
          : admin.initializeApp({ credential: admin.credential.cert(creds) });
      } catch (err) {
        this.logger.error(`Firebase init failed: ${(err as Error).message}`);
      }
    } else {
      this.logger.warn(
        'FIREBASE_SERVICE_ACCOUNT_B64 not set: push is socket-only',
      );
    }
    this.app = app;
  }

  isConfigured(): boolean {
    return !!this.app;
  }

  async register(
    userId: string,
    token: string,
    platform: DevicePlatform,
    lang: string,
  ) {
    return this.prisma.deviceToken.upsert({
      where: { token },
      update: { userId, platform, lang },
      create: { userId, token, platform, lang },
    });
  }

  async unregister(token: string) {
    await this.prisma.deviceToken.deleteMany({ where: { token } });
    return { removed: true };
  }

  /** Returns how the message was delivered. */
  async send(
    userId: string,
    msg: PushMessage,
  ): Promise<'socket' | 'push' | 'skipped'> {
    if (!this.flags.isEnabled('push')) return 'skipped';
    if (await this.realtime.isOnline(userId)) {
      this.realtime.toUser(userId, 'notify', { ...msg, serverNow: Date.now() });
      return 'socket';
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { pushEnabled: true },
    });
    if (!user?.pushEnabled) return 'skipped';
    const tokens = await this.prisma.deviceToken.findMany({
      where: { userId },
      select: { token: true },
    });
    if (!tokens.length || !this.app) {
      this.logger.debug(`[PUSH-DRY] ${userId} ${msg.kind}: ${msg.title}`);
      return 'skipped';
    }
    const res = await admin.messaging(this.app).sendEachForMulticast({
      tokens: tokens.map((t) => t.token),
      notification: { title: msg.title, body: msg.body },
      data: { kind: msg.kind, ...(msg.data ?? {}) },
      android: { priority: 'high' },
      apns: { payload: { aps: { sound: 'default' } } },
    });
    const invalid = res.responses
      .map((r, i) =>
        !r.success &&
        [
          'messaging/registration-token-not-registered',
          'messaging/invalid-registration-token',
        ].includes(r.error?.code ?? '')
          ? tokens[i].token
          : null,
      )
      .filter((t): t is string => !!t);
    if (invalid.length)
      await this.prisma.deviceToken.deleteMany({
        where: { token: { in: invalid } },
      });
    return 'push';
  }

  /** Once per room per friend. */
  async notifyFriendsRoomOpened(
    hostId: string,
    roomId: string,
    roomCode: string,
    title: string | null,
  ) {
    const host = await this.prisma.user.findUnique({
      where: { id: hostId },
      select: { name: true },
    });
    const friends = await this.prisma.friendship.findMany({
      where: {
        status: 'ACCEPTED',
        OR: [{ requesterId: hostId }, { addresseeId: hostId }],
      },
      select: { requesterId: true, addresseeId: true },
    });
    for (const f of friends) {
      const friendId = f.requesterId === hostId ? f.addresseeId : f.requesterId;
      const ok = await this.redis.client.set(
        `push:room-open:${roomId}:${friendId}`,
        '1',
        'EX',
        6 * 3600,
        'NX',
      );
      if (!ok) continue;
      await this.send(friendId, {
        kind: 'room_opened_by_friend',
        title: `${host?.name ?? 'صاحبك'} فتح أوضة`,
        body: title ?? 'تعال العب معاه',
        data: { roomId, roomCode },
      });
    }
  }
}
