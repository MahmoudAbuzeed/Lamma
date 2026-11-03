import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { LeagueTier, Prisma } from '@prisma/client';
import { PrismaService, CRON_LOCK } from '../prisma/prisma.service';

const TIERS: LeagueTier[] = ['BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND'];
const COHORT_CAP = 30;
const PROMOTE_TOP = 7;
const DEMOTE_BOTTOM = 5;

function weekStartUTC(now = new Date()): Date {
  const d = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d;
}

/** Weekly skill-banded cohorts (about 30 players), lazy membership, Monday finalize. */
@Injectable()
export class LeagueService {
  private readonly logger = new Logger(LeagueService.name);

  constructor(private readonly prisma: PrismaService) {}

  private promote(t: LeagueTier) {
    return TIERS[Math.min(TIERS.indexOf(t) + 1, TIERS.length - 1)];
  }
  private demote(t: LeagueTier) {
    return TIERS[Math.max(TIERS.indexOf(t) - 1, 0)];
  }

  private async carriedTier(userId: string): Promise<LeagueTier> {
    const last = await this.prisma.leagueMembership.findFirst({
      where: { userId, league: { status: 'FINALIZED' } },
      orderBy: { league: { weekStart: 'desc' } },
      include: { league: true },
    });
    if (!last) return 'BRONZE';
    if (last.result === 'PROMOTED') return this.promote(last.league.tier);
    if (last.result === 'DEMOTED') return this.demote(last.league.tier);
    return last.league.tier;
  }

  async ensureMembership(userId: string) {
    const weekStart = weekStartUTC();
    const existing = await this.prisma.leagueMembership.findFirst({
      where: { userId, league: { weekStart } },
      include: { league: true },
    });
    if (existing) return existing;
    const tier = await this.carriedTier(userId);
    const cohorts = await this.prisma.league.findMany({
      where: { tier, weekStart, status: 'ACTIVE' },
      include: { _count: { select: { members: true } } },
      orderBy: { cohortIndex: 'asc' },
    });
    let league: { id: string } | null | undefined = cohorts.find(
      (c) => c._count.members < COHORT_CAP,
    );
    if (!league) {
      const nextIndex = cohorts.length
        ? Math.max(...cohorts.map((c) => c.cohortIndex)) + 1
        : 0;
      try {
        league = await this.prisma.league.create({
          data: { tier, weekStart, cohortIndex: nextIndex },
        });
      } catch {
        league = await this.prisma.league.findFirst({
          where: { tier, weekStart, cohortIndex: nextIndex },
        });
      }
    }
    if (!league) return null;
    try {
      return await this.prisma.leagueMembership.create({
        data: { leagueId: league.id, userId },
        include: { league: true },
      });
    } catch {
      return this.prisma.leagueMembership.findFirst({
        where: { userId, league: { weekStart } },
        include: { league: true },
      });
    }
  }

  async incrementWeeklyXp(userId: string, xp: number): Promise<void> {
    if (xp <= 0) return;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { leaguesEnabled: true, isGuest: true },
    });
    if (!user?.leaguesEnabled || user.isGuest) return;
    const membership = await this.ensureMembership(userId);
    if (!membership) return;
    await this.prisma.leagueMembership.update({
      where: { id: membership.id },
      data: { weeklyXp: { increment: xp } },
    });
  }

  async getMyLeague(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { leaguesEnabled: true, isGuest: true },
    });
    if (!user?.leaguesEnabled || user.isGuest) return { enabled: false };
    const membership = await this.ensureMembership(userId);
    if (!membership) return { enabled: true, league: null };
    const members = await this.prisma.leagueMembership.findMany({
      where: { leagueId: membership.leagueId },
      orderBy: [{ weeklyXp: 'desc' }, { joinedAt: 'asc' }],
      include: {
        user: {
          select: {
            id: true,
            name: true,
            username: true,
            avatarUrl: true,
            country: true,
          },
        },
      },
    });
    const ranked = members.map((m, i) => ({
      rank: i + 1,
      userId: m.userId,
      name: m.user.name,
      username: m.user.username,
      avatarUrl: m.user.avatarUrl,
      country: m.user.country,
      weeklyXp: m.weeklyXp,
      isMe: m.userId === userId,
    }));
    return {
      enabled: true,
      league: {
        tier: membership.league.tier,
        weekStart: membership.league.weekStart,
        size: ranked.length,
        promoteCutoff: PROMOTE_TOP,
        demoteCutoff: Math.max(0, ranked.length - DEMOTE_BOTTOM),
        myRank: ranked.find((r) => r.isMe)?.rank ?? null,
        members: ranked,
      },
    };
  }

  /** Monday 00:10 UTC: rank and promote/demote every cohort from a prior week. */
  @Cron('10 0 * * 1')
  async finalizeWeeklyLeagues(): Promise<void> {
    await this.prisma.withAdvisoryLock(
      CRON_LOCK.NAMESPACE,
      CRON_LOCK.LEAGUE_FINALIZE,
      async () => {
        const thisWeek = weekStartUTC();
        const stale = await this.prisma.league.findMany({
          where: { status: 'ACTIVE', weekStart: { lt: thisWeek } },
          include: {
            members: { orderBy: [{ weeklyXp: 'desc' }, { joinedAt: 'asc' }] },
          },
        });
        let finalized = 0;
        for (const league of stale) {
          const n = league.members.length;
          const ops: Prisma.PrismaPromise<unknown>[] = league.members.map(
            (m, i) => {
              const rank = i + 1;
              const result =
                rank <= PROMOTE_TOP
                  ? 'PROMOTED'
                  : rank > n - DEMOTE_BOTTOM
                    ? 'DEMOTED'
                    : 'HELD';
              return this.prisma.leagueMembership.update({
                where: { id: m.id },
                data: { rank, result },
              });
            },
          );
          ops.push(
            this.prisma.league.update({
              where: { id: league.id },
              data: { status: 'FINALIZED' },
            }),
          );
          await this.prisma.$transaction(ops);
          finalized += 1;
        }
        if (finalized) this.logger.log(`finalized ${finalized} league(s)`);
      },
    );
  }
}
