import { HttpException } from '@nestjs/common';
import {
  makeAudit,
  makePrisma,
  makeRedis,
  PrismaMock,
} from '../../../test/kit/mocks';
import { AdminOpsService } from './admin-ops.service';

const day = (offset: number) =>
  new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);

const status = async (p: Promise<unknown>) =>
  ((await p.catch((e: unknown) => e)) as HttpException).getStatus();

describe('AdminOpsService', () => {
  let prisma: PrismaMock;
  let redis: ReturnType<typeof makeRedis>;
  let audit: ReturnType<typeof makeAudit>;
  let auth: { deleteAccount: jest.Mock };
  let community: { deleteComment: jest.Mock };
  let rooms: { close: jest.Mock; connectedCounts: jest.Mock };
  let svc: AdminOpsService;

  beforeEach(() => {
    prisma = makePrisma();
    redis = makeRedis();
    audit = makeAudit();
    auth = { deleteAccount: jest.fn().mockResolvedValue({ deleted: true }) };
    community = {
      deleteComment: jest.fn().mockResolvedValue({ deleted: true }),
    };
    rooms = {
      close: jest.fn().mockResolvedValue({ closed: true }),
      connectedCounts: jest.fn().mockResolvedValue(new Map()),
    };
    svc = new AdminOpsService(
      prisma as never,
      redis as never,
      audit as never,
      auth as never,
      community as never,
      rooms as never,
    );
  });

  describe('accounts', () => {
    const player = {
      id: 'u1',
      email: 'p@x.com',
      isAdmin: false,
      isGuest: false,
      username: 'p1',
      signupSource: 'email',
    };

    it('signs a player out everywhere for as long as a refresh token lives', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'u1' });
      await svc.revokeSessions('admin', 'u1');
      expect(redis.client.set).toHaveBeenCalledWith(
        'auth:revoked:u1',
        expect.any(String),
        'EX',
        45 * 24 * 3600,
      );
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'admin.revoke_sessions' }),
      );
    });

    it('deletes a player through the app’s own deletion, after auditing it', async () => {
      prisma.user.findUnique.mockResolvedValue(player);
      await svc.deleteUser('admin', 'u1', 'store request');
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin.delete_user',
          metadata: { reason: 'store request', guest: false },
        }),
      );
      expect(auth.deleteAccount).toHaveBeenCalledWith('u1');
    });

    it.each([
      ['an admin', { isAdmin: true }],
      ['an Architecto staff user', { signupSource: 'architecto_staff' }],
      ['Lamma’s own account', { username: 'lamma' }],
      ['a system account', { email: 'bot@system.invalid' }],
    ])('never deletes %s', async (_label, over) => {
      prisma.user.findUnique.mockResolvedValue({ ...player, ...over });
      expect(await status(svc.deleteUser('admin', 'u1', 'x'))).toBe(403);
      expect(auth.deleteAccount).not.toHaveBeenCalled();
    });

    it('answers 404 for an unknown player', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      expect(await status(svc.revokeSessions('admin', 'nope'))).toBe(404);
      expect(await status(svc.deleteUser('admin', 'nope', 'x'))).toBe(404);
    });
  });

  it('deletes a comment as an admin and audits it', async () => {
    await svc.deleteComment('admin', 'c1');
    expect(community.deleteComment).toHaveBeenCalledWith('admin', true, 'c1');
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'admin.delete_comment' }),
    );
  });

  it('lists live comments unless deleted ones are asked for', async () => {
    prisma.comment.findMany.mockResolvedValue([]);
    prisma.comment.count.mockResolvedValue(0);
    await expect(svc.comments({ q: ' rude ', page: 1 })).resolves.toEqual({
      items: [],
      total: 0,
      page: 1,
      pageSize: 30,
    });
    const where = {
      body: { contains: 'rude', mode: 'insensitive' },
      deletedAt: null,
    };
    expect(prisma.comment.findMany.mock.calls[0][0]).toMatchObject({
      where,
      skip: 30,
      take: 30,
    });
    expect(prisma.comment.count).toHaveBeenCalledWith({ where });
    await svc.comments({ deleted: 'true' });
    expect(prisma.comment.findMany.mock.calls[1][0].where).toEqual({});
  });

  describe('the daily quiz', () => {
    it('refuses a day that has started', async () => {
      expect(await status(svc.setDaily('a', day(0), 'ar-EG', 'q1'))).toBe(400);
      expect(await status(svc.clearDaily('a', day(-1), 'ar-EG'))).toBe(400);
    });

    it('takes only a quiz listed for everyone', async () => {
      prisma.quiz.findUnique.mockResolvedValue({
        id: 'q1',
        status: 'PRIVATE',
        publishedVersion: 1,
      });
      expect(await status(svc.setDaily('a', day(2), 'ar-EG', 'q1'))).toBe(400);
    });

    it('never takes a premium pack: the Daily quiz is for everyone', async () => {
      prisma.quiz.findUnique.mockResolvedValue({
        id: 'q1',
        status: 'FEATURED',
        publishedVersion: 3,
        isPremium: true,
      });
      await expect(
        svc.setDaily('a', day(2), 'ar-EG', 'q1'),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'DAILY_NOT_PREMIUM' },
      });
      expect(prisma.dailyDose.upsert).not.toHaveBeenCalled();
    });

    it('sets an upcoming day with the classic mode', async () => {
      prisma.quiz.findUnique.mockResolvedValue({
        id: 'q1',
        status: 'FEATURED',
        publishedVersion: 3,
      });
      prisma.mode.findUnique.mockResolvedValue({ id: 'classic-1' });
      prisma.dailyDose.upsert.mockResolvedValue({ id: 'd1' });
      const out = await svc.setDaily('a', day(2), 'ar-EG', 'q1');
      expect(prisma.mode.findUnique).toHaveBeenCalledWith({
        where: { slug: 'classic' },
        select: { id: true },
      });
      expect(prisma.dailyDose.upsert.mock.calls[0][0].create).toMatchObject({
        lang: 'ar-EG',
        quizId: 'q1',
        modeId: 'classic-1',
      });
      expect(out.date).toBe(day(2));
    });

    it('clears an upcoming day and audits only a real change', async () => {
      prisma.dailyDose.deleteMany.mockResolvedValue({ count: 0 });
      await expect(svc.clearDaily('a', day(3), 'en')).resolves.toEqual({
        cleared: false,
      });
      expect(audit.log).not.toHaveBeenCalled();
    });

    it('shows two weeks from today by default', async () => {
      prisma.dailyDose.findMany.mockResolvedValue([
        { id: 'd', date: new Date(`${day(1)}T00:00:00Z`), lang: 'en' },
      ]);
      const out = await svc.daily({});
      expect(out.from).toBe(day(0));
      expect(out.to).toBe(day(13));
      expect(out.items[0].date).toBe(day(1));
    });
  });

  it('counts who earned each badge', async () => {
    prisma.badgeDefinition.findMany.mockResolvedValue([
      { id: 'b1', slug: 'first' },
      { id: 'b2', slug: 'second' },
    ]);
    prisma.badgeProgress.groupBy.mockResolvedValue([
      { badgeId: 'b1', _count: { _all: 7 } },
    ]);
    const out = await svc.badges();
    expect(out.map((b) => b.earnedBy)).toEqual([7, 0]);
  });

  it('turns a badge off and refuses an unknown one', async () => {
    prisma.badgeDefinition.findUnique.mockResolvedValueOnce(null);
    expect(await status(svc.setBadge('a', 'nope', false))).toBe(404);
    prisma.badgeDefinition.findUnique.mockResolvedValue({ id: 'b1' });
    prisma.badgeDefinition.update.mockResolvedValue({
      slug: 'first',
      isActive: false,
    });
    await expect(svc.setBadge('a', 'first', false)).resolves.toEqual({
      slug: 'first',
      isActive: false,
    });
  });

  it('reports how many players started and finished each mission', async () => {
    prisma.mission.findMany.mockResolvedValue([
      { id: 'm1', slug: 'play3', _count: { progress: 10 } },
    ]);
    prisma.missionProgress.groupBy.mockResolvedValue([
      { missionId: 'm1', _count: { _all: 4 } },
    ]);
    const out = await svc.missions({ date: day(0) });
    expect(out.items[0]).toMatchObject({ started: 10, completed: 4 });
  });

  it('pages subscriptions by their filters, the latest change first', async () => {
    prisma.subscription.findMany.mockResolvedValue([{ id: 's1' }]);
    prisma.subscription.count.mockResolvedValue(41);
    const out = await svc.subscriptions({
      status: 'ACTIVE',
      provider: 'PAYMOB',
      page: 1,
      pageSize: 40,
    });
    const where = { status: 'ACTIVE', provider: 'PAYMOB' };
    expect(prisma.subscription.findMany.mock.calls[0][0]).toMatchObject({
      where,
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      skip: 40,
      take: 40,
    });
    expect(prisma.subscription.count).toHaveBeenCalledWith({ where });
    expect(out).toEqual({
      items: [{ id: 's1' }],
      total: 41,
      page: 1,
      pageSize: 40,
    });
  });

  it('shows rooms with their members, who is connected and the running match', async () => {
    prisma.room.findMany.mockResolvedValue([
      { id: 'r1', _count: { members: 3 }, matches: [{ id: 'm1' }] },
      { id: 'r2', _count: { members: 2 }, matches: [] },
    ]);
    prisma.room.count.mockResolvedValue(1);
    rooms.connectedCounts.mockResolvedValue(new Map([['r1', 1]]));
    const out = await svc.liveRooms({});
    expect(rooms.connectedCounts).toHaveBeenCalledWith(['r1', 'r2']);
    expect(out.items.map((r: any) => [r.members, r.connected])).toEqual([
      [3, 1],
      [2, 0],
    ]);
    const where = { status: { in: ['OPEN', 'IN_MATCH'] } };
    expect(prisma.room.findMany.mock.calls[0][0].where).toEqual(where);
    expect(prisma.room.count).toHaveBeenCalledWith({ where });
    expect(out.items[0]).toMatchObject({ members: 3, match: { id: 'm1' } });
    expect(out).toMatchObject({ total: 1, page: 0, pageSize: 30 });
  });

  it('closes a room once and records why', async () => {
    prisma.room.findUnique.mockResolvedValueOnce({ id: 'r1', status: 'OPEN' });
    await svc.closeRoom('a', 'r1', 'abuse in chat');
    expect(rooms.close).toHaveBeenCalledWith('r1');
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { reason: 'abuse in chat' } }),
    );
    prisma.room.findUnique.mockResolvedValueOnce({
      id: 'r1',
      status: 'CLOSED',
    });
    await svc.closeRoom('a', 'r1', 'again');
    expect(rooms.close).toHaveBeenCalledTimes(1);
    prisma.room.findUnique.mockResolvedValueOnce(null);
    expect(await status(svc.closeRoom('a', 'x', 'y'))).toBe(404);
  });

  it('lists the audit actions once each', async () => {
    prisma.auditLog.groupBy.mockResolvedValue([
      { action: 'admin.set_flag' },
      { action: 'curation.moderate' },
    ]);
    await expect(svc.auditActions()).resolves.toEqual([
      'admin.set_flag',
      'curation.moderate',
    ]);
  });
});
