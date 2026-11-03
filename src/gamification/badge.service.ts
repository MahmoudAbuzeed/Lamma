import { Injectable, Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { QUEUES } from '../queue/queue.constants';
import { RealtimeService } from '../realtime/realtime.service';
import { localizedField } from '../i18n';

/** Accounts created before public launch earn the early-adopter badge. */
const EARLY_ADOPTER_UNTIL = new Date('2027-04-01T00:00:00Z');

const HIJRI = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', {
  month: 'numeric',
  day: 'numeric',
  timeZone: 'UTC',
});

/** Umm al-Qura month/day for a YYYY-MM-DD local date (±1 day from moon sighting is accepted). */
export function hijriMonthDay(
  isoDate: string,
): { month: number; day: number; md: string } | null {
  try {
    const parts = HIJRI.formatToParts(new Date(`${isoDate}T12:00:00Z`));
    const month = Number(parts.find((p) => p.type === 'month')?.value);
    const day = Number(parts.find((p) => p.type === 'day')?.value);
    if (!month || !day) return null;
    return {
      month,
      day,
      md: `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    };
  } catch {
    return null;
  }
}

/**
 * BadgeDefinition.rule: { "metric": "<name>", "thresholds": [n1, n2, ...] }.
 * Level = number of thresholds met (capped at maxLevel). Metrics are computed per
 * user on a queue job after plays, matches and publishes.
 */
export interface BadgeRule {
  metric: string;
  thresholds: number[];
}

export interface Metrics {
  [metric: string]: number;
}

interface EvalJob {
  userId: string;
  reason: string;
}

@Injectable()
export class BadgeService {
  private readonly logger = new Logger(BadgeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly realtime: RealtimeService,
  ) {
    this.queues.worker<EvalJob>(QUEUES.BADGE, (job) => this.evaluate(job), {
      concurrency: 4,
    });
  }

  async enqueue(userId: string, reason: string) {
    await this.queues.add<EvalJob>(
      QUEUES.BADGE,
      'eval',
      { userId, reason },
      {
        jobId: `badge-${userId}-${Math.floor(Date.now() / 5000)}`,
        removeOnComplete: true,
        attempts: 1,
      },
    );
  }

  async metrics(userId: string): Promise<Metrics> {
    const count = (rows: Array<{ n: bigint }>) => Number(rows[0]?.n ?? 0);
    const [
      plays,
      finished,
      perfect,
      fastPerfect,
      byFormat,
      byCategory,
      byLang,
      byMode,
      byContext,
      distinctQuizzes,
      published,
      matches,
      wins,
      showdownWins,
      showdownPlayed,
      live5,
      teamMatches,
      bingoWins,
      streak,
      user,
      friends,
      comments,
      favReceived,
      commentsReceived,
      playsReceived,
      picks,
      featured,
      collaborations,
      modesPublished,
      playlists,
      ratingsGiven,
      favoritesGiven,
      missions,
      roomsHosted,
      disputes,
      days,
    ] = await Promise.all([
      this.prisma.quizPlay.count({ where: { userId } }),
      this.prisma.quizPlay.count({ where: { userId, finished: true } }),
      this.prisma.$queryRaw<
        Array<{ n: bigint }>
      >`SELECT COUNT(*)::bigint AS n FROM "QuizPlay" WHERE "userId" = ${userId} AND "finished" AND "total" > 0 AND "correct" >= "total"`.then(
        count,
      ),
      this.prisma.$queryRaw<
        Array<{ n: bigint }>
      >`SELECT COUNT(*)::bigint AS n FROM "QuizPlay" WHERE "userId" = ${userId} AND "finished" AND "total" > 0 AND "correct" >= "total" AND "durationMs" < 60000`.then(
        count,
      ),
      this.prisma.$queryRaw<
        Array<{ format: string; n: bigint }>
      >`SELECT q."format"::text AS format, COUNT(*)::bigint AS n FROM "QuizPlay" p JOIN "Quiz" q ON q."id" = p."quizId" WHERE p."userId" = ${userId} GROUP BY q."format"`,
      this.prisma.$queryRaw<
        Array<{ slug: string; n: bigint }>
      >`SELECT c."slug", COUNT(*)::bigint AS n FROM "QuizPlay" p JOIN "Quiz" q ON q."id" = p."quizId" JOIN "Category" c ON c."id" = q."categoryId" WHERE p."userId" = ${userId} GROUP BY c."slug"`,
      this.prisma.$queryRaw<
        Array<{ lang: string; n: bigint }>
      >`SELECT q."lang", COUNT(*)::bigint AS n FROM "QuizPlay" p JOIN "Quiz" q ON q."id" = p."quizId" WHERE p."userId" = ${userId} GROUP BY q."lang"`,
      this.prisma.$queryRaw<
        Array<{ slug: string; n: bigint }>
      >`SELECT m."slug", COUNT(*)::bigint AS n FROM "QuizPlay" p JOIN "Mode" m ON m."id" = p."modeId" WHERE p."userId" = ${userId} AND m."slug" IS NOT NULL GROUP BY m."slug"`,
      this.prisma.quizPlay.groupBy({
        by: ['context'],
        where: { userId },
        _count: { _all: true },
      }),
      this.prisma.$queryRaw<
        Array<{ n: bigint }>
      >`SELECT COUNT(DISTINCT "quizId")::bigint AS n FROM "QuizPlay" WHERE "userId" = ${userId}`.then(
        count,
      ),
      this.prisma.quiz.count({
        where: {
          authorId: userId,
          publishedAt: { not: null },
          status: { notIn: ['REMOVED', 'DRAFT'] },
        },
      }),
      this.prisma.matchPlayer.count({
        where: { userId, match: { status: 'FINISHED' } },
      }),
      this.prisma.matchPlayer.count({
        where: { userId, finalRank: 1, match: { status: 'FINISHED' } },
      }),
      this.prisma.matchPlayer.count({
        where: {
          userId,
          finalRank: 1,
          match: { status: 'FINISHED', kind: 'SHOWDOWN' },
        },
      }),
      this.prisma.matchPlayer.count({
        where: { userId, match: { status: 'FINISHED', kind: 'SHOWDOWN' } },
      }),
      this.prisma.matchPlayer.count({
        where: { userId, match: { status: 'FINISHED', kind: 'LIVE5' } },
      }),
      this.prisma.$queryRaw<
        Array<{ n: bigint }>
      >`SELECT COUNT(*)::bigint AS n FROM "MatchPlayer" mp JOIN "Match" m ON m."id" = mp."matchId" WHERE mp."userId" = ${userId} AND m."status" = 'FINISHED' AND (m."rules"->'team'->>'enabled') = 'true'`.then(
        count,
      ),
      this.prisma.$queryRaw<
        Array<{ n: bigint }>
      >`SELECT COUNT(*)::bigint AS n FROM "MatchPlayer" mp JOIN "Match" m ON m."id" = mp."matchId" WHERE mp."userId" = ${userId} AND mp."finalRank" = 1 AND m."status" = 'FINISHED' AND (m."rules"->'bingo'->>'enabled') = 'true'`.then(
        count,
      ),
      this.prisma.userStreak.findUnique({ where: { userId } }),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { xp: true, createdAt: true },
      }),
      this.prisma.friendship.count({
        where: {
          status: 'ACCEPTED',
          OR: [{ requesterId: userId }, { addresseeId: userId }],
        },
      }),
      this.prisma.comment.count({ where: { userId, deletedAt: null } }),
      this.prisma.favorite.count({ where: { quiz: { authorId: userId } } }),
      this.prisma.$queryRaw<
        Array<{ n: bigint }>
      >`SELECT COUNT(*)::bigint AS n FROM "Comment" c JOIN "Quiz" q ON q."id" = c."quizId" WHERE q."authorId" = ${userId} AND c."userId" <> ${userId} AND c."deletedAt" IS NULL`.then(
        count,
      ),
      this.prisma.quiz
        .aggregate({ where: { authorId: userId }, _sum: { plays: true } })
        .then((r) => r._sum.plays ?? 0),
      this.prisma.$queryRaw<
        Array<{ n: bigint }>
      >`SELECT COUNT(*)::bigint AS n FROM "Pick" p JOIN "Quiz" q ON q."id" = p."quizId" WHERE q."authorId" = ${userId}`.then(
        count,
      ),
      this.prisma.$queryRaw<
        Array<{ n: bigint }>
      >`SELECT COUNT(*)::bigint AS n FROM "Pick" p JOIN "Quiz" q ON q."id" = p."quizId" WHERE q."authorId" = ${userId} AND p."type"::text = 'FEATURED'`.then(
        count,
      ),
      this.prisma.quizCollaborator.count({ where: { userId } }),
      this.prisma.mode.count({
        where: { authorId: userId, status: 'PUBLISHED' },
      }),
      this.prisma.playlist.count({ where: { authorId: userId } }),
      this.prisma.rating.count({ where: { userId } }),
      this.prisma.favorite.count({ where: { userId } }),
      this.prisma.missionProgress.count({
        where: { userId, completedAt: { not: null } },
      }),
      this.prisma.room.count({ where: { hostUserId: userId } }),
      this.prisma.auditLog.count({
        where: { userId, action: 'quiz.alias_added' },
      }),
      // Local (Cairo) calendar facts per play day: date badges, Hijri badges, time-of-day habits.
      this.prisma.$queryRaw<
        Array<{
          d: string;
          n: bigint;
          weekend: bigint;
          night: bigint;
          early: bigint;
        }>
      >`SELECT to_char((("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Cairo')::date, 'YYYY-MM-DD') AS d,
               COUNT(*)::bigint AS n,
               COUNT(*) FILTER (WHERE EXTRACT(DOW FROM ("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Cairo') IN (5, 6))::bigint AS weekend,
               COUNT(*) FILTER (WHERE EXTRACT(HOUR FROM ("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Cairo') < 5)::bigint AS night,
               COUNT(*) FILTER (WHERE EXTRACT(HOUR FROM ("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Cairo') BETWEEN 5 AND 7)::bigint AS early
        FROM "QuizPlay" WHERE "userId" = ${userId} GROUP BY 1`,
    ]);
    const m: Metrics = {
      plays_total: plays,
      plays_finished: finished,
      perfect_plays: perfect,
      fast_perfect_plays: fastPerfect,
      distinct_quizzes: distinctQuizzes,
      formats_played: byFormat.length,
      categories_played: byCategory.length,
      quizzes_published: published,
      matches_played: matches,
      matches_won: wins,
      showdown_wins: showdownWins,
      showdown_played: showdownPlayed,
      live5_played: live5,
      team_matches: teamMatches,
      bingo_wins: bingoWins,
      streak_current: streak?.currentStreak ?? 0,
      streak_best: streak?.longestStreak ?? 0,
      xp: user?.xp ?? 0,
      early_adopter: user && user.createdAt < EARLY_ADOPTER_UNTIL ? 1 : 0,
      friends,
      comments,
      favorites_received: favReceived,
      comments_received: commentsReceived,
      plays_received: playsReceived,
      picks_received: picks,
      featured_received: featured,
      collaborations,
      modes_published: modesPublished,
      playlists_created: playlists,
      ratings_given: ratingsGiven,
      favorites_given: favoritesGiven,
      missions_completed: missions,
      rooms_hosted: roomsHosted,
      disputes_accepted: disputes,
      days_played: days.length,
      weekend_plays: 0,
      night_owl_plays: 0,
      early_bird_plays: 0,
      ramadan_plays: 0,
      eid_fitr_plays: 0,
      eid_adha_plays: 0,
      eid_plays: 0,
    };
    for (const row of byFormat) m[`plays_format:${row.format}`] = Number(row.n);
    for (const row of byCategory)
      m[`plays_category:${row.slug}`] = Number(row.n);
    for (const row of byLang) m[`plays_lang:${row.lang}`] = Number(row.n);
    for (const row of byMode) m[`plays_mode:${row.slug}`] = Number(row.n);
    for (const row of byContext)
      m[`plays_context:${row.context}`] = row._count._all;
    for (const row of days) {
      const n = Number(row.n);
      m.weekend_plays += Number(row.weekend);
      m.night_owl_plays += Number(row.night);
      m.early_bird_plays += Number(row.early);
      m[`date:${row.d.slice(5)}`] = 1;
      const h = hijriMonthDay(row.d);
      if (h) {
        m[`hijri:${h.md}`] = 1;
        if (h.month === 9) m.ramadan_plays += n;
        if (h.month === 10 && h.day <= 3) m.eid_fitr_plays += n;
        if (h.month === 12 && h.day >= 10 && h.day <= 13) m.eid_adha_plays += n;
      }
    }
    m.eid_plays = m.eid_fitr_plays + m.eid_adha_plays;
    return m;
  }

  /**
   * Raises a badge to `level` and pays its XP in one transaction. The update is
   * a compare-and-set on the level read, so when evaluations of the same user
   * overlap each level is paid exactly once. Returns the levels this call won.
   */
  private async raiseLevel(
    userId: string,
    def: { id: string; xpReward: number },
    level: number,
    value: number,
  ): Promise<number> {
    await this.prisma.badgeProgress.createMany({
      data: [{ userId, badgeId: def.id, level: 0, progress: { value } }],
      skipDuplicates: true,
    });
    for (;;) {
      const row = await this.prisma.badgeProgress.findUniqueOrThrow({
        where: { userId_badgeId: { userId, badgeId: def.id } },
        select: { id: true, level: true },
      });
      if (row.level >= level) return 0;
      const gained = level - row.level;
      const won = await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.badgeProgress.updateMany({
          where: { id: row.id, level: row.level },
          data: { level, progress: { value }, unlockedAt: new Date() },
        });
        if (count !== 1) return false;
        if (def.xpReward > 0)
          await tx.user.update({
            where: { id: userId },
            data: { xp: { increment: def.xpReward * gained } },
          });
        return true;
      });
      if (won) return gained;
    }
  }

  async evaluate(job: Job<EvalJob>): Promise<void> {
    const { userId } = job.data;
    const [defs, metrics, progress, user] = await Promise.all([
      this.prisma.badgeDefinition.findMany({ where: { isActive: true } }),
      this.metrics(userId),
      this.prisma.badgeProgress.findMany({ where: { userId } }),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { locale: true },
      }),
    ]);
    const locale = user?.locale;
    const current = new Map(progress.map((p) => [p.badgeId, p]));
    const unlocked: Array<{
      slug: string;
      level: number;
      name: string;
      description: string;
      nameAr: string;
      nameEn: string;
      icon: string;
      xpReward: number;
    }> = [];
    let xpGain = 0;
    for (const def of defs) {
      const rule = def.rule as unknown as BadgeRule;
      const value = metrics[rule.metric] ?? 0;
      const level = Math.min(
        def.maxLevel,
        rule.thresholds.filter((t) => value >= t).length,
      );
      const prev = current.get(def.id)?.level ?? 0;
      if (level > prev) {
        const gained = await this.raiseLevel(userId, def, level, value);
        if (!gained) continue;
        xpGain += def.xpReward * gained;
        unlocked.push({
          slug: def.slug,
          level,
          name: localizedField(locale, def.nameAr, def.nameEn),
          description: localizedField(
            locale,
            def.descriptionAr,
            def.descriptionEn,
          ),
          nameAr: def.nameAr,
          nameEn: def.nameEn,
          icon: def.icon,
          xpReward: def.xpReward,
        });
      } else if (
        !current.has(def.id) ||
        (current.get(def.id)?.progress as { value?: number })?.value !== value
      ) {
        await this.prisma.badgeProgress.upsert({
          where: { userId_badgeId: { userId, badgeId: def.id } },
          update: { progress: { value } },
          create: { userId, badgeId: def.id, level: 0, progress: { value } },
        });
      }
    }
    if (unlocked.length) {
      this.realtime.toUser(userId, 'badge:unlocked', {
        badges: unlocked,
        xpGain,
        serverNow: Date.now(),
      });
      this.logger.log(
        `${userId} unlocked ${unlocked.map((u) => `${u.slug}@${u.level}`).join(', ')}`,
      );
    }
  }

  async list(userId: string, locale?: unknown) {
    const [defs, progress] = await Promise.all([
      this.prisma.badgeDefinition.findMany({
        where: { isActive: true },
        orderBy: [{ category: 'asc' }, { slug: 'asc' }],
      }),
      this.prisma.badgeProgress.findMany({ where: { userId } }),
    ]);
    const byId = new Map(progress.map((p) => [p.badgeId, p]));
    return defs.map((d) => {
      const p = byId.get(d.id);
      const rule = d.rule as unknown as BadgeRule;
      const value = (p?.progress as { value?: number })?.value ?? 0;
      const level = p?.level ?? 0;
      const next = rule.thresholds[level] ?? null;
      return {
        slug: d.slug,
        name: localizedField(locale, d.nameAr, d.nameEn),
        description: localizedField(locale, d.descriptionAr, d.descriptionEn),
        nameAr: d.nameAr,
        nameEn: d.nameEn,
        descriptionAr: d.descriptionAr,
        descriptionEn: d.descriptionEn,
        icon: d.icon,
        category: d.category,
        maxLevel: d.maxLevel,
        level,
        value,
        nextThreshold: next,
        unlockedAt: p?.unlockedAt ?? null,
      };
    });
  }
}
