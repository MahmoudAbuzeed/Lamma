import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DevicePlatform } from '@prisma/client';
import * as admin from 'firebase-admin';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { RealtimeService } from '../realtime/realtime.service';
import { PushMessage, renderPush } from './push.render';

export type { PushKind, PushMessage, PushVars } from './push.render';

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
        ) as admin.ServiceAccount & { project_id?: string };
        app = admin.apps.length
          ? admin.app()
          : admin.initializeApp({ credential: admin.credential.cert(creds) });
        // A device token is only reachable from the Firebase project the app
        // was built for (the app's google-services.json and plist).
        this.logger.log(
          `Push goes through Firebase project ${creds.project_id ?? 'unknown'}`,
        );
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

  /** Only the owner's row is removed, so a leaked token can't silence someone else's device. */
  async unregister(userId: string, token: string) {
    await this.prisma.deviceToken.deleteMany({ where: { token, userId } });
    return { removed: true };
  }

  /** Returns how the message was delivered. */
  async send(
    userId: string,
    msg: PushMessage,
  ): Promise<'socket' | 'push' | 'skipped'> {
    if (!this.flags.isEnabled('push')) return 'skipped';
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { pushEnabled: true, locale: true, isBanned: true },
    });
    if (!user || user.isBanned) return 'skipped';
    const { title, body } = renderPush(user.locale, msg);
    if (await this.realtime.isOnline(userId)) {
      this.realtime.toUser(userId, 'notify', {
        kind: msg.kind,
        title,
        body,
        ...(msg.data && { data: msg.data }),
        serverNow: Date.now(),
      });
      return 'socket';
    }
    if (!user.pushEnabled) return 'skipped';
    const tokens = await this.prisma.deviceToken.findMany({
      where: { userId },
      select: { token: true },
    });
    if (!tokens.length || !this.app) {
      this.logger.debug(`[PUSH-DRY] ${userId} ${msg.kind}: ${title}`);
      return 'skipped';
    }
    const res = await admin.messaging(this.app).sendEachForMulticast({
      tokens: tokens.map((t) => t.token),
      notification: { title, body },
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

  /** Members who are not connected when the host starts, once per match. */
  async notifyMatchStarting(roomId: string, matchId: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { code: true, hostUserId: true },
    });
    if (!room) return;
    const members = await this.prisma.roomMember.findMany({
      where: { roomId, leftAt: null },
      select: { userId: true },
    });
    const connected = new Set(
      await this.redis.client.smembers(`room:${roomId}:connected`),
    );
    for (const m of members) {
      if (m.userId === room.hostUserId || connected.has(m.userId)) continue;
      const ok = await this.redis.client.set(
        `push:match-start:${matchId}:${m.userId}`,
        '1',
        'EX',
        3600,
        'NX',
      );
      if (!ok) continue;
      await this.send(m.userId, {
        kind: 'match_starting',
        data: { roomId, roomCode: room.code, matchId },
      });
    }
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
        vars: { name: host?.name },
        bodyOverride: title ?? undefined,
        data: { roomId, roomCode },
      });
    }
  }
}
