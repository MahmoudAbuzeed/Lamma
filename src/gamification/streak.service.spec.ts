import { makePrisma, PrismaMock } from '../../test/kit/mocks';
import { PrismaService } from '../prisma/prisma.service';
import { StreakService } from './streak.service';

const day = (d: string) => new Date(`${d}T00:00:00Z`);

function streakRow(over: Record<string, unknown> = {}) {
  return {
    userId: 'u1',
    currentStreak: 5,
    longestStreak: 8,
    lastActiveDay: null as Date | null,
    freezesAvailable: 1,
    freezesUsedThisWeek: 0,
    ...over,
  };
}

describe('StreakService', () => {
  let prisma: PrismaMock;
  let svc: StreakService;

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-11-03T10:00:00Z') });
    prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue({ timezone: 'Africa/Cairo' });
    svc = new StreakService(prisma as unknown as PrismaService);
  });
  afterEach(() => jest.useRealTimers());

  describe('tick', () => {
    const tick = async (row: ReturnType<typeof streakRow>) => {
      prisma.userStreak.upsert.mockResolvedValue(row);
      return svc.tick('u1');
    };

    it('starts a first streak at 1 and stores the local day', async () => {
      const r = await tick(streakRow({ currentStreak: 0, longestStreak: 0 }));
      expect(r).toEqual({
        currentStreak: 1,
        longestStreak: 1,
        isNewDay: true,
        freezeApplied: false,
        freezesAvailable: 1,
      });
      expect(prisma.userStreak.upsert).toHaveBeenCalledWith({
        where: { userId: 'u1' },
        update: {},
        create: { userId: 'u1' },
      });
      expect(prisma.userStreak.update).toHaveBeenCalledWith({
        where: { userId: 'u1' },
        data: {
          currentStreak: 1,
          longestStreak: 1,
          lastActiveDay: day('2026-11-03'),
          freezesAvailable: 1,
          freezesUsedThisWeek: 0,
        },
      });
    });

    it('a second play on the same day changes nothing', async () => {
      const r = await tick(streakRow({ lastActiveDay: day('2026-11-03') }));
      expect(r).toEqual({
        currentStreak: 5,
        longestStreak: 8,
        isNewDay: false,
        freezeApplied: false,
        freezesAvailable: 1,
      });
      expect(prisma.userStreak.update).not.toHaveBeenCalled();
    });

    it('the next day extends the streak and keeps the longer best', async () => {
      const r = await tick(streakRow({ lastActiveDay: day('2026-11-02') }));
      expect(r.currentStreak).toBe(6);
      expect(r.longestStreak).toBe(8);
      expect(r.isNewDay).toBe(true);
    });

    it('raises the best when the current streak passes it', async () => {
      const r = await tick(
        streakRow({
          lastActiveDay: day('2026-11-02'),
          currentStreak: 8,
          longestStreak: 8,
        }),
      );
      expect(r.longestStreak).toBe(9);
    });

    it('one missed day spends a freeze and keeps the streak', async () => {
      const r = await tick(
        streakRow({ lastActiveDay: day('2026-11-01'), freezesUsedThisWeek: 1 }),
      );
      expect(r).toEqual({
        currentStreak: 6,
        longestStreak: 8,
        isNewDay: true,
        freezeApplied: true,
        freezesAvailable: 0,
      });
      expect(prisma.userStreak.update.mock.calls[0][0].data).toEqual(
        expect.objectContaining({
          freezesAvailable: 0,
          freezesUsedThisWeek: 2,
        }),
      );
      expect(prisma.clientEvent.create).toHaveBeenCalledWith({
        data: {
          userId: 'u1',
          name: 'srv.streak_freeze_used',
          props: { streak: 6, freezesLeft: 0 },
          ts: expect.any(Date),
        },
      });
    });

    it('one missed day without a freeze resets to 1', async () => {
      const r = await tick(
        streakRow({ lastActiveDay: day('2026-11-01'), freezesAvailable: 0 }),
      );
      expect(r.currentStreak).toBe(1);
      expect(r.freezeApplied).toBe(false);
      expect(prisma.clientEvent.create).toHaveBeenCalledWith({
        data: {
          userId: 'u1',
          name: 'srv.streak_lost',
          props: { streak: 5, missedDays: 1, freezesLeft: 0 },
          ts: expect.any(Date),
        },
      });
    });

    it('records no event for a kept streak, a first day or a streak of one', async () => {
      await tick(streakRow({ lastActiveDay: day('2026-11-02') }));
      await tick(streakRow({ currentStreak: 0, longestStreak: 0 }));
      await tick(
        streakRow({ currentStreak: 1, lastActiveDay: day('2026-10-20') }),
      );
      expect(prisma.clientEvent.create).not.toHaveBeenCalled();
    });

    it('two missed days reset even with freezes banked', async () => {
      const r = await tick(
        streakRow({ lastActiveDay: day('2026-10-31'), freezesAvailable: 2 }),
      );
      expect(r.currentStreak).toBe(1);
      expect(r.freezesAvailable).toBe(2);
    });

    it("uses the user's timezone for the day boundary", async () => {
      // 23:30 UTC on Nov 3 is already Nov 4 in Cairo (UTC+2).
      jest.setSystemTime(new Date('2026-11-03T23:30:00Z'));
      const r = await tick(streakRow({ lastActiveDay: day('2026-11-03') }));
      expect(r.isNewDay).toBe(true);
      expect(r.currentStreak).toBe(6);
      expect(
        prisma.userStreak.update.mock.calls[0][0].data.lastActiveDay,
      ).toEqual(day('2026-11-04'));
    });

    it('a timezone behind UTC is still on the previous day', async () => {
      jest.setSystemTime(new Date('2026-11-04T02:00:00Z'));
      prisma.user.findUnique.mockResolvedValue({
        timezone: 'America/New_York',
      });
      const r = await tick(streakRow({ lastActiveDay: day('2026-11-03') }));
      expect(r.isNewDay).toBe(false);
    });

    it('falls back to the UTC date for an invalid timezone and to Cairo with no user', async () => {
      jest.setSystemTime(new Date('2026-11-03T23:30:00Z'));
      prisma.user.findUnique.mockResolvedValue({ timezone: 'Not/AZone' });
      const r = await tick(streakRow({ lastActiveDay: day('2026-11-03') }));
      expect(r.isNewDay).toBe(false);

      prisma.user.findUnique.mockResolvedValue(null);
      const r2 = await tick(streakRow({ lastActiveDay: day('2026-11-03') }));
      expect(r2.isNewDay).toBe(true);
    });
  });

  describe('get', () => {
    it('defaults for a user who never played', async () => {
      prisma.userStreak.findUnique.mockResolvedValue(null);
      expect(await svc.get('u1')).toEqual({
        currentStreak: 0,
        longestStreak: 0,
        playedToday: false,
        freezesAvailable: 1,
        atRisk: false,
      });
    });

    it('played today: alive and not at risk', async () => {
      prisma.userStreak.findUnique.mockResolvedValue(
        streakRow({ lastActiveDay: day('2026-11-03'), freezesAvailable: 2 }),
      );
      expect(await svc.get('u1')).toEqual({
        currentStreak: 5,
        longestStreak: 8,
        playedToday: true,
        freezesAvailable: 2,
        atRisk: false,
      });
    });

    it('played yesterday: alive and at risk', async () => {
      prisma.userStreak.findUnique.mockResolvedValue(
        streakRow({ lastActiveDay: day('2026-11-02') }),
      );
      const r = await svc.get('u1');
      expect(r.currentStreak).toBe(5);
      expect(r.atRisk).toBe(true);
      expect(r.playedToday).toBe(false);
    });

    it('a lapsed streak reads as 0 but keeps the best', async () => {
      prisma.userStreak.findUnique.mockResolvedValue(
        streakRow({ lastActiveDay: day('2026-10-31') }),
      );
      const r = await svc.get('u1');
      expect(r.currentStreak).toBe(0);
      expect(r.longestStreak).toBe(8);
      expect(r.atRisk).toBe(false);
    });
  });

  it('regenerateFreezes runs one capped UPDATE under the cron lock', async () => {
    const lock = jest.fn((_a: number, _b: number, fn: () => Promise<void>) =>
      fn().then(() => true),
    );
    (prisma as any).withAdvisoryLock = lock;
    prisma.$executeRaw.mockResolvedValue(3);
    await svc.regenerateFreezes();
    expect(lock).toHaveBeenCalledWith(71, 3, expect.any(Function));
    const [sql, max] = prisma.$executeRaw.mock.calls[0];
    expect(sql.join('?')).toContain('LEAST("freezesAvailable" + 1, ?)');
    expect(sql.join('?')).toContain('"freezesUsedThisWeek" = 0');
    expect(max).toBe(2);
  });
});
