import { AdminService, userKind } from './admin.service';
import {
  makeAudit,
  makeFlags,
  makePrisma,
  PrismaMock,
} from '../../test/kit/mocks';

describe('AdminService', () => {
  let prisma: PrismaMock;
  let flags: ReturnType<typeof makeFlags>;
  let ai: { isAvailable: jest.Mock; recentUsage: jest.Mock };
  let audit: ReturnType<typeof makeAudit>;
  let redis: { ping: jest.Mock };
  let moderation: { ban: jest.Mock; unban: jest.Mock };
  let svc: AdminService;

  beforeEach(() => {
    prisma = makePrisma();
    prisma.user.findUnique.mockImplementation(({ where }: any) =>
      Promise.resolve(where.id === 'missing' ? null : { id: where.id }),
    );
    prisma.featureFlag.findUnique.mockImplementation(({ where }: any) =>
      Promise.resolve(where.key === 'missing' ? null : { key: where.key }),
    );
    flags = makeFlags({ gifting: false });
    ai = { isAvailable: jest.fn(() => false), recentUsage: jest.fn(() => []) };
    audit = makeAudit();
    redis = { ping: jest.fn().mockResolvedValue(true) };
    moderation = {
      ban: jest.fn().mockResolvedValue({}),
      unban: jest.fn().mockResolvedValue({}),
    };
    svc = new AdminService(
      prisma as never,
      flags as never,
      ai as never,
      audit as never,
      redis as never,
      { id: jest.fn().mockResolvedValue('house-1') } as never,
      { bridgeEnabled: true } as never,
      moderation as never,
    );
  });

  it('labels staff, Lamma’s own accounts, guests and players', () => {
    const base = { isGuest: false, username: null, signupSource: null };
    expect(userKind({ ...base, signupSource: 'architecto_staff' })).toBe(
      'staff',
    );
    expect(userKind({ ...base, username: 'lamma_ai' })).toBe('house');
    expect(userKind({ ...base, isGuest: true })).toBe('guest');
    expect(userKind(base)).toBe('player');
  });

  it('me names an Architecto admin by its Architecto address', async () => {
    prisma.user.findUnique.mockResolvedValueOnce({
      id: 'staff-1',
      name: 'Mahmoud',
      email: 'architecto-abc@staff.invalid',
      username: 'staff_abc',
      staffIdentity: { provider: 'architecto', email: 'm@archeticto.com' },
    });
    await expect(svc.me('staff-1')).resolves.toEqual({
      id: 'staff-1',
      name: 'Mahmoud',
      email: 'm@archeticto.com',
      username: 'staff_abc',
      source: 'architecto',
      houseUserId: 'house-1',
      bridgeEnabled: true,
    });
  });

  it('me tells a Lamma admin account from an Architecto one', async () => {
    prisma.user.findUnique.mockResolvedValueOnce({
      id: 'a1',
      name: 'Admin',
      email: 'admin@dev.local',
      username: null,
      staffIdentity: null,
    });
    await expect(svc.me('a1')).resolves.toMatchObject({
      source: 'lamma',
      email: 'admin@dev.local',
    });
  });

  it('stats aggregates counts, status buckets, AI and Redis health', async () => {
    let n = 0;
    for (const m of ['user', 'quiz', 'quizPlay', 'room', 'match', 'report'])
      prisma[m].count.mockImplementation(() => Promise.resolve(++n));
    prisma.quiz.groupBy.mockResolvedValue([
      { status: 'PUBLISHED', _count: 40 },
      { status: 'LAB', _count: 3 },
    ]);
    ai.recentUsage.mockReturnValue([{}, {}]);
    const s = await svc.stats();
    expect(Object.keys(s)).toEqual([
      'users',
      'quizzes',
      'activity',
      'moderation',
      'ai',
      'redis',
    ]);
    expect(Object.keys(s.users)).toEqual([
      'total',
      'guests',
      'new24h',
      'active7d',
    ]);
    expect(s.quizzes.byStatus).toEqual({ PUBLISHED: 40, LAB: 3 });
    expect(s.ai).toEqual({ available: false, recentCalls: 2 });
    expect(s.redis).toBe(true);
    expect(prisma.user.count.mock.calls[0][0]).toEqual({
      where: { isGuest: false },
    });
    expect(prisma.quiz.count.mock.calls[0][0]).toEqual({
      where: { status: { not: 'REMOVED' } },
    });
    expect(prisma.report.count.mock.calls[0][0]).toEqual({
      where: { status: 'OPEN' },
    });
  });

  describe('users', () => {
    it('searches email, name and username case-insensitively and pages', async () => {
      const row = (id: string) => ({ id, _count: { warnings: 1 } });
      prisma.user.findMany.mockResolvedValue([row('a'), row('b')]);
      prisma.user.count.mockResolvedValue(7);
      const page = await svc.users({ search: 'Tester', page: 1, pageSize: 2 });
      expect(page).toEqual({
        items: [
          { id: 'a', kind: 'player', warningCount: 1 },
          { id: 'b', kind: 'player', warningCount: 1 },
        ],
        total: 7,
        page: 1,
        pageSize: 2,
      });
      const args = prisma.user.findMany.mock.calls[0][0];
      expect(args.where.OR).toEqual([
        { email: { contains: 'Tester', mode: 'insensitive' } },
        { name: { contains: 'Tester', mode: 'insensitive' } },
        { username: { contains: 'Tester', mode: 'insensitive' } },
      ]);
      expect(args).toMatchObject({ skip: 2, take: 2 });
      expect(prisma.user.count).toHaveBeenCalledWith({ where: args.where });
      expect(args.select.passwordHash).toBeUndefined();
      expect(args.select.phone).toBe(true);
    });

    it.each([
      ['010 0123 4567', '1001234567'],
      ['+20 100 123 4567', '201001234567'],
      ['player 4821', '4821'],
    ])(
      'also searches the phone by the digits of %s',
      async (search, digits) => {
        prisma.user.findMany.mockResolvedValue([]);
        await svc.users({ search });
        expect(prisma.user.findMany.mock.calls[0][0].where.OR).toContainEqual({
          phone: { contains: digits },
        });
      },
    );

    it.each(['Sara', 'top 10', '0000'])(
      'leaves the phone out of a search for %s',
      async (search) => {
        prisma.user.findMany.mockResolvedValue([]);
        await svc.users({ search });
        expect(prisma.user.findMany.mock.calls[0][0].where.OR).toHaveLength(3);
      },
    );

    it('lists everyone without a search, 30 a page from the first', async () => {
      prisma.user.findMany.mockResolvedValue([
        { id: 'z', _count: { warnings: 0 } },
      ]);
      prisma.user.count.mockResolvedValue(1);
      const page = await svc.users();
      expect(page).toMatchObject({ total: 1, page: 0, pageSize: 30 });
      expect(prisma.user.findMany.mock.calls[0][0]).toMatchObject({
        where: {},
        skip: 0,
        take: 30,
      });
    });

    it('user is 404 for an unknown id', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(svc.user('x')).rejects.toMatchObject({
        response: { code: 'USER_NOT_FOUND' },
      });
    });

    it('user never selects secrets', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'x',
        bannedById: null,
        _count: { warnings: 3 },
      });
      prisma.quiz.groupBy.mockResolvedValue([{ status: 'LAB', _count: 2 }]);
      const user = await svc.user('x');
      expect(user.quizzesByStatus).toEqual({ LAB: 2 });
      expect(user).toMatchObject({ warningCount: 3, bannedBy: null });
      expect(user).not.toHaveProperty('bannedById');
      const select = prisma.user.findUnique.mock.calls[0][0].select;
      expect(select.passwordHash).toBeUndefined();
      expect(select.phone).toBe(true);
      expect(select._count.select).toMatchObject({
        quizzes: true,
        plays: true,
      });
    });
  });

  describe('updateUser', () => {
    it('404s for an unknown user without writing', async () => {
      await expect(
        svc.updateUser({ id: 'admin' }, 'missing', { trustLevel: 1 }),
      ).rejects.toMatchObject({ status: 404 });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('bans through moderation with a default reason and audits the change', async () => {
      await svc.updateUser({ id: 'admin' }, 'u', { isBanned: true });
      expect(moderation.ban).toHaveBeenCalledWith(
        'admin',
        'u',
        { reason: 'Banned by admin' },
        'admin',
      );
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(audit.log).toHaveBeenCalledWith({
        userId: 'admin',
        action: 'admin.update_user',
        resource: 'user',
        resourceId: 'u',
        metadata: { isBanned: true },
      });
    });

    it('a banned user only gets a new reason, not a second ban', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'u', isBanned: true });
      await svc.updateUser({ id: 'admin' }, 'u', {
        isBanned: true,
        banReason: 'spam again',
      });
      expect(moderation.ban).not.toHaveBeenCalled();
      expect(prisma.user.update.mock.calls[0][0].data).toEqual({
        banReason: 'spam again',
      });
    });

    it('unbans through moderation; other fields pass through', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'u', isBanned: true });
      await svc.updateUser({ id: 'admin' }, 'u', {
        isBanned: false,
        banReason: 'ignored',
        trustLevel: 2,
        isAdmin: false,
      });
      expect(moderation.unban).toHaveBeenCalledWith('admin', 'u');
      expect(prisma.user.update.mock.calls[0][0].data).toEqual({
        isAdmin: false,
        trustLevel: 2,
      });
    });

    it('only touches the given fields', async () => {
      await svc.updateUser({ id: 'admin' }, 'u', { trustLevel: 1 });
      expect(prisma.user.update.mock.calls[0][0].data).toEqual({
        trustLevel: 1,
      });
      expect(moderation.ban).not.toHaveBeenCalled();
      expect(moderation.unban).not.toHaveBeenCalled();
    });

    it('makes a super admin only for an Architecto admin', async () => {
      await expect(
        svc.updateUser({ id: 'admin' }, 'u', { isSuperAdmin: true }),
      ).rejects.toMatchObject({
        status: 403,
        response: { code: 'STAFF_TOKEN_REQUIRED' },
      });
      expect(prisma.user.update).not.toHaveBeenCalled();

      await svc.updateUser({ id: 'staff', isStaff: true }, 'u', {
        isSuperAdmin: true,
      });
      expect(prisma.user.update.mock.calls[0][0].data).toEqual({
        isSuperAdmin: true,
      });
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin.set_super_admin',
          metadata: { isSuperAdmin: true },
        }),
      );
    });
  });

  describe('flags', () => {
    it('setFlag 404s for an unknown key without auditing', async () => {
      await expect(svc.setFlag('admin', 'missing', true)).rejects.toMatchObject(
        { status: 404 },
      );
      expect(flags.update).not.toHaveBeenCalled();
      expect(audit.log).not.toHaveBeenCalled();
    });

    it('setFlag updates and audits', async () => {
      await expect(svc.setFlag('admin', 'gifting', true)).resolves.toEqual({
        key: 'gifting',
        enabled: true,
      });
      expect(flags.update).toHaveBeenCalledWith('gifting', true);
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin.set_flag',
          resource: 'feature_flag',
          resourceId: 'gifting',
          metadata: { enabled: true },
        }),
      );
    });

    it('setFlag does not audit a failed update', async () => {
      flags.update.mockRejectedValueOnce(new Error('no such flag'));
      await expect(svc.setFlag('admin', 'nope', true)).rejects.toThrow();
      expect(audit.log).not.toHaveBeenCalled();
    });

    it('listFlags returns every flag', async () => {
      await expect(svc.listFlags()).resolves.toEqual([
        { key: 'gifting', enabled: false },
      ]);
    });
  });

  it('aiUsage totals tokens and counts calls per model', () => {
    ai.isAvailable.mockReturnValue(true);
    ai.recentUsage.mockReturnValue([
      {
        model: 'a',
        inputTokens: 1,
        outputTokens: 2,
        cacheRead: 3,
        cacheWrite: 4,
      },
      {
        model: 'a',
        inputTokens: 1,
        outputTokens: 1,
        cacheRead: 0,
        cacheWrite: 0,
      },
      {
        model: 'b',
        inputTokens: 5,
        outputTokens: 0,
        cacheRead: 0,
        cacheWrite: 1,
      },
    ]);
    expect(svc.aiUsage()).toEqual({
      available: true,
      calls: 3,
      totals: { input: 7, output: 3, cacheRead: 3, cacheWrite: 5 },
      byModel: { a: 2, b: 1 },
    });
  });

  it('reviewQueue lists REVIEW quizzes oldest first', async () => {
    prisma.quiz.findMany.mockResolvedValue([{ id: 'q' }]);
    prisma.quiz.count.mockResolvedValue(31);
    await expect(svc.reviewQueue({ page: 1 })).resolves.toEqual({
      items: [{ id: 'q' }],
      total: 31,
      page: 1,
      pageSize: 30,
      nextCursor: null,
    });
    expect(prisma.quiz.findMany.mock.calls[0][0]).toMatchObject({
      where: { status: 'REVIEW' },
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      skip: 30,
      take: 31,
    });
    expect(prisma.quiz.count).toHaveBeenCalledWith({
      where: { status: 'REVIEW' },
    });
  });

  it('reviewQueue still pages by cursor for the app', async () => {
    prisma.quiz.findMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
    prisma.quiz.count.mockResolvedValue(9);
    const page = await svc.reviewQueue({ cursor: 'c0', pageSize: 1 });
    expect(prisma.quiz.findMany.mock.calls[0][0]).toMatchObject({
      cursor: { id: 'c0' },
      skip: 1,
      take: 2,
    });
    expect(page).toMatchObject({ items: [{ id: 'a' }], nextCursor: 'a' });
  });

  it('audits filters by action prefix and user', async () => {
    prisma.auditLog.findMany.mockResolvedValue([]);
    prisma.auditLog.count.mockResolvedValue(0);
    await svc.audits({
      action: 'admin.',
      userId: 'u1',
      page: 2,
      pageSize: 10,
    });
    const where = { action: { startsWith: 'admin.' }, userId: 'u1' };
    expect(prisma.auditLog.findMany.mock.calls[0][0]).toEqual({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: 20,
      take: 10,
      include: { user: { select: { name: true, email: true } } },
    });
    expect(prisma.auditLog.count).toHaveBeenCalledWith({ where });
    await svc.audits();
    expect(prisma.auditLog.findMany.mock.calls[1][0]).toMatchObject({
      where: {},
      skip: 0,
      take: 50,
    });
  });
});
