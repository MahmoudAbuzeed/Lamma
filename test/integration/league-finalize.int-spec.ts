import type { LeagueTier } from '@prisma/client';
import { createTestApp, TestApp } from '../kit/app';
import { makeUser } from '../kit/gamification';
import { LeagueService } from '../../src/gamification/league.service';

function mondayUTC(weeksAgo: number): Date {
  const now = new Date();
  const d = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) - 7 * weeksAgo);
  return d;
}

/** Unique per run so re-running against the same database never collides on (tier, weekStart, cohortIndex). */
const cohort = () => 100_000 + Math.floor(Math.random() * 1_000_000_000);

describe('weekly league finalize (integration)', () => {
  let t: TestApp;
  let leagues: LeagueService;

  beforeAll(async () => {
    t = await createTestApp();
    leagues = t.app.get(LeagueService);
  });
  afterAll(() => t.close());

  async function league(
    tier: LeagueTier,
    weekStart: Date,
    xps: number[],
    status = 'ACTIVE',
  ) {
    const l = await t.prisma.league.create({
      data: { tier, weekStart, cohortIndex: cohort(), status },
    });
    const users: string[] = [];
    const t0 = Date.now() - 3_600_000;
    for (const [i, weeklyXp] of xps.entries()) {
      const u = await makeUser(t.prisma);
      users.push(u.id);
      await t.prisma.leagueMembership.create({
        data: {
          leagueId: l.id,
          userId: u.id,
          weeklyXp,
          joinedAt: new Date(t0 + i * 1000),
        },
      });
    }
    return { id: l.id, users };
  }

  const memberships = (leagueId: string) =>
    t.prisma.leagueMembership.findMany({ where: { leagueId } });

  it('ranks a full cohort and promotes the top 7, demotes the bottom 5, holds the rest', async () => {
    // 15 members; the two 40s tie and are ordered by join time.
    const xps = [10, 300, 40, 250, 40, 0, 500, 120, 90, 60, 75, 200, 5, 180, 1];
    const l = await league('SILVER', mondayUTC(1), xps);
    await leagues.finalizeWeeklyLeagues();

    const row = await t.prisma.league.findUniqueOrThrow({
      where: { id: l.id },
    });
    expect(row.status).toBe('FINALIZED');
    const ms = await memberships(l.id);
    const ranked = [...ms].sort((a, b) => a.rank! - b.rank!);
    expect(ranked.map((m) => m.rank)).toEqual(
      Array.from({ length: 15 }, (_, i) => i + 1),
    );
    expect(ranked.map((m) => m.weeklyXp)).toEqual(
      [...xps].sort((a, b) => b - a),
    );
    const tied = ranked.filter((m) => m.weeklyXp === 40);
    expect(tied.map((m) => m.userId)).toEqual([l.users[2], l.users[4]]);
    expect(ranked.map((m) => m.result)).toEqual([
      ...Array(7).fill('PROMOTED'),
      ...Array(3).fill('HELD'),
      ...Array(5).fill('DEMOTED'),
    ]);
  });

  it('a small cohort promotes everyone in the top 7 before demoting', async () => {
    const l = await league('BRONZE', mondayUTC(2), [5, 50, 20]);
    await leagues.finalizeWeeklyLeagues();
    const ms = await memberships(l.id);
    expect(ms.every((m) => m.result === 'PROMOTED')).toBe(true);
    expect(ms.map((m) => m.rank).sort()).toEqual([1, 2, 3]);
  });

  it('10 members: ranks 8-10 are demoted, nobody is held', async () => {
    const l = await league(
      'GOLD',
      mondayUTC(1),
      [100, 90, 80, 70, 60, 50, 40, 30, 20, 10],
    );
    await leagues.finalizeWeeklyLeagues();
    const ms = (await memberships(l.id)).sort((a, b) => a.rank! - b.rank!);
    expect(ms.map((m) => m.result)).toEqual([
      ...Array(7).fill('PROMOTED'),
      ...Array(3).fill('DEMOTED'),
    ]);
  });

  it("leaves this week's leagues and already finalized ones alone", async () => {
    const current = await league('BRONZE', mondayUTC(0), [10, 20]);
    const done = await league('BRONZE', mondayUTC(3), [10, 20], 'FINALIZED');
    await leagues.finalizeWeeklyLeagues();
    expect(
      (await t.prisma.league.findUniqueOrThrow({ where: { id: current.id } }))
        .status,
    ).toBe('ACTIVE');
    for (const m of [
      ...(await memberships(current.id)),
      ...(await memberships(done.id)),
    ]) {
      expect(m.rank).toBeNull();
      expect(m.result).toBeNull();
    }
  });

  it('is idempotent and a concurrent run is skipped by the advisory lock', async () => {
    const l = await league('PLATINUM', mondayUTC(1), [3, 2, 1]);
    await Promise.all([
      leagues.finalizeWeeklyLeagues(),
      leagues.finalizeWeeklyLeagues(),
    ]);
    const first = await memberships(l.id);
    await leagues.finalizeWeeklyLeagues();
    const second = await memberships(l.id);
    expect(second.map((m) => [m.id, m.rank, m.result]).sort()).toEqual(
      first.map((m) => [m.id, m.rank, m.result]).sort(),
    );
  });

  describe('next week placement carries the result', () => {
    const cases: Array<[LeagueTier, string, LeagueTier]> = [
      ['BRONZE', 'PROMOTED', 'SILVER'],
      ['SILVER', 'DEMOTED', 'BRONZE'],
      ['BRONZE', 'DEMOTED', 'BRONZE'],
      ['DIAMOND', 'PROMOTED', 'DIAMOND'],
      ['GOLD', 'HELD', 'GOLD'],
    ];
    it.each(cases)('%s + %s → %s', async (tier, result, expected) => {
      const u = await makeUser(t.prisma);
      const l = await t.prisma.league.create({
        data: {
          tier,
          weekStart: mondayUTC(1),
          cohortIndex: cohort(),
          status: 'FINALIZED',
        },
      });
      await t.prisma.leagueMembership.create({
        data: { leagueId: l.id, userId: u.id, weeklyXp: 10, rank: 1, result },
      });
      const m = await leagues.ensureMembership(u.id);
      expect(m?.league.tier).toBe(expected);
      expect(m?.league.weekStart.toISOString()).toBe(
        mondayUTC(0).toISOString(),
      );
    });

    it('uses the most recent finalized week', async () => {
      const u = await makeUser(t.prisma);
      for (const [weeksAgo, tier, result] of [
        [3, 'GOLD', 'PROMOTED'],
        [1, 'SILVER', 'HELD'],
      ] as const) {
        const l = await t.prisma.league.create({
          data: {
            tier,
            weekStart: mondayUTC(weeksAgo),
            cohortIndex: cohort(),
            status: 'FINALIZED',
          },
        });
        await t.prisma.leagueMembership.create({
          data: { leagueId: l.id, userId: u.id, result },
        });
      }
      const m = await leagues.ensureMembership(u.id);
      expect(m?.league.tier).toBe('SILVER');
    });
  });
});
