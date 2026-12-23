import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { PushService } from '../push/push.service';
import { runInBackground } from '../common/utils/run-in-background';
import { searchTerm } from '../common/utils/search-term';
import { coded } from '../i18n';

export const USER_SELECT = {
  id: true,
  name: true,
  username: true,
  avatarUrl: true,
  country: true,
  xp: true,
} satisfies Prisma.UserSelect;

@Injectable()
export class SocialService {
  private readonly linkBase: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly push: PushService,
    config: ConfigService,
  ) {
    this.linkBase = (
      config.get<string>('APP_LINK_BASE') || 'https://app.example.com'
    ).replace(/\/$/, '');
  }

  private async resolve(
    userId: string,
    ref: { userId?: string; username?: string },
  ) {
    const target = ref.userId
      ? await this.prisma.user.findUnique({
          where: { id: ref.userId },
          select: { ...USER_SELECT, isGuest: true },
        })
      : ref.username
        ? await this.prisma.user.findUnique({
            where: { username: ref.username },
            select: { ...USER_SELECT, isGuest: true },
          })
        : null;
    if (!target) throw new NotFoundException(coded('USER_NOT_FOUND'));
    if (target.id === userId)
      throw new BadRequestException(coded('CANNOT_FRIEND_SELF'));
    return target;
  }

  async request(userId: string, ref: { userId?: string; username?: string }) {
    const target = await this.resolve(userId, ref);
    const me = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isGuest: true, name: true },
    });
    if (me?.isGuest) throw new ForbiddenException(coded('GUEST_RESTRICTED'));
    const existing = await this.prisma.friendship.findFirst({
      where: {
        OR: [
          { requesterId: userId, addresseeId: target.id },
          { requesterId: target.id, addresseeId: userId },
        ],
      },
    });
    if (existing?.status === 'BLOCKED')
      throw new ForbiddenException(coded('USER_BLOCKED'));
    if (existing?.status === 'ACCEPTED')
      return { status: 'ACCEPTED', friend: target };
    if (existing && existing.requesterId === target.id)
      return this.accept(userId, existing.id);
    if (existing) return { status: 'PENDING', friend: target };
    await this.prisma.friendship.create({
      data: { requesterId: userId, addresseeId: target.id },
    });
    this.realtime.toUser(target.id, 'social:friend_request', {
      from: { id: userId, name: me?.name },
      serverNow: Date.now(),
    });
    runInBackground(
      this.push.send(target.id, {
        kind: 'friend_request',
        vars: { name: me?.name },
        data: { userId },
      }),
      'push.friend_request',
    );
    return { status: 'PENDING', friend: target };
  }

  async accept(userId: string, friendshipId: string) {
    const f = await this.prisma.friendship.findUnique({
      where: { id: friendshipId },
      include: {
        requester: { select: USER_SELECT },
        addressee: { select: USER_SELECT },
      },
    });
    if (!f || f.addresseeId !== userId)
      throw new NotFoundException(coded('FRIEND_REQUEST_NOT_FOUND'));
    if (f.status === 'ACCEPTED')
      return { status: 'ACCEPTED', friend: f.requester };
    await this.prisma.friendship.update({
      where: { id: friendshipId },
      data: { status: 'ACCEPTED', acceptedAt: new Date() },
    });
    this.realtime.toUser(f.requesterId, 'social:friend_accepted', {
      friend: f.addressee,
      serverNow: Date.now(),
    });
    runInBackground(
      this.push.send(f.requesterId, {
        kind: 'friend_accepted',
        vars: { name: f.addressee.name },
        data: { userId },
      }),
      'push.friend_accepted',
    );
    return { status: 'ACCEPTED', friend: f.requester };
  }

  async decline(userId: string, friendshipId: string) {
    const f = await this.prisma.friendship.findUnique({
      where: { id: friendshipId },
    });
    if (!f || f.addresseeId !== userId)
      throw new NotFoundException(coded('FRIEND_REQUEST_NOT_FOUND'));
    await this.prisma.friendship.delete({ where: { id: friendshipId } });
    return { declined: true };
  }

  async remove(userId: string, friendId: string) {
    await this.prisma.friendship.deleteMany({
      where: {
        status: 'ACCEPTED',
        OR: [
          { requesterId: userId, addresseeId: friendId },
          { requesterId: friendId, addresseeId: userId },
        ],
      },
    });
    return { removed: true };
  }

  async block(userId: string, targetId: string) {
    if (targetId === userId)
      throw new BadRequestException(coded('BAD_REQUEST'));
    await this.prisma.friendship.deleteMany({
      where: {
        OR: [
          { requesterId: userId, addresseeId: targetId },
          { requesterId: targetId, addresseeId: userId },
        ],
      },
    });
    await this.prisma.friendship.create({
      data: { requesterId: userId, addresseeId: targetId, status: 'BLOCKED' },
    });
    return { blocked: true };
  }

  /** The people [userId] blocked, newest first. */
  async blocked(userId: string) {
    const rows = await this.prisma.friendship.findMany({
      where: { requesterId: userId, status: 'BLOCKED' },
      include: { addressee: { select: USER_SELECT } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((f) => f.addressee);
  }

  async unblock(userId: string, targetId: string) {
    await this.prisma.friendship.deleteMany({
      where: { requesterId: userId, addresseeId: targetId, status: 'BLOCKED' },
    });
    return { blocked: false };
  }

  async friends(userId: string, q?: string) {
    const term = searchTerm(q)?.toLowerCase().replace(/^@/, '');
    const match: Prisma.UserWhereInput | undefined = term
      ? {
          OR: [
            { username: { startsWith: term } },
            { name: { contains: term, mode: 'insensitive' } },
          ],
        }
      : undefined;
    const rows = await this.prisma.friendship.findMany({
      where: {
        status: 'ACCEPTED',
        OR: [
          { requesterId: userId, ...(match && { addressee: match }) },
          { addresseeId: userId, ...(match && { requester: match }) },
        ],
      },
      include: {
        requester: { select: USER_SELECT },
        addressee: { select: USER_SELECT },
      },
      orderBy: { acceptedAt: 'desc' },
    });
    const friends = rows.map((f) =>
      f.requesterId === userId ? f.addressee : f.requester,
    );
    const presence = await this.realtime.presenceOf(friends.map((f) => f.id));
    return friends
      .map((f) => ({ ...f, presence: presence[f.id] }))
      .sort(
        (a, b) =>
          (a.presence.status === 'offline' ? 1 : 0) -
          (b.presence.status === 'offline' ? 1 : 0),
      );
  }

  async requests(userId: string) {
    const incoming = await this.prisma.friendship.findMany({
      where: { addresseeId: userId, status: 'PENDING' },
      include: { requester: { select: USER_SELECT } },
      orderBy: { createdAt: 'desc' },
    });
    const outgoing = await this.prisma.friendship.findMany({
      where: { requesterId: userId, status: 'PENDING' },
      include: { addressee: { select: USER_SELECT } },
      orderBy: { createdAt: 'desc' },
    });
    return {
      incoming: incoming.map((f) => ({
        id: f.id,
        from: f.requester,
        createdAt: f.createdAt,
      })),
      outgoing: outgoing.map((f) => ({
        id: f.id,
        to: f.addressee,
        createdAt: f.createdAt,
      })),
    };
  }

  async search(userId: string, q: string) {
    const term = q.trim().toLowerCase().replace(/^@/, '');
    if (term.length < 2) return [];
    return this.prisma.user.findMany({
      where: {
        isGuest: false,
        id: { not: userId },
        OR: [
          { username: { startsWith: term } },
          { name: { contains: term, mode: 'insensitive' } },
        ],
      },
      select: USER_SELECT,
      take: 20,
    });
  }

  async presence(ids: string[]) {
    return this.realtime.presenceOf(ids.slice(0, 100));
  }

  async inviteLink(userId: string) {
    const code = randomBytes(5)
      .toString('base64url')
      .replace(/[-_]/g, 'x')
      .toUpperCase();
    const invite = await this.prisma.invite.create({
      data: {
        kind: 'FRIEND',
        code,
        fromUserId: userId,
        expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
        maxUses: 100,
      },
    });
    const link = `${this.linkBase}/f/${invite.code}`;
    return {
      code: invite.code,
      link,
      whatsapp: `https://wa.me/?text=${encodeURIComponent(link)}`,
      expiresAt: invite.expiresAt,
    };
  }

  async acceptInviteLink(userId: string, code: string) {
    const invite = await this.prisma.invite.findUnique({
      where: { code: code.toUpperCase() },
    });
    if (
      !invite ||
      invite.kind !== 'FRIEND' ||
      (invite.toUserId && invite.toUserId !== userId)
    )
      throw new NotFoundException(coded('INVITE_EXPIRED'));
    if (invite.fromUserId === userId)
      throw new ConflictException(coded('OWN_INVITE_LINK'));
    const existing = await this.prisma.friendship.findFirst({
      where: {
        OR: [
          { requesterId: userId, addresseeId: invite.fromUserId },
          { requesterId: invite.fromUserId, addresseeId: userId },
        ],
      },
    });
    if (existing?.status === 'BLOCKED')
      throw new ForbiddenException(coded('USER_BLOCKED'));
    // The limits are re-checked inside the UPDATE so concurrent accepts cannot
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
    if (count !== 1) throw new NotFoundException(coded('INVITE_EXPIRED'));
    if (existing)
      await this.prisma.friendship.update({
        where: { id: existing.id },
        data: { status: 'ACCEPTED', acceptedAt: now },
      });
    else
      await this.prisma.friendship.upsert({
        where: {
          requesterId_addresseeId: {
            requesterId: invite.fromUserId,
            addresseeId: userId,
          },
        },
        update: { status: 'ACCEPTED', acceptedAt: now },
        create: {
          requesterId: invite.fromUserId,
          addresseeId: userId,
          status: 'ACCEPTED',
          acceptedAt: now,
        },
      });
    const friend = await this.prisma.user.findUnique({
      where: { id: invite.fromUserId },
      select: USER_SELECT,
    });
    const me = await this.prisma.user.findUnique({
      where: { id: userId },
      select: USER_SELECT,
    });
    this.realtime.toUser(invite.fromUserId, 'social:friend_accepted', {
      friend: me,
      serverNow: Date.now(),
    });
    runInBackground(
      this.push.send(invite.fromUserId, {
        kind: 'friend_joined_app',
        vars: { name: me?.name },
        data: { userId },
      }),
      'push.friend_joined',
    );
    return { status: 'ACCEPTED', friend };
  }
}
