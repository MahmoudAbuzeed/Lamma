import { ForbiddenException } from '@nestjs/common';
import {
  makeAudit,
  makePrisma,
  makeRealtime,
  makeRedis,
} from '../../test/kit/mocks';
import { emailHash, phoneHash, subjectHash } from '../common/utils/hash';
import { ModerationService } from './moderation.service';

type Row = Record<string, any>;

const PLAYER: Row = {
  id: 'u9',
  email: 'bad@example.com',
  phone: '+201001234567',
  googleId: 'gid-9',
  appleId: null,
  username: 'bad',
  isAdmin: false,
  isSuperAdmin: false,
  isBanned: false,
  signupSource: null,
};

const UNTIL = new Date('2026-12-22T20:30:00Z');

function setup(target: Row | null = PLAYER) {
  const prisma = makePrisma();
  prisma.user.findUnique.mockImplementation(({ where, select }: Row) => {
    if (where.id !== target?.id) return Promise.resolve(null);
    // card() asks for warnings; the guards ask for the target's fields.
    if (select?.warnings)
      return Promise.resolve({
        ...target,
        banReason: target.banReason ?? null,
        bannedAt: null,
        bannedById: target.bannedById ?? null,
        warnings: target.warnings ?? [],
      });
    return Promise.resolve(target);
  });
  prisma.user.findMany.mockResolvedValue([]);
  prisma.userWarning.create.mockImplementation(({ data }: Row) =>
    Promise.resolve({
      id: 'w1',
      reason: data.reason,
      roomId: data.roomId,
      createdAt: new Date('2026-12-17T10:00:00Z'),
    }),
  );
  prisma.userWarning.count.mockResolvedValue(2);
  prisma.roomMember.findMany.mockResolvedValue([]);
  const redis = makeRedis();
  const audit = makeAudit();
  const realtime = makeRealtime();
  const disconnectSockets = jest.fn();
  const io = { in: jest.fn(() => ({ disconnectSockets })) };
  Object.assign(realtime, { io });
  const push = { send: jest.fn().mockResolvedValue('push') };
  const rooms = {
    currentMatchId: jest.fn().mockResolvedValue(null),
    connectedCounts: jest.fn().mockResolvedValue(new Map()),
    leave: jest.fn().mockResolvedValue({ left: true }),
    cancelJoinRequestsOf: jest.fn().mockResolvedValue(undefined),
    state: jest.fn((roomId: string) =>
      Promise.resolve({
        room: { id: roomId, code: '123456', currentMatchId: null },
        players: [],
        spectators: [],
      }),
    ),
  };
  const engine = {
    onDisconnect: jest.fn().mockResolvedValue(undefined),
    setHost: jest.fn().mockResolvedValue(undefined),
    snapshot: jest.fn().mockResolvedValue({ matchId: 'm1' }),
  };
  const livekit = {
    watchToken: jest
      .fn()
      .mockResolvedValue({ token: 't', identity: 'watch-mod-1' }),
  };
  const showdown = { cancel: jest.fn().mockResolvedValue({}) };
  const watches = {
    accessOf: jest.fn().mockResolvedValue(new Map()),
    assertReported: jest.fn().mockResolvedValue({ reports: 1, until: null }),
    open: jest.fn().mockResolvedValue(UNTIL),
    rememberSeat: jest.fn().mockResolvedValue(undefined),
  };
  const service = new ModerationService(
    prisma as any,
    redis as any,
    audit as any,
    realtime as any,
    push as any,
    rooms as any,
    engine as any,
    livekit as any,
    showdown as any,
    watches as any,
  );
  return {
    service,
    prisma,
    redis,
    audit,
    realtime,
    io,
    disconnectSockets,
    push,
    rooms,
    engine,
    livekit,
    showdown,
    watches,
  };
}

async function failure(p: Promise<unknown>): Promise<Row> {
  try {
    await p;
  } catch (e: any) {
    return { status: e.getStatus(), ...e.getResponse() };
  }
  throw new Error('expected a rejection');
}

describe('ModerationService', () => {
  describe('protected accounts', () => {
    it.each([
      ['themselves', { id: 'mod' }],
      ['an admin', { isAdmin: true }],
      ['a super admin', { isSuperAdmin: true }],
      ['an Architecto admin', { signupSource: 'architecto_staff' }],
      ['a system account', { email: 'bot@system.invalid' }],
      ["Lamma's own account", { username: 'lamma_ai' }],
    ])('never warns or bans %s', async (_who, over) => {
      const target = { ...PLAYER, ...over };
      const k = setup(target);
      for (const p of [
        k.service.warn('mod', target.id, { reason: 'stop that' }),
        k.service.ban('mod', target.id, { reason: 'stop that' }),
      ])
        expect(await failure(p)).toMatchObject({
          status: 403,
          code: 'MODERATION_PROTECTED',
        });
      expect(k.prisma.user.update).not.toHaveBeenCalled();
      expect(k.prisma.userWarning.create).not.toHaveBeenCalled();
    });

    it.each([
      ['an admin', { isAdmin: true }],
      ['a super admin', { isSuperAdmin: true }],
      ['an Architecto admin', { signupSource: 'architecto_staff' }],
    ])('lets the admin pages ban %s', async (_who, over) => {
      const target = { ...PLAYER, ...over };
      const k = setup(target);
      await k.service.ban(
        'mod',
        target.id,
        { reason: 'left the team' },
        'admin',
      );
      expect(k.prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: target.id },
          data: expect.objectContaining({ isBanned: true }),
        }),
      );
    });

    it.each([
      ['themselves', { id: 'mod' }],
      ['a system account', { email: 'bot@system.invalid' }],
      ["Lamma's own account", { username: 'lamma' }],
    ])('never lets the admin pages ban %s', async (_who, over) => {
      const target = { ...PLAYER, ...over };
      const k = setup(target);
      expect(
        await failure(
          k.service.ban('mod', target.id, { reason: 'stop that' }, 'admin'),
        ),
      ).toMatchObject({ status: 403, code: 'MODERATION_PROTECTED' });
    });

    it('404s for an unknown player', async () => {
      const k = setup(null);
      expect(
        await failure(k.service.warn('mod', 'ghost', { reason: 'hi there' })),
      ).toMatchObject({ status: 404, code: 'USER_NOT_FOUND' });
      expect(await failure(k.service.unban('mod', 'ghost'))).toMatchObject({
        status: 404,
        code: 'USER_NOT_FOUND',
      });
    });
  });

  describe('warn', () => {
    it('tells an online player at once, with the reason, and audits', async () => {
      const k = setup();
      k.realtime.isOnline.mockResolvedValue(true);
      const res = await k.service.warn('mod', 'u9', {
        reason: '  Mind your language  ',
        roomId: 'r1',
      });
      expect(res).toMatchObject({
        warning: { id: 'w1', reason: 'Mind your language', roomId: 'r1' },
        warningCount: 2,
      });
      expect(k.prisma.userWarning.create.mock.calls[0][0].data).toEqual({
        userId: 'u9',
        issuedById: 'mod',
        reason: 'Mind your language',
        roomId: 'r1',
      });
      expect(k.realtime.events('moderation:warning')).toEqual([
        {
          to: 'user:u9',
          event: 'moderation:warning',
          payload: {
            warning: {
              id: 'w1',
              reason: 'Mind your language',
              createdAt: expect.any(Date),
            },
            warningCount: 2,
            serverNow: expect.any(Number),
          },
        },
      ]);
      expect(k.push.send).not.toHaveBeenCalled();
      expect(k.audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'mod',
          action: 'moderation.warn',
          resourceId: 'u9',
        }),
      );
    });

    it('pushes an offline player without the reason on the lock screen', async () => {
      const k = setup();
      await k.service.warn('mod', 'u9', { reason: 'Mind your language' });
      expect(k.push.send).toHaveBeenCalledWith('u9', {
        kind: 'moderation_warning',
        data: { warningId: 'w1' },
      });
      expect(JSON.stringify(k.push.send.mock.calls[0])).not.toContain(
        'language',
      );
      expect(k.realtime.events('moderation:warning')).toHaveLength(0);
    });

    it('a failed push does not fail the warning', async () => {
      const k = setup();
      k.push.send.mockRejectedValue(new Error('fcm down'));
      await expect(
        k.service.warn('mod', 'u9', { reason: 'Mind your language' }),
      ).resolves.toMatchObject({ warningCount: 2 });
    });

    it('holds its own text to the content rules', async () => {
      const k = setup();
      const err = await failure(
        k.service.warn('mod', 'u9', { reason: 'Israel' }),
      );
      expect(err).toMatchObject({ status: 400, code: 'CONTENT_POLICY' });
      expect(k.prisma.userWarning.create).not.toHaveBeenCalled();
    });
  });

  describe('ban', () => {
    it('bans the account and the identities it signs in with', async () => {
      const k = setup();
      await k.service.ban('mod', 'u9', { reason: 'Abuse in a room' });
      expect(k.prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(k.prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u9' },
        data: {
          isBanned: true,
          banReason: 'Abuse in a room',
          bannedAt: expect.any(Date),
          bannedById: 'mod',
        },
      });
      expect(k.prisma.bannedIdentity.createMany).toHaveBeenCalledWith({
        data: [
          { kind: 'EMAIL', hash: emailHash('bad@example.com'), userId: 'u9' },
          { kind: 'PHONE', hash: phoneHash('+201001234567'), userId: 'u9' },
          {
            kind: 'GOOGLE',
            hash: subjectHash('google', 'gid-9'),
            userId: 'u9',
          },
        ],
        skipDuplicates: true,
      });
    });

    it('keeps no hash of a placeholder address', async () => {
      const k = setup({
        ...PLAYER,
        email: 'x@phone.invalid',
        googleId: null,
      });
      await k.service.ban('mod', 'u9', { reason: 'Abuse in a room' });
      expect(
        k.prisma.bannedIdentity.createMany.mock.calls[0][0].data.map(
          (r: Row) => r.kind,
        ),
      ).toEqual(['PHONE']);
    });

    it('signs the player out everywhere and closes every socket', async () => {
      const k = setup();
      const before = Date.now();
      await k.service.ban('mod', 'u9', { reason: 'Abuse in a room' });
      const [key, value, ex, ttl] = k.redis.client.set.mock.calls.find(
        (c: unknown[]) => c[0] === 'auth:revoked:u9',
      );
      expect(key).toBe('auth:revoked:u9');
      expect(Number(value)).toBeGreaterThanOrEqual(before);
      expect([ex, ttl]).toEqual(['EX', 45 * 24 * 3600]);
      expect(k.realtime.events('account:suspended')).toEqual([
        {
          to: 'user:u9',
          event: 'account:suspended',
          payload: { reason: 'Abuse in a room', serverNow: expect.any(Number) },
        },
      ]);
      expect(k.io.in).toHaveBeenCalledWith('user:u9');
      expect(k.disconnectSockets).toHaveBeenCalledWith(true);
    });

    it('takes the player out of every room, match, queue and request', async () => {
      const k = setup();
      k.prisma.roomMember.findMany.mockResolvedValue([
        { roomId: 'r1' },
        { roomId: 'r2' },
      ]);
      k.rooms.currentMatchId.mockImplementation((id: string) =>
        Promise.resolve(id === 'r1' ? 'm1' : null),
      );
      k.rooms.leave.mockImplementation((_u: string, id: string) =>
        Promise.resolve(
          id === 'r1'
            ? { left: true, newHostUserId: 'u2' }
            : { left: true, newHostUserId: 'u3' },
        ),
      );
      await k.service.ban('mod', 'u9', { reason: 'Abuse', roomId: 'r1' });
      expect(k.engine.onDisconnect).toHaveBeenCalledWith('m1', 'u9');
      expect(k.engine.onDisconnect).toHaveBeenCalledTimes(1);
      expect(k.rooms.leave.mock.calls).toEqual([
        ['u9', 'r1'],
        ['u9', 'r2'],
      ]);
      expect(k.engine.setHost).toHaveBeenCalledWith('m1', 'u2');
      expect(k.engine.setHost).toHaveBeenCalledTimes(1);
      expect(
        k.realtime.events('room:player_left').map((e) => [e.to, e.payload]),
      ).toEqual([
        [
          'room:r1',
          { userId: 'u9', kicked: true, serverNow: expect.any(Number) },
        ],
        [
          'room:r2',
          { userId: 'u9', kicked: true, serverNow: expect.any(Number) },
        ],
      ]);
      expect(k.showdown.cancel).toHaveBeenCalledWith('u9');
      expect(k.rooms.cancelJoinRequestsOf).toHaveBeenCalledWith('u9');
      expect(k.audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'moderation.ban',
          metadata: {
            reason: 'Abuse',
            roomId: 'r1',
            leftRooms: ['r1', 'r2'],
            identities: ['EMAIL', 'PHONE', 'GOOGLE'],
          },
        }),
      );
    });

    it('one room that fails to let go does not stop the rest', async () => {
      const k = setup();
      k.prisma.roomMember.findMany.mockResolvedValue([
        { roomId: 'r1' },
        { roomId: 'r2' },
      ]);
      k.rooms.leave.mockRejectedValueOnce(new Error('gone'));
      await k.service.ban('mod', 'u9', { reason: 'Abuse' });
      expect(k.rooms.leave).toHaveBeenCalledTimes(2);
      expect(k.disconnectSockets).toHaveBeenCalled();
    });

    it('returns the moderation card', async () => {
      const k = setup({ ...PLAYER, banReason: 'Abuse', bannedById: 'mod' });
      k.prisma.user.findMany.mockResolvedValue([{ id: 'mod', name: 'Mod' }]);
      const card = await k.service.ban('mod', 'u9', { reason: 'Abuse' });
      expect(card).toMatchObject({
        id: 'u9',
        email: 'bad@example.com',
        bannedBy: { id: 'mod', name: 'Mod' },
        warningCount: 0,
        warnings: [],
      });
      expect(card).not.toHaveProperty('bannedById');
    });
  });

  describe('unban', () => {
    it('clears the ban and its identities, and keeps old tokens dead', async () => {
      const k = setup({ ...PLAYER, isBanned: true });
      await k.service.unban('mod', 'u9');
      expect(k.prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u9' },
        data: {
          isBanned: false,
          banReason: null,
          bannedAt: null,
          bannedById: null,
        },
      });
      expect(k.prisma.bannedIdentity.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'u9' },
      });
      expect(k.redis.client.del).not.toHaveBeenCalled();
      expect(k.audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'moderation.unban',
          metadata: { wasBanned: true },
        }),
      );
    });
  });

  describe('lists', () => {
    it('banned: pages by number and names who banned', async () => {
      const k = setup();
      const row = (id: string) => ({
        id,
        name: id,
        email: `${id}@phone.invalid`,
        bannedById: 'mod',
        _count: { warnings: 1 },
      });
      k.prisma.user.findMany
        .mockResolvedValueOnce(
          Array.from({ length: 31 }, (_, i) => row(`u${i}`)),
        )
        .mockResolvedValueOnce([{ id: 'mod', name: 'Mod' }]);
      k.prisma.user.count.mockResolvedValue(91);
      const page = await k.service.banned({ search: ' bad ', page: 2 });
      expect(page.items).toHaveLength(30);
      expect(page.items[0]).toEqual({
        id: 'u0',
        name: 'u0',
        email: null,
        bannedBy: { id: 'mod', name: 'Mod' },
        warningCount: 1,
      });
      expect(page).toMatchObject({
        total: 91,
        page: 2,
        pageSize: 30,
        nextCursor: 'u29',
      });
      const args = k.prisma.user.findMany.mock.calls[0][0];
      expect(args).toMatchObject({ skip: 60, take: 31 });
      expect(args.where.isBanned).toBe(true);
      expect(args.where.OR[0]).toEqual({
        name: { contains: 'bad', mode: 'insensitive' },
      });
      expect(k.prisma.user.count).toHaveBeenCalledWith({ where: args.where });
    });

    it('banned: the app still pages by cursor', async () => {
      const k = setup();
      k.prisma.user.findMany.mockResolvedValueOnce([]);
      k.prisma.user.count.mockResolvedValue(30);
      const page = await k.service.banned({ cursor: 'u29' });
      expect(k.prisma.user.findMany.mock.calls[0][0]).toMatchObject({
        cursor: { id: 'u29' },
        skip: 1,
        take: 31,
      });
      expect(page).toMatchObject({ items: [], nextCursor: null });
    });

    it('warned: counts per player, newest first, by page', async () => {
      const k = setup();
      k.prisma.userWarning.groupBy.mockResolvedValue([
        {
          userId: 'u1',
          _count: { _all: 3 },
          _max: { createdAt: new Date('2026-12-17') },
        },
        {
          userId: 'gone',
          _count: { _all: 1 },
          _max: { createdAt: new Date('2026-12-16') },
        },
      ]);
      k.prisma.user.findMany.mockResolvedValue([
        { id: 'u1', name: 'U', email: 'u@example.com', isBanned: false },
      ]);
      k.prisma.user.count.mockResolvedValue(32);
      const page = await k.service.warned({ page: 1 });
      expect(page).toEqual({
        items: [
          {
            id: 'u1',
            name: 'U',
            email: 'u@example.com',
            isBanned: false,
            warningCount: 3,
            lastWarnedAt: new Date('2026-12-17'),
          },
        ],
        total: 32,
        page: 1,
        pageSize: 30,
        nextCursor: null,
      });
      expect(k.prisma.userWarning.groupBy.mock.calls[0][0]).toMatchObject({
        where: {},
        skip: 30,
        take: 31,
      });
      expect(k.prisma.user.count).toHaveBeenCalledWith({
        where: { warnings: { some: {} } },
      });
    });

    it('warned: the app still pages by an offset cursor', async () => {
      const k = setup();
      k.prisma.userWarning.groupBy.mockResolvedValue(
        Array.from({ length: 3 }, (_, i) => ({
          userId: `u${i}`,
          _count: { _all: 1 },
          _max: { createdAt: new Date('2026-12-17') },
        })),
      );
      k.prisma.user.findMany.mockResolvedValue([]);
      k.prisma.user.count.mockResolvedValue(9);
      const page = await k.service.warned({ cursor: '4', pageSize: 2 });
      expect(k.prisma.userWarning.groupBy.mock.calls[0][0]).toMatchObject({
        skip: 4,
        take: 3,
      });
      expect(k.prisma.user.findMany.mock.calls[0][0].where).toEqual({
        id: { in: ['u0', 'u1'] },
      });
      expect(page.nextCursor).toBe('6');
    });
  });

  describe("the player's side", () => {
    it('lists unread warnings oldest first, with the total', async () => {
      const k = setup();
      k.prisma.userWarning.findMany.mockResolvedValue([{ id: 'w1' }]);
      await expect(k.service.myWarnings('u9')).resolves.toEqual({
        items: [{ id: 'w1' }],
        warningCount: 2,
      });
      expect(k.prisma.userWarning.findMany.mock.calls[0][0]).toMatchObject({
        where: { userId: 'u9', acknowledgedAt: null },
        orderBy: { createdAt: 'asc' },
      });
    });

    it('acknowledges once, only the player own warning', async () => {
      const k = setup();
      k.prisma.userWarning.findFirst.mockResolvedValueOnce(null);
      expect(await failure(k.service.acknowledge('u9', 'w2'))).toMatchObject({
        status: 404,
        code: 'WARNING_NOT_FOUND',
      });
      expect(k.prisma.userWarning.findFirst.mock.calls[0][0].where).toEqual({
        id: 'w2',
        userId: 'u9',
      });

      k.prisma.userWarning.findFirst.mockResolvedValueOnce({
        id: 'w1',
        acknowledgedAt: null,
      });
      const first = await k.service.acknowledge('u9', 'w1');
      expect(first.acknowledgedAt).toBeInstanceOf(Date);
      expect(k.prisma.userWarning.update).toHaveBeenCalledTimes(1);

      const at = new Date('2026-12-01');
      k.prisma.userWarning.findFirst.mockResolvedValueOnce({
        id: 'w1',
        acknowledgedAt: at,
      });
      await expect(k.service.acknowledge('u9', 'w1')).resolves.toEqual({
        id: 'w1',
        acknowledgedAt: at,
      });
      expect(k.prisma.userWarning.update).toHaveBeenCalledTimes(1);
    });
  });

  describe('rooms', () => {
    it('lists every open room, private and unlisted ones too', async () => {
      const k = setup();
      k.prisma.room.findMany.mockResolvedValue([
        {
          id: 'r1',
          listed: false,
          visibility: 'PRIVATE',
          code: '123456',
          livekitRoom: 'room-r1',
          _count: { members: 3 },
          matches: [],
        },
      ]);
      k.prisma.room.count.mockResolvedValue(1);
      k.watches.accessOf.mockResolvedValue(
        new Map([['r1', { reports: 1, until: null }]]),
      );
      k.rooms.connectedCounts.mockResolvedValue(new Map([['r1', 1]]));
      const page = await k.service.liveRooms({ search: 'quiz' });
      expect(k.rooms.connectedCounts).toHaveBeenCalledWith(['r1']);
      expect(page).toMatchObject({ total: 1, page: 0, pageSize: 30 });
      expect(page.items).toEqual([
        {
          id: 'r1',
          listed: false,
          visibility: 'PRIVATE',
          code: null,
          watch: { reports: 1, until: null },
          members: 3,
          connected: 1,
          callActive: true,
          match: null,
        },
      ]);
      const where = k.prisma.room.findMany.mock.calls[0][0].where;
      expect(where.status).toEqual({ in: ['OPEN', 'IN_MATCH'] });
      expect(where.visibility).toBeUndefined();
      expect(where.listed).toBeUndefined();
    });

    const superAdmin = (k: ReturnType<typeof setup>) =>
      k.prisma.user.findUnique.mockResolvedValue({
        isSuperAdmin: true,
        isBanned: false,
      });

    it('watches a reported room as an observer without its code, and audits it', async () => {
      const k = setup();
      superAdmin(k);
      k.prisma.room.findUnique.mockResolvedValue({
        id: 'r1',
        status: 'IN_MATCH',
        visibility: 'PRIVATE',
      });
      k.rooms.state.mockResolvedValue({
        room: {
          id: 'r1',
          code: '123456',
          visibility: 'PRIVATE',
          currentMatchId: 'm1',
        },
        players: [],
        spectators: [],
      } as any);
      const view = await k.service.watch('mod', 'r1', 'app');
      expect(view).toMatchObject({
        room: { room: { id: 'r1', code: null }, me: { role: 'OBSERVER' } },
        match: { matchId: 'm1' },
        until: UNTIL,
      });
      expect(k.watches.open).toHaveBeenCalledWith('r1');
      expect(k.audit.log).toHaveBeenCalledWith({
        userId: 'mod',
        action: 'moderation.watch_room',
        resource: 'room',
        resourceId: 'r1',
        metadata: { visibility: 'PRIVATE', via: 'app' },
      });
    });

    it('nobody watches a room no player reported, nor reads its view', async () => {
      const k = setup();
      superAdmin(k);
      k.prisma.room.findUnique.mockResolvedValue({
        id: 'r1',
        status: 'OPEN',
        visibility: 'PUBLIC',
      });
      k.watches.assertReported.mockRejectedValue(
        new ForbiddenException({ code: 'ROOM_NOT_REPORTED' }),
      );
      for (const p of [
        k.service.watch('mod', 'r1', 'panel'),
        k.service.roomView('r1'),
      ])
        expect(await failure(p)).toMatchObject({
          status: 403,
          code: 'ROOM_NOT_REPORTED',
        });
      expect(k.watches.open).not.toHaveBeenCalled();
      expect(k.audit.log).not.toHaveBeenCalled();
      expect(k.rooms.state).not.toHaveBeenCalled();
    });

    it('an admin who is no super admin watches nothing, reported or not', async () => {
      const k = setup();
      k.prisma.user.findUnique.mockResolvedValue({ isSuperAdmin: false });
      expect(
        await failure(k.service.watch('mod', 'r1', 'panel')),
      ).toMatchObject({ status: 403, code: 'SUPER_ADMIN_REQUIRED' });
      expect(k.watches.open).not.toHaveBeenCalled();
    });

    it('a match that is gone reads as none', async () => {
      const k = setup();
      k.rooms.state.mockResolvedValue({
        room: { id: 'r1', currentMatchId: 'm1' },
      } as any);
      k.engine.snapshot.mockRejectedValue(new Error('MATCH_NOT_FOUND'));
      await expect(k.service.roomView('r1')).resolves.toMatchObject({
        match: null,
      });
    });

    it('will not watch a closed or unknown room', async () => {
      const k = setup();
      superAdmin(k);
      k.prisma.room.findUnique.mockResolvedValueOnce(null);
      expect(
        await failure(k.service.watch('mod', 'r1', 'panel')),
      ).toMatchObject({ status: 404, code: 'ROOM_NOT_FOUND' });
      k.prisma.room.findUnique.mockResolvedValueOnce({
        id: 'r1',
        status: 'CLOSED',
      });
      expect(
        await failure(k.service.watch('mod', 'r1', 'panel')),
      ).toMatchObject({ status: 404 });
      expect(k.audit.log).not.toHaveBeenCalled();
    });

    it('hands out the hidden call seat', async () => {
      const k = setup();
      await expect(
        k.service.watchCallToken('mod', 'r1', UNTIL),
      ).resolves.toEqual({ token: 't', identity: 'watch-mod-1' });
      expect(k.livekit.watchToken).toHaveBeenCalledWith('mod', 'r1', UNTIL);
      expect(k.watches.rememberSeat).toHaveBeenCalledWith(
        'r1',
        'watch-mod-1',
        UNTIL,
      );
    });
  });

  it('a super admin who is banned has no tools', async () => {
    const k = setup();
    k.prisma.user.findUnique.mockResolvedValueOnce({
      isSuperAdmin: true,
      isBanned: false,
    });
    await expect(k.service.isSuperAdmin('m')).resolves.toBe(true);
    k.prisma.user.findUnique.mockResolvedValueOnce({
      isSuperAdmin: true,
      isBanned: true,
    });
    await expect(k.service.isSuperAdmin('m')).resolves.toBe(false);
    k.prisma.user.findUnique.mockResolvedValueOnce(null);
    await expect(k.service.isSuperAdmin('m')).resolves.toBe(false);
  });
});
