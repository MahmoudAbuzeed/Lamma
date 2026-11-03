import { makePrisma, PrismaMock } from '../../test/kit/mocks';
import { PrismaService } from '../prisma/prisma.service';
import { LeagueService } from './league.service';

// Tuesday; the league week started Monday 2026-11-02.
const NOW = new Date('2026-11-03T10:00:00Z');
const WEEK = new Date('2026-11-02T00:00:00Z');

describe('LeagueService', () => {
  let prisma: PrismaMock;
  let svc: LeagueService;

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    prisma = makePrisma();
    svc = new LeagueService(prisma as unknown as PrismaService);
  });
  afterEach(() => jest.useRealTimers());

  describe('ensureMembership', () => {
    it('returns the existing membership for this week', async () => {
      const m = { id: 'm1', league: { tier: 'GOLD' } };
      prisma.leagueMembership.findFirst.mockResolvedValueOnce(m);
      expect(await svc.ensureMembership('u1')).toBe(m);
      expect(prisma.leagueMembership.findFirst).toHaveBeenCalledWith({
        where: { userId: 'u1', league: { weekStart: WEEK } },
        include: { league: true },
      });
      expect(prisma.league.findMany).not.toHaveBeenCalled();
    });

    it.each([
      [null, 'BRONZE'],
      [{ result: 'PROMOTED', league: { tier: 'BRONZE' } }, 'SILVER'],
      [{ result: 'PROMOTED', league: { tier: 'DIAMOND' } }, 'DIAMOND'],
      [{ result: 'DEMOTED', league: { tier: 'GOLD' } }, 'SILVER'],
      [{ result: 'DEMOTED', league: { tier: 'BRONZE' } }, 'BRONZE'],
      [{ result: 'HELD', league: { tier: 'PLATINUM' } }, 'PLATINUM'],
    ])('carries last result %j into tier %s', async (last, tier) => {
      prisma.leagueMembership.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(last);
      prisma.league.findMany.mockResolvedValue([
        { id: 'L0', cohortIndex: 0, _count: { members: 3 } },
      ]);
      prisma.leagueMembership.create.mockResolvedValue({ id: 'new' });
      await svc.ensureMembership('u1');
      expect(prisma.league.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { tier, weekStart: WEEK, status: 'ACTIVE' },
        }),
      );
    });

    it('joins the first cohort with room', async () => {
      prisma.leagueMembership.findFirst.mockResolvedValue(null);
      prisma.league.findMany.mockResolvedValue([
        { id: 'L0', cohortIndex: 0, _count: { members: 30 } },
        { id: 'L1', cohortIndex: 1, _count: { members: 29 } },
      ]);
      prisma.leagueMembership.create.mockResolvedValue({ id: 'new' });
      expect(await svc.ensureMembership('u1')).toEqual({ id: 'new' });
      expect(prisma.league.create).not.toHaveBeenCalled();
      expect(prisma.leagueMembership.create).toHaveBeenCalledWith({
        data: { leagueId: 'L1', userId: 'u1' },
        include: { league: true },
      });
    });

    it('opens the next cohort when all are full', async () => {
      prisma.leagueMembership.findFirst.mockResolvedValue(null);
      prisma.league.findMany.mockResolvedValue([
        { id: 'L0', cohortIndex: 0, _count: { members: 30 } },
        { id: 'L3', cohortIndex: 3, _count: { members: 30 } },
      ]);
      prisma.league.create.mockResolvedValue({ id: 'L4' });
      await svc.ensureMembership('u1');
      expect(prisma.league.create).toHaveBeenCalledWith({
        data: { tier: 'BRONZE', weekStart: WEEK, cohortIndex: 4 },
      });
      expect(prisma.leagueMembership.create.mock.calls[0][0].data).toEqual({
        leagueId: 'L4',
        userId: 'u1',
      });
    });

    it('opens cohort 0 for the first player of a tier', async () => {
      prisma.leagueMembership.findFirst.mockResolvedValue(null);
      prisma.league.findMany.mockResolvedValue([]);
      prisma.league.create.mockResolvedValue({ id: 'L0' });
      await svc.ensureMembership('u1');
      expect(prisma.league.create.mock.calls[0][0].data.cohortIndex).toBe(0);
    });

    it('reuses the cohort another request created first', async () => {
      prisma.leagueMembership.findFirst.mockResolvedValue(null);
      prisma.league.findMany.mockResolvedValue([]);
      prisma.league.create.mockRejectedValue(new Error('P2002'));
      prisma.league.findFirst.mockResolvedValue({ id: 'Lraced' });
      await svc.ensureMembership('u1');
      expect(prisma.league.findFirst).toHaveBeenCalledWith({
        where: { tier: 'BRONZE', weekStart: WEEK, cohortIndex: 0 },
      });
      expect(
        prisma.leagueMembership.create.mock.calls[0][0].data.leagueId,
      ).toBe('Lraced');
    });

    it('returns null when no cohort can be found or made', async () => {
      prisma.leagueMembership.findFirst.mockResolvedValue(null);
      prisma.league.findMany.mockResolvedValue([]);
      prisma.league.create.mockRejectedValue(new Error('boom'));
      prisma.league.findFirst.mockResolvedValue(null);
      expect(await svc.ensureMembership('u1')).toBeNull();
      expect(prisma.leagueMembership.create).not.toHaveBeenCalled();
    });

    it('a duplicate join reads back the membership that won', async () => {
      const winner = { id: 'm-winner' };
      prisma.leagueMembership.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(winner);
      prisma.league.findMany.mockResolvedValue([
        { id: 'L0', cohortIndex: 0, _count: { members: 1 } },
      ]);
      prisma.leagueMembership.create.mockRejectedValue(new Error('P2002'));
      expect(await svc.ensureMembership('u1')).toBe(winner);
    });
  });

  describe('incrementWeeklyXp', () => {
    it('ignores zero or negative XP', async () => {
      await svc.incrementWeeklyXp('u1', 0);
      await svc.incrementWeeklyXp('u1', -5);
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it.each([
      [null],
      [{ leaguesEnabled: false, isGuest: false }],
      [{ leaguesEnabled: true, isGuest: true }],
    ])('skips user %j', async (user) => {
      prisma.user.findUnique.mockResolvedValue(user);
      await svc.incrementWeeklyXp('u1', 10);
      expect(prisma.leagueMembership.update).not.toHaveBeenCalled();
    });

    it('increments the membership', async () => {
      prisma.user.findUnique.mockResolvedValue({
        leaguesEnabled: true,
        isGuest: false,
      });
      prisma.leagueMembership.findFirst.mockResolvedValue({ id: 'm1' });
      await svc.incrementWeeklyXp('u1', 25);
      expect(prisma.leagueMembership.update).toHaveBeenCalledWith({
        where: { id: 'm1' },
        data: { weeklyXp: { increment: 25 } },
      });
    });

    it('does nothing without a membership', async () => {
      prisma.user.findUnique.mockResolvedValue({
        leaguesEnabled: true,
        isGuest: false,
      });
      jest.spyOn(svc, 'ensureMembership').mockResolvedValue(null);
      await svc.incrementWeeklyXp('u1', 25);
      expect(prisma.leagueMembership.update).not.toHaveBeenCalled();
    });
  });

  describe('getMyLeague', () => {
    it('is disabled for guests and opted-out users', async () => {
      prisma.user.findUnique.mockResolvedValue({
        leaguesEnabled: false,
        isGuest: false,
      });
      expect(await svc.getMyLeague('u1')).toEqual({ enabled: false });
      prisma.user.findUnique.mockResolvedValue({
        leaguesEnabled: true,
        isGuest: true,
      });
      expect(await svc.getMyLeague('u1')).toEqual({ enabled: false });
    });

    it('reports a null league when membership fails', async () => {
      prisma.user.findUnique.mockResolvedValue({
        leaguesEnabled: true,
        isGuest: false,
      });
      jest.spyOn(svc, 'ensureMembership').mockResolvedValue(null);
      expect(await svc.getMyLeague('u1')).toEqual({
        enabled: true,
        league: null,
      });
    });

    it('ranks members in query order and marks me', async () => {
      prisma.user.findUnique.mockResolvedValue({
        leaguesEnabled: true,
        isGuest: false,
      });
      prisma.leagueMembership.findFirst.mockResolvedValue({
        id: 'm2',
        leagueId: 'L0',
        league: { tier: 'SILVER', weekStart: WEEK },
      });
      const member = (userId: string, weeklyXp: number) => ({
        userId,
        weeklyXp,
        user: {
          id: userId,
          name: userId.toUpperCase(),
          username: null,
          avatarUrl: null,
          country: 'EG',
        },
      });
      prisma.leagueMembership.findMany.mockResolvedValue(
        ['a', 'u1', 'c', 'd', 'e', 'f', 'g', 'h'].map((u, i) =>
          member(u, 100 - i),
        ),
      );
      const r = (await svc.getMyLeague('u1')) as any;
      expect(prisma.leagueMembership.findMany.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          where: { leagueId: 'L0' },
          orderBy: [{ weeklyXp: 'desc' }, { joinedAt: 'asc' }],
        }),
      );
      expect(r.enabled).toBe(true);
      expect(r.league).toEqual(
        expect.objectContaining({
          tier: 'SILVER',
          weekStart: WEEK,
          size: 8,
          promoteCutoff: 7,
          demoteCutoff: 3,
          myRank: 2,
        }),
      );
      expect(r.league.members[1]).toEqual({
        rank: 2,
        userId: 'u1',
        name: 'U1',
        username: null,
        avatarUrl: null,
        country: 'EG',
        weeklyXp: 99,
        isMe: true,
      });
      expect(r.league.members.filter((m: any) => m.isMe)).toHaveLength(1);
    });
  });

  describe('finalizeWeeklyLeagues', () => {
    beforeEach(() => {
      (prisma as any).withAdvisoryLock = jest.fn(
        (_a: number, _b: number, fn: () => Promise<void>) =>
          fn().then(() => true),
      );
      prisma.leagueMembership.update.mockImplementation((a: unknown) =>
        Promise.resolve(a),
      );
      prisma.league.update.mockImplementation((a: unknown) =>
        Promise.resolve(a),
      );
    });

    it('locks, selects stale active leagues and writes rank + result per member', async () => {
      const members = Array.from({ length: 12 }, (_, i) => ({ id: `m${i}` }));
      prisma.league.findMany.mockResolvedValue([{ id: 'L0', members }]);
      await svc.finalizeWeeklyLeagues();
      expect((prisma as any).withAdvisoryLock).toHaveBeenCalledWith(
        71,
        2,
        expect.any(Function),
      );
      expect(prisma.league.findMany).toHaveBeenCalledWith({
        where: { status: 'ACTIVE', weekStart: { lt: WEEK } },
        include: {
          members: { orderBy: [{ weeklyXp: 'desc' }, { joinedAt: 'asc' }] },
        },
      });
      const writes = prisma.leagueMembership.update.mock.calls.map(
        ([a]: any[]) => [a.where.id, a.data.rank, a.data.result],
      );
      // 12 members: top 7 promoted; rank > 12 - 5 demoted.
      expect(writes).toEqual(
        members.map((m, i) => [m.id, i + 1, i < 7 ? 'PROMOTED' : 'DEMOTED']),
      );
      expect(prisma.league.update).toHaveBeenCalledWith({
        where: { id: 'L0' },
        data: { status: 'FINALIZED' },
      });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.$transaction.mock.calls[0][0]).toHaveLength(13);
    });

    it('holds the middle of a big cohort', async () => {
      const members = Array.from({ length: 20 }, (_, i) => ({ id: `m${i}` }));
      prisma.league.findMany.mockResolvedValue([{ id: 'L0', members }]);
      await svc.finalizeWeeklyLeagues();
      const results = prisma.leagueMembership.update.mock.calls.map(
        ([a]: any[]) => a.data.result,
      );
      expect(results).toEqual([
        ...Array(7).fill('PROMOTED'),
        ...Array(8).fill('HELD'),
        ...Array(5).fill('DEMOTED'),
      ]);
    });

    it('finalizes an empty league and does nothing without stale leagues', async () => {
      prisma.league.findMany.mockResolvedValue([{ id: 'L9', members: [] }]);
      await svc.finalizeWeeklyLeagues();
      expect(prisma.$transaction.mock.calls[0][0]).toHaveLength(1);
      prisma.league.findMany.mockResolvedValue([]);
      prisma.$transaction.mockClear();
      await svc.finalizeWeeklyLeagues();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });
});
