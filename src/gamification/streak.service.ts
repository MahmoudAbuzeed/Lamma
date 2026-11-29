import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService, CRON_LOCK } from '../prisma/prisma.service';
import { recordServerEvent } from '../analytics/server-events';

const MAX_FREEZES = 2;

function localDay(timezone: string, at = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
}

export interface StreakResult {
  currentStreak: number;
  longestStreak: number;
  isNewDay: boolean;
  freezeApplied: boolean;
  freezesAvailable: number;
}

/** Daily play streak in the user's timezone, with banked freezes that cover one missed day. */
@Injectable()
export class StreakService {
  private readonly logger = new Logger(StreakService.name);

  constructor(private readonly prisma: PrismaService) {}

  async tick(userId: string): Promise<StreakResult> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { timezone: true },
    });
    const today = localDay(user?.timezone ?? 'Africa/Cairo');
    const streak = await this.prisma.userStreak.upsert({
      where: { userId },
      update: {},
      create: { userId },
    });
    const last = streak.lastActiveDay
      ? streak.lastActiveDay.toISOString().slice(0, 10)
      : null;
    if (last === today) {
      return {
        currentStreak: streak.currentStreak,
        longestStreak: streak.longestStreak,
        isNewDay: false,
        freezeApplied: false,
        freezesAvailable: streak.freezesAvailable,
      };
    }
    const gap = last ? dayDiff(last, today) : Infinity;
    let current = 1;
    let freezeApplied = false;
    let freezes = streak.freezesAvailable;
    let usedThisWeek = streak.freezesUsedThisWeek;
    if (gap === 1) current = streak.currentStreak + 1;
    else if (gap === 2 && freezes > 0) {
      current = streak.currentStreak + 1;
      freezeApplied = true;
      freezes -= 1;
      usedThisWeek += 1;
      recordServerEvent(this.prisma, 'streak_freeze_used', userId, {
        streak: current,
        freezesLeft: freezes,
      });
    } else if (last && streak.currentStreak >= 2) {
      recordServerEvent(this.prisma, 'streak_lost', userId, {
        streak: streak.currentStreak,
        missedDays: gap - 1,
        freezesLeft: freezes,
      });
    }
    const longest = Math.max(streak.longestStreak, current);
    await this.prisma.userStreak.update({
      where: { userId },
      data: {
        currentStreak: current,
        longestStreak: longest,
        lastActiveDay: new Date(`${today}T00:00:00Z`),
        freezesAvailable: freezes,
        freezesUsedThisWeek: usedThisWeek,
      },
    });
    return {
      currentStreak: current,
      longestStreak: longest,
      isNewDay: true,
      freezeApplied,
      freezesAvailable: freezes,
    };
  }

  async get(userId: string) {
    const s = await this.prisma.userStreak.findUnique({ where: { userId } });
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { timezone: true },
    });
    const today = localDay(user?.timezone ?? 'Africa/Cairo');
    const last = s?.lastActiveDay
      ? s.lastActiveDay.toISOString().slice(0, 10)
      : null;
    const alive = !!last && dayDiff(last, today) <= 1;
    return {
      currentStreak: alive ? (s?.currentStreak ?? 0) : 0,
      longestStreak: s?.longestStreak ?? 0,
      playedToday: last === today,
      freezesAvailable: s?.freezesAvailable ?? 1,
      atRisk: !!last && dayDiff(last, today) === 1,
    };
  }

  /** Monday 00:05 UTC: one more freeze for everyone (capped), weekly counters reset. */
  @Cron('5 0 * * 1')
  async regenerateFreezes(): Promise<void> {
    await this.prisma.withAdvisoryLock(
      CRON_LOCK.NAMESPACE,
      CRON_LOCK.STREAK_FREEZE_REGEN,
      async () => {
        const n = await this.prisma
          .$executeRaw`UPDATE "UserStreak" SET "freezesAvailable" = LEAST("freezesAvailable" + 1, ${MAX_FREEZES}), "freezesUsedThisWeek" = 0, "updatedAt" = NOW()`;
        this.logger.log(`regenerated streak freezes for ${n} users`);
      },
    );
  }
}
