import { Logger } from '@nestjs/common';
import { PushService } from './push.service';
import {
  makeConfig,
  makeFlags,
  makePrisma,
  makeRealtime,
  makeRedis,
  PrismaMock,
} from '../../test/kit/mocks';

const mockSend = jest.fn();
const mockInit = jest.fn((_opts: unknown) => ({ name: 'fcm' }));
jest.mock('firebase-admin', () => ({
  apps: [],
  app: jest.fn(),
  initializeApp: (opts: unknown) => mockInit(opts),
  credential: { cert: (c: unknown) => ({ cert: c }) },
  messaging: () => ({
    sendEachForMulticast: (msg: unknown) => mockSend(msg),
  }),
}));

const FIREBASE = Buffer.from(
  JSON.stringify({ project_id: 'p', client_email: 'e', private_key: 'k' }),
).toString('base64');

describe('PushService', () => {
  let prisma: PrismaMock;
  let redis: ReturnType<typeof makeRedis>;
  let flags: ReturnType<typeof makeFlags>;
  let realtime: ReturnType<typeof makeRealtime>;
  const make = (env: Record<string, unknown> = {}) =>
    new PushService(
      prisma as never,
      redis as never,
      flags as never,
      realtime as never,
      makeConfig(env) as never,
    );

  beforeEach(() => {
    prisma = makePrisma();
    redis = makeRedis();
    flags = makeFlags();
    realtime = makeRealtime();
    mockSend.mockReset();
    mockInit.mockClear();
    prisma.user.findUnique.mockResolvedValue({
      pushEnabled: true,
      locale: 'en',
    });
  });

  describe('configuration', () => {
    it('is socket-only without a service account', () => {
      expect(make().isConfigured()).toBe(false);
      expect(mockInit).not.toHaveBeenCalled();
    });

    it('stays unconfigured when the service account is not JSON', () => {
      expect(
        make({ FIREBASE_SERVICE_ACCOUNT_B64: 'bm90LWpzb24=' }).isConfigured(),
      ).toBe(false);
    });

    it('initialises Firebase from the base64 service account', () => {
      expect(
        make({ FIREBASE_SERVICE_ACCOUNT_B64: FIREBASE }).isConfigured(),
      ).toBe(true);
      expect(mockInit).toHaveBeenCalledWith({
        credential: { cert: expect.objectContaining({ project_id: 'p' }) },
      });
    });

    it('names the Firebase project it sends through', () => {
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
      make({ FIREBASE_SERVICE_ACCOUNT_B64: FIREBASE });
      expect(log).toHaveBeenCalledWith('Push goes through Firebase project p');
      log.mockRestore();
    });
  });

  describe('devices', () => {
    it('register upserts by token so a device can change hands', async () => {
      await make().register('u1', 'tok', 'IOS', 'en');
      expect(prisma.deviceToken.upsert).toHaveBeenCalledWith({
        where: { token: 'tok' },
        update: { userId: 'u1', platform: 'IOS', lang: 'en' },
        create: { userId: 'u1', token: 'tok', platform: 'IOS', lang: 'en' },
      });
    });

    it("unregister deletes only the caller's token", async () => {
      await expect(make().unregister('u1', 'tok')).resolves.toEqual({
        removed: true,
      });
      expect(prisma.deviceToken.deleteMany).toHaveBeenCalledWith({
        where: { token: 'tok', userId: 'u1' },
      });
    });
  });

  describe('send', () => {
    const msg = {
      kind: 'friend_request' as const,
      vars: { name: 'Mona' },
      data: { userId: 'x' },
    };

    it('is skipped when the push flag is off', async () => {
      flags.set('push', false);
      expect(await make().send('u1', msg)).toBe('skipped');
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('is skipped for an unknown user', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      expect(await make().send('u1', msg)).toBe('skipped');
    });

    it('is skipped for a banned user, socket and push alike', async () => {
      realtime.isOnline.mockResolvedValue(true);
      prisma.user.findUnique.mockResolvedValue({
        pushEnabled: true,
        locale: 'en',
        isBanned: true,
      });
      expect(
        await make({ FIREBASE_SERVICE_ACCOUNT_B64: FIREBASE }).send('u1', msg),
      ).toBe('skipped');
      expect(realtime.events('notify')).toHaveLength(0);
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('goes over the socket when the user is online, in their locale', async () => {
      realtime.isOnline.mockResolvedValue(true);
      expect(
        await make({ FIREBASE_SERVICE_ACCOUNT_B64: FIREBASE }).send('u1', msg),
      ).toBe('socket');
      const [e] = realtime.events('notify');
      expect(e.to).toBe('user:u1');
      expect(e.payload).toMatchObject({
        kind: 'friend_request',
        data: { userId: 'x' },
        serverNow: expect.any(Number),
      });
      expect((e.payload as any).title).toContain('Mona');
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('is skipped for an offline user who turned push off', async () => {
      prisma.user.findUnique.mockResolvedValue({
        pushEnabled: false,
        locale: 'en',
      });
      expect(
        await make({ FIREBASE_SERVICE_ACCOUNT_B64: FIREBASE }).send('u1', msg),
      ).toBe('skipped');
      expect(prisma.deviceToken.findMany).not.toHaveBeenCalled();
    });

    it('is skipped without device tokens or without Firebase', async () => {
      prisma.deviceToken.findMany.mockResolvedValue([]);
      expect(
        await make({ FIREBASE_SERVICE_ACCOUNT_B64: FIREBASE }).send('u1', msg),
      ).toBe('skipped');
      prisma.deviceToken.findMany.mockResolvedValue([{ token: 't1' }]);
      expect(await make().send('u1', msg)).toBe('skipped');
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('multicasts to every device and prunes dead tokens', async () => {
      prisma.deviceToken.findMany.mockResolvedValue([
        { token: 't1' },
        { token: 't2' },
        { token: 't3' },
      ]);
      mockSend.mockResolvedValue({
        responses: [
          { success: true },
          {
            success: false,
            error: { code: 'messaging/registration-token-not-registered' },
          },
          { success: false, error: { code: 'messaging/internal-error' } },
        ],
      });
      expect(
        await make({ FIREBASE_SERVICE_ACCOUNT_B64: FIREBASE }).send('u1', msg),
      ).toBe('push');
      expect(mockSend.mock.calls[0][0]).toMatchObject({
        tokens: ['t1', 't2', 't3'],
        data: { kind: 'friend_request', userId: 'x' },
        android: { priority: 'high' },
      });
      expect(prisma.deviceToken.deleteMany).toHaveBeenCalledWith({
        where: { token: { in: ['t2'] } },
      });
    });

    it('keeps tokens when every send succeeds', async () => {
      prisma.deviceToken.findMany.mockResolvedValue([{ token: 't1' }]);
      mockSend.mockResolvedValue({ responses: [{ success: true }] });
      await make({ FIREBASE_SERVICE_ACCOUNT_B64: FIREBASE }).send('u1', msg);
      expect(prisma.deviceToken.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('notifyMatchStarting', () => {
    it('reaches members who are not connected, never the host, once per match', async () => {
      prisma.room.findUnique.mockResolvedValue({
        code: 'ABC234',
        hostUserId: 'host',
      });
      prisma.roomMember.findMany.mockResolvedValue([
        { userId: 'host' },
        { userId: 'p1' },
        { userId: 'p2' },
      ]);
      await redis.client.sadd('room:r1:connected', 'p1');
      realtime.isOnline.mockResolvedValue(true);
      const svc = make();
      await svc.notifyMatchStarting('r1', 'm1');
      await svc.notifyMatchStarting('r1', 'm1');
      const sent = realtime.events('notify');
      expect(sent.map((e) => e.to)).toEqual(['user:p2']);
      expect(sent[0].payload).toMatchObject({
        kind: 'match_starting',
        data: { roomId: 'r1', roomCode: 'ABC234', matchId: 'm1' },
      });
      expect(redis.client.set).toHaveBeenCalledWith(
        'push:match-start:m1:p2',
        '1',
        'EX',
        3600,
        'NX',
      );
      prisma.room.findUnique.mockResolvedValue(null);
      await svc.notifyMatchStarting('gone', 'm2');
      expect(realtime.events('notify')).toHaveLength(1);
    });
  });

  describe('notifyFriendsRoomOpened', () => {
    it('notifies each friend once per room', async () => {
      prisma.user.findUnique.mockImplementation(({ select }: any) =>
        Promise.resolve(
          select.name ? { name: 'Host' } : { pushEnabled: true, locale: 'en' },
        ),
      );
      prisma.friendship.findMany.mockResolvedValue([
        { requesterId: 'host', addresseeId: 'f1' },
        { requesterId: 'f2', addresseeId: 'host' },
      ]);
      realtime.isOnline.mockResolvedValue(true);
      const svc = make();
      await svc.notifyFriendsRoomOpened('host', 'r1', 'ABC234', 'Night');
      await svc.notifyFriendsRoomOpened('host', 'r1', 'ABC234', 'Night');
      const sent = realtime.events('notify');
      expect(sent.map((e) => e.to)).toEqual(['user:f1', 'user:f2']);
      expect(sent[0].payload).toMatchObject({
        kind: 'room_opened_by_friend',
        body: 'Night',
        data: { roomId: 'r1', roomCode: 'ABC234' },
      });
      expect(redis.client.set).toHaveBeenCalledWith(
        'push:room-open:r1:f1',
        '1',
        'EX',
        6 * 3600,
        'NX',
      );
    });
  });
});
