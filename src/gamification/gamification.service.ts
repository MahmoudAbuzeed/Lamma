import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { StreakService } from './streak.service';
import { LeagueService } from './league.service';
import { BadgeService } from './badge.service';
import { DailyService } from './daily.service';
import { MatchEngine } from '../match/match.engine';
import { levelForXp, levelInfo } from './level';

export interface PlayEvent {
  quizId: string;
  score: number;
  maxScore: number;
  correct: number;
  total: number;
  finished: boolean;
  xp: number;
  context: 'SOLO' | 'DAILY' | 'PACK';
}

/** Fan-out of play and match outcomes to streaks, leagues, missions and badges. */
@Injectable()
export class GamificationService {
  private readonly logger = new Logger(GamificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly streaks: StreakService,
    private readonly leagues: LeagueService,
    private readonly badges: BadgeService,
    private readonly daily: DailyService,
    engine: MatchEngine,
  ) {
    engine.onFinish(async (matchId, results) => {
      const match = await this.prisma.match.findUnique({
        where: { id: matchId },
        select: { kind: true },
      });
      for (const r of results) {
        await this.safe(async () => {
          const streak = await this.streaks.tick(r.userId);
          await this.leagues.incrementWeeklyXp(r.userId, r.xp);
          const missions = await this.daily.record(r.userId, {
            kind:
              match?.kind === 'SHOWDOWN' && r.rank === 1
                ? 'showdown_win'
                : 'live_match',
          });
          if (match?.kind === 'SHOWDOWN' && r.rank === 1)
            await this.daily.record(r.userId, { kind: 'live_match' });
          await this.badges.enqueue(r.userId, 'match');
          this.realtime.toUser(r.userId, 'progress', {
            streak,
            missions,
            xp: r.xp,
            serverNow: Date.now(),
          });
        });
      }
    });
  }

  private async safe(fn: () => Promise<void>) {
    try {
      await fn();
    } catch (err) {
      this.logger.warn(`gamification hook failed: ${(err as Error).message}`);
    }
  }

  async onPlay(userId: string, isGuest: boolean, ev: PlayEvent) {
    if (!ev.finished) return null;
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: ev.quizId },
      select: { lang: true, category: { select: { slug: true } } },
    });
    const streak = await this.streaks.tick(userId);
    if (!isGuest) await this.leagues.incrementWeeklyXp(userId, ev.xp);
    const missions = await this.daily.record(userId, {
      kind: 'play',
      perfect: ev.total > 0 && ev.correct >= ev.total,
      categorySlug: quiz?.category?.slug ?? null,
    });
    // Read before the badge job is queued: a badge reward that landed first
    // would pass for XP the player already had and hide a level-up.
    const level = await this.levelAfter(
      userId,
      ev.xp + missions.reduce((sum, m) => sum + m.rewardXp, 0),
    );
    if (!isGuest) await this.badges.enqueue(userId, 'play');
    return { streak, missions, level };
  }

  /**
   * The level now and the level before `gained`, the XP a play has just
   * credited: its own (written with the play row, before the hooks run) plus
   * the rewards of the missions it completed.
   */
  private async levelAfter(userId: string, gained: number) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { xp: true },
    });
    const xp = user?.xp ?? 0;
    return { ...levelInfo(xp), previousLevel: levelForXp(xp - gained) };
  }

  /** A nightly riddle answered: it keeps the streak, and its XP counts in the league. */
  async onRiddle(userId: string, isGuest: boolean, xp: number) {
    await this.safe(async () => {
      await this.streaks.tick(userId);
      if (!isGuest && xp) await this.leagues.incrementWeeklyXp(userId, xp);
    });
  }

  /** A game with no quiz played alone: it counts as a play does. */
  async onBoardPlay(
    userId: string,
    isGuest: boolean,
    ev: { xp: number; perfect: boolean },
  ) {
    const streak = await this.streaks.tick(userId);
    if (!isGuest && ev.xp) await this.leagues.incrementWeeklyXp(userId, ev.xp);
    const missions = await this.daily.record(userId, {
      kind: 'play',
      perfect: ev.perfect,
      categorySlug: null,
    });
    const level = await this.levelAfter(
      userId,
      ev.xp + missions.reduce((sum, m) => sum + m.rewardXp, 0),
    );
    return { streak, missions, level };
  }

  async onPublish(userId: string) {
    await this.badges.enqueue(userId, 'publish');
  }

  async onComment(userId: string) {
    await this.safe(async () => {
      await this.daily.record(userId, { kind: 'comment' });
      await this.badges.enqueue(userId, 'comment');
    });
  }

  async summary(userId: string, locale?: unknown) {
    const [streak, league, badges, user] = await Promise.all([
      this.streaks.get(userId),
      this.leagues.getMyLeague(userId),
      this.badges.list(userId, locale),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { xp: true, coins: true },
      }),
    ]);
    const xp = user?.xp ?? 0;
    return {
      xp,
      ...levelInfo(xp),
      coins: user?.coins ?? 0,
      streak,
      league,
      badges: badges.filter((b) => b.level > 0),
      badgeCount: badges.filter((b) => b.level > 0).length,
      badgeTotal: badges.length,
    };
  }
}
