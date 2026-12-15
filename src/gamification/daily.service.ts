import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { PUBLIC_STATUSES } from '../quiz/quiz.service';
import { CATEGORY_REF_SELECT } from '../quiz/quiz-card';
import { DEFAULT_LOCALE, isRtl, localizedField, t, tryT } from '../i18n';
import { missions as MISSION_TITLES } from '../i18n/messages/missions';

export interface MissionTemplate {
  slug: string;
  titleAr: string;
  titleEn: string;
  rule: {
    metric:
      | 'plays'
      | 'perfect'
      | 'live_matches'
      | 'showdown_wins'
      | 'category_plays'
      | 'comments';
    target: number;
    category?: string;
  };
  rewardXp: number;
  rewardCoins: number;
}

type MissionRule = Omit<MissionTemplate, 'titleAr' | 'titleEn'> & {
  slug: keyof typeof MISSION_TITLES;
};

const RULES: MissionRule[] = [
  {
    slug: 'play-3',
    rule: { metric: 'plays', target: 3 },
    rewardXp: 60,
    rewardCoins: 10,
  },
  {
    slug: 'perfect-1',
    rule: { metric: 'perfect', target: 1 },
    rewardXp: 80,
    rewardCoins: 15,
  },
  {
    slug: 'live-1',
    rule: { metric: 'live_matches', target: 1 },
    rewardXp: 100,
    rewardCoins: 20,
  },
  {
    slug: 'showdown-win',
    rule: { metric: 'showdown_wins', target: 1 },
    rewardXp: 90,
    rewardCoins: 15,
  },
  {
    slug: 'geo-2',
    rule: { metric: 'category_plays', target: 2, category: 'geography' },
    rewardXp: 50,
    rewardCoins: 10,
  },
  {
    slug: 'sports-2',
    rule: { metric: 'category_plays', target: 2, category: 'sports' },
    rewardXp: 50,
    rewardCoins: 10,
  },
  {
    slug: 'comment-1',
    rule: { metric: 'comments', target: 1 },
    rewardXp: 30,
    rewardCoins: 5,
  },
];

/** Titles come from the `missions` messages, so every locale reads its own. */
const MISSIONS: MissionTemplate[] = RULES.map((m) => ({
  ...m,
  titleAr: t('ar-EG', `missions.${m.slug}`),
  titleEn: t('en', `missions.${m.slug}`),
}));

/** A stored mission's title in `locale`, read again from the messages so rows made before a rewording follow it. */
function missionTitle(
  locale: unknown,
  m: { slug: string; titleAr: string; titleEn: string },
): string {
  return (
    tryT(locale, `missions.${m.slug}`) ??
    localizedField(locale, m.titleAr, m.titleEn)
  );
}

function utcDay(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Missions are one set a day for everyone, whatever language the app shows,
 * so progress and rewards never split across languages. The rows keep their
 * `lang` column under the default locale, the set most players already had.
 */
export const MISSION_SET = DEFAULT_LOCALE;
const MISSIONS_PER_DAY = 3;

/** The day's missions, the same for every caller, so concurrent rolls write the same rows. */
export function missionsForDay(day: string): MissionTemplate[] {
  const rank = (slug: string) =>
    createHash('sha256').update(`${day}:${slug}`).digest('hex');
  return [...MISSIONS]
    .sort((a, b) => rank(a.slug).localeCompare(rank(b.slug)))
    .slice(0, MISSIONS_PER_DAY);
}

/** Daily Dose (one featured quiz per language per day) and three daily missions for everyone. */
@Injectable()
export class DailyService {
  private readonly logger = new Logger(DailyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  private async ensureDay(lang: string, day: string) {
    const date = new Date(`${day}T00:00:00Z`);
    const existing = await this.prisma.dailyDose.findUnique({
      where: { date_lang: { date, lang } },
    });
    if (existing) return existing;
    const lock = await this.redis.client.set(
      `daily:lock:${lang}:${day}`,
      '1',
      'EX',
      30,
      'NX',
    );
    if (!lock) {
      await new Promise((r) => setTimeout(r, 300));
      return this.prisma.dailyDose.findUnique({
        where: { date_lang: { date, lang } },
      });
    }
    const classic = await this.prisma.mode.findUnique({
      where: { slug: 'classic' },
      select: { id: true },
    });
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT q."id" FROM "Quiz" q
      WHERE q."status"::text = ANY(${PUBLIC_STATUSES}) AND q."lang" = ${lang} AND q."itemCount" BETWEEN 3 AND 30 AND NOT q."isPremium"
        AND q."id" NOT IN (SELECT "quizId" FROM "DailyDose" WHERE "lang" = ${lang} AND "date" > NOW() - INTERVAL '30 days')
      ORDER BY CASE q."status" WHEN 'FEATURED' THEN 0 WHEN 'EDITOR_PICK' THEN 1 WHEN 'CURATOR_PICK' THEN 2 ELSE 3 END, random() LIMIT 1`;
    // A language with fewer than a month of quizzes repeats the one shown
    // longest ago rather than going without a daily quiz.
    if (!rows.length)
      rows.push(
        ...(await this.prisma.$queryRaw<Array<{ id: string }>>`
          SELECT q."id" FROM "Quiz" q
          WHERE q."status"::text = ANY(${PUBLIC_STATUSES}) AND q."lang" = ${lang} AND q."itemCount" BETWEEN 3 AND 30 AND NOT q."isPremium"
          ORDER BY (SELECT MAX(d."date") FROM "DailyDose" d WHERE d."quizId" = q."id" AND d."lang" = ${lang}) ASC NULLS FIRST, random()
          LIMIT 1`),
      );
    if (!rows.length || !classic) return null;
    const dose = await this.prisma.dailyDose.create({
      data: { date, lang, quizId: rows[0].id, modeId: classic.id },
    });
    this.logger.log(`daily dose ${lang} ${day}: quiz ${rows[0].id}`);
    return dose;
  }

  /** Today's missions, made on first use. */
  private async missions(day: string) {
    const date = new Date(`${day}T00:00:00Z`);
    const existing = await this.prisma.mission.findMany({
      where: { date, lang: MISSION_SET },
    });
    if (existing.length) return existing;
    await this.prisma.mission.createMany({
      data: missionsForDay(day).map((m) => ({
        date,
        lang: MISSION_SET,
        slug: m.slug,
        titleAr: m.titleAr,
        titleEn: m.titleEn,
        rule: m.rule,
        rewardXp: m.rewardXp,
        rewardCoins: m.rewardCoins,
      })),
      skipDuplicates: true,
    });
    return this.prisma.mission.findMany({ where: { date, lang: MISSION_SET } });
  }

  async today(lang: string, userId?: string, locale: unknown = lang) {
    const day = utcDay();
    const dose = await this.ensureDay(lang, day);
    const date = new Date(`${day}T00:00:00Z`);
    const [quiz, missions, played] = await Promise.all([
      dose
        ? this.prisma.quiz.findUnique({
            where: { id: dose.quizId },
            select: {
              id: true,
              title: true,
              format: true,
              lang: true,
              itemCount: true,
              drawCount: true,
              difficulty: true,
              estimatedSeconds: true,
              coverMediaId: true,
              isPremium: true,
              plays: true,
              categoryId: true,
              category: { select: CATEGORY_REF_SELECT },
              author: { select: { id: true, name: true, username: true } },
            },
          })
        : null,
      this.missions(day),
      // Today's Daily Dose counts once, whichever language's quiz was played.
      userId
        ? this.prisma.quizPlay.findFirst({
            where: { userId, context: 'DAILY', createdAt: { gte: date } },
            orderBy: { createdAt: 'asc' },
            select: { score: true, correct: true, total: true },
          })
        : null,
    ]);
    const progress: Array<{
      missionId: string;
      progress: number;
      completedAt: Date | null;
    }> = userId
      ? await this.prisma.missionProgress.findMany({
          where: { userId, mission: { date, lang: MISSION_SET } },
          select: { missionId: true, progress: true, completedAt: true },
        })
      : [];
    const byMission = new Map(progress.map((p) => [p.missionId, p]));
    return {
      date: day,
      lang,
      quiz,
      modeId: dose?.modeId ?? null,
      played,
      missions: missions.map((m) => ({
        id: m.id,
        slug: m.slug,
        title: missionTitle(locale, m),
        // Both Arabic locales resolve to their own Arabic text, as catalogue rows do.
        titleAr: missionTitle(isRtl(locale) ? locale : 'ar-EG', m),
        titleEn: missionTitle('en', m),
        rule: m.rule,
        rewardXp: m.rewardXp,
        rewardCoins: m.rewardCoins,
        progress: byMission.get(m.id)?.progress ?? 0,
        completedAt: byMission.get(m.id)?.completedAt ?? null,
      })),
    };
  }

  /** Called from the gamification hooks with what just happened. */
  async record(
    userId: string,
    event: {
      kind: 'play' | 'live_match' | 'showdown_win' | 'comment';
      perfect?: boolean;
      categorySlug?: string | null;
    },
  ) {
    // A play before anyone opened Daily Dose today must still count.
    const missions = await this.missions(utcDay());
    const completed: Array<{
      slug: string;
      rewardXp: number;
      rewardCoins: number;
    }> = [];
    for (const m of missions) {
      const rule = m.rule as unknown as MissionTemplate['rule'];
      let hit = false;
      if (rule.metric === 'plays' && event.kind === 'play') hit = true;
      if (rule.metric === 'perfect' && event.kind === 'play' && event.perfect)
        hit = true;
      if (rule.metric === 'live_matches' && event.kind === 'live_match')
        hit = true;
      if (rule.metric === 'showdown_wins' && event.kind === 'showdown_win')
        hit = true;
      if (rule.metric === 'comments' && event.kind === 'comment') hit = true;
      if (
        rule.metric === 'category_plays' &&
        event.kind === 'play' &&
        event.categorySlug === rule.category
      )
        hit = true;
      if (!hit) continue;
      const row = await this.prisma.missionProgress.upsert({
        where: { userId_missionId: { userId, missionId: m.id } },
        update: { progress: { increment: 1 } },
        create: { userId, missionId: m.id, progress: 1 },
      });
      if (row.progress >= rule.target && !row.completedAt) {
        // Concurrent events can all see the target crossed; only the one that
        // stamps completedAt pays.
        const won = await this.prisma.$transaction(async (tx) => {
          const { count } = await tx.missionProgress.updateMany({
            where: { id: row.id, completedAt: null },
            data: { completedAt: new Date() },
          });
          if (count !== 1) return false;
          await tx.user.update({
            where: { id: userId },
            data: {
              xp: { increment: m.rewardXp },
              coins: { increment: m.rewardCoins },
            },
          });
          return true;
        });
        if (!won) continue;
        completed.push({
          slug: m.slug,
          rewardXp: m.rewardXp,
          rewardCoins: m.rewardCoins,
        });
      }
    }
    return completed;
  }
}
