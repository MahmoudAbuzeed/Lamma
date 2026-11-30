import type { Job } from 'bullmq';
import { createTestApp, TestApp } from '../kit/app';
import { eventFor, hits, makeUser, utcDay } from '../kit/gamification';
import {
  DailyService,
  MISSION_SET,
} from '../../src/gamification/daily.service';
import type { MissionTemplate } from '../../src/gamification/daily.service';
import { BadgeService, BadgeRule } from '../../src/gamification/badge.service';

const CONCURRENCY = 8;

describe('gamification awards under concurrency (integration)', () => {
  let t: TestApp;
  let daily: DailyService;
  let badges: BadgeService;

  beforeAll(async () => {
    t = await createTestApp();
    daily = t.app.get(DailyService);
    badges = t.app.get(BadgeService);
  });
  afterAll(() => t.close());

  it('pays a daily mission reward once when the same event lands concurrently', async () => {
    const user = await makeUser(t.prisma, { locale: 'en' });
    await daily.today('en');
    const date = new Date(`${utcDay()}T00:00:00Z`);
    // One set a day for every language.
    const missions = await t.prisma.mission.findMany({
      where: { date, lang: MISSION_SET },
    });
    expect(missions.length).toBeGreaterThan(0);
    const target = missions[0];
    const rule = target.rule as unknown as MissionTemplate['rule'];
    const ev = eventFor(rule);
    const advanced = missions.filter((m) =>
      hits(m.rule as unknown as MissionTemplate['rule'], ev),
    );
    // Start one short of the target, so every concurrent event crosses it.
    await t.prisma.missionProgress.create({
      data: {
        userId: user.id,
        missionId: target.id,
        progress: rule.target - 1,
      },
    });

    const results = await Promise.all(
      Array.from({ length: CONCURRENCY }, () => daily.record(user.id, ev)),
    );

    const after = await t.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { xp: true, coins: true },
    });
    const sum = (k: 'rewardXp' | 'rewardCoins') =>
      advanced.reduce((n, m) => n + m[k], 0);
    expect(after.xp).toBe(sum('rewardXp'));
    expect(after.coins).toBe(sum('rewardCoins'));
    const reported = results.flat().map((c) => c.slug);
    expect(reported.sort()).toEqual(advanced.map((m) => m.slug).sort());
    const rows = await t.prisma.missionProgress.findMany({
      where: { userId: user.id },
    });
    for (const m of advanced) {
      const row = rows.find((r) => r.missionId === m.id)!;
      expect(row.completedAt).not.toBeNull();
    }
  });

  it('pays badge XP once when the same user is evaluated concurrently', async () => {
    const user = await makeUser(t.prisma);
    const quiz = await t.prisma.quiz.findFirstOrThrow({
      where: { tags: { has: 'fixture:mcq-1' } },
      select: { id: true, publishedVersion: true },
    });
    const classic = await t.prisma.mode.findUniqueOrThrow({
      where: { slug: 'classic' },
    });
    await t.prisma.quizPlay.createMany({
      data: [1, 2, 3].map(() => ({
        quizId: quiz.id,
        quizVersion: quiz.publishedVersion ?? 1,
        modeId: classic.id,
        userId: user.id,
        score: 500,
        maxScore: 500,
        correct: 5,
        total: 5,
        durationMs: 20_000,
      })),
    });

    const metrics = await badges.metrics(user.id);
    const defs = await t.prisma.badgeDefinition.findMany({
      where: { isActive: true },
    });
    const expectedLevels = new Map<string, number>();
    let expectedXp = 0;
    for (const d of defs) {
      const rule = d.rule as unknown as BadgeRule;
      const level = Math.min(
        d.maxLevel,
        rule.thresholds.filter((x) => (metrics[rule.metric] ?? 0) >= x).length,
      );
      if (level > 0) expectedLevels.set(d.id, level);
      expectedXp += d.xpReward * level;
    }
    expect(expectedLevels.size).toBeGreaterThan(0);
    expect(expectedXp).toBeGreaterThan(0);

    const job = { data: { userId: user.id, reason: 'play' } } as Job<{
      userId: string;
      reason: string;
    }>;
    await Promise.all(
      Array.from({ length: CONCURRENCY }, () => badges.evaluate(job)),
    );

    const after = await t.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { xp: true },
    });
    expect(after.xp).toBe(expectedXp);
    const progress = await t.prisma.badgeProgress.findMany({
      where: { userId: user.id, level: { gt: 0 } },
    });
    expect(new Map(progress.map((p) => [p.badgeId, p.level]))).toEqual(
      expectedLevels,
    );

    // A later evaluation with nothing new pays nothing.
    await badges.evaluate(job);
    const again = await t.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { xp: true },
    });
    expect(again.xp).toBe(expectedXp);
  });
});
