import { randomBytes } from 'crypto';
import type { Job } from 'bullmq';
import type { Prisma } from '@prisma/client';
import { createTestApp, TestApp } from '../kit/app';
import { makeUser } from '../kit/gamification';
import { mergeRules } from '../../src/mode/mode-rules';
import {
  BadgeRule,
  BadgeService,
  Metrics,
} from '../../src/gamification/badge.service';

const hex = () => randomBytes(4).toString('hex');

/** Keys BadgeService.metrics always returns; the rest are prefixed per value. */
const FIXED_KEYS = [
  'plays_total',
  'plays_finished',
  'perfect_plays',
  'fast_perfect_plays',
  'distinct_quizzes',
  'formats_played',
  'categories_played',
  'quizzes_published',
  'matches_played',
  'matches_won',
  'showdown_wins',
  'showdown_played',
  'live5_played',
  'team_matches',
  'bingo_wins',
  'streak_current',
  'streak_best',
  'xp',
  'early_adopter',
  'friends',
  'comments',
  'favorites_received',
  'comments_received',
  'plays_received',
  'picks_received',
  'featured_received',
  'collaborations',
  'modes_published',
  'playlists_created',
  'ratings_given',
  'favorites_given',
  'missions_completed',
  'rooms_hosted',
  'disputes_accepted',
  'days_played',
  'weekend_plays',
  'night_owl_plays',
  'early_bird_plays',
  'ramadan_plays',
  'eid_fitr_plays',
  'eid_adha_plays',
  'eid_plays',
];
const PREFIXES = [
  'plays_format:',
  'plays_category:',
  'plays_lang:',
  'plays_mode:',
  'plays_context:',
  'date:',
  'hijri:',
];

describe('badge metric SQL on real Postgres (integration)', () => {
  let t: TestApp;
  let badges: BadgeService;
  let u: { id: string };
  let m: Metrics;
  let classic: { id: string; slug: string | null };
  let other: { id: string; slug: string | null };

  beforeAll(async () => {
    t = await createTestApp();
    badges = t.app.get(BadgeService);
    const p = t.prisma;
    classic = await p.mode.findUniqueOrThrow({ where: { slug: 'classic' } });
    other = await p.mode.findFirstOrThrow({
      where: { status: 'PUBLISHED', slug: { notIn: ['classic'], not: null } },
    });
    const geo = await p.category.findUniqueOrThrow({
      where: { slug: 'geography' },
    });
    const sports = await p.category.findUniqueOrThrow({
      where: { slug: 'sports' },
    });

    u = await makeUser(p);
    const [a, b, c] = [await makeUser(p), await makeUser(p), await makeUser(p)];
    await p.user.update({ where: { id: u.id }, data: { xp: 1234 } });

    const quiz = (data: Partial<Prisma.QuizUncheckedCreateInput>) =>
      p.quiz.create({
        data: {
          authorId: u.id,
          title: `BM ${hex()}`,
          format: 'MULTIPLE_CHOICE',
          status: 'LAB',
          publishedVersion: 1,
          ...data,
        },
      });
    const q1 = await quiz({
      categoryId: geo.id,
      lang: 'ar-EG',
      publishedAt: new Date(),
      plays: 7,
    });
    const q2 = await quiz({
      authorId: a.id,
      format: 'MAP',
      categoryId: sports.id,
      lang: 'en',
      status: 'FEATURED',
      publishedAt: new Date(),
    });
    // Authored but not counted as published: draft, removed, never published.
    await quiz({ status: 'DRAFT', publishedAt: new Date(), plays: 3 });
    await quiz({ status: 'REMOVED', publishedAt: new Date() });
    await quiz({ status: 'LAB' });

    // Times are UTC; the comments give Africa/Cairo local time and the Hijri day.
    const play = (
      quizId: string,
      modeId: string,
      at: string,
      x: Partial<Prisma.QuizPlayUncheckedCreateInput>,
    ) => ({
      quizId,
      quizVersion: 1,
      modeId,
      userId: u.id,
      score: 100,
      maxScore: 500,
      correct: 1,
      total: 5,
      durationMs: 60_000,
      createdAt: new Date(at),
      ...x,
    });
    await p.quizPlay.createMany({
      data: [
        // Sat 12:00, 1 Ramadan 1446: perfect and under a minute.
        play(q1.id, classic.id, '2025-03-01T10:00:00Z', {
          correct: 5,
          durationMs: 30_000,
        }),
        // Sun 03:00, 1 Shawwal (Eid al-Fitr): perfect, slow, Daily Dose.
        play(q1.id, classic.id, '2025-03-30T01:00:00Z', {
          correct: 5,
          durationMs: 90_000,
          context: 'DAILY',
        }),
        // Fri 06:30 (summer time), 10 Dhu al-Hijjah (Eid al-Adha): unfinished.
        play(q2.id, other.id, '2025-06-06T03:30:00Z', {
          correct: 2,
          finished: false,
        }),
        // Sat 23:30, still 1 Ramadan locally.
        play(q2.id, classic.id, '2025-03-01T21:30:00Z', { correct: 3 }),
        // Sun 00:30, 2 Ramadan locally though still Saturday in UTC; no items.
        play(q1.id, other.id, '2025-03-01T22:30:00Z', {
          correct: 0,
          total: 0,
          context: 'PACK',
        }),
      ],
    });

    const match = async (
      kind: 'ROOM' | 'SHOWDOWN' | 'LIVE5',
      status: 'FINISHED' | 'RUNNING',
      rank: number,
      rules: Record<string, unknown> = {},
    ) => {
      const mt = await p.match.create({
        data: {
          quizId: q1.id,
          quizVersion: 1,
          modeId: classic.id,
          kind,
          status,
          rules: rules as Prisma.InputJsonValue,
          itemOrder: [],
        },
      });
      await p.matchPlayer.create({
        data: { matchId: mt.id, userId: u.id, finalRank: rank },
      });
    };
    await match('ROOM', 'FINISHED', 1, { team: { enabled: true } });
    await match('SHOWDOWN', 'FINISHED', 1);
    await match('SHOWDOWN', 'FINISHED', 2);
    await match('LIVE5', 'FINISHED', 1, { bingo: { enabled: true } });
    await match('ROOM', 'RUNNING', 1, { team: { enabled: true } });

    await p.userStreak.create({
      data: { userId: u.id, currentStreak: 4, longestStreak: 9 },
    });
    await p.friendship.createMany({
      data: [
        { requesterId: u.id, addresseeId: a.id, status: 'ACCEPTED' },
        { requesterId: b.id, addresseeId: u.id, status: 'ACCEPTED' },
        { requesterId: u.id, addresseeId: c.id, status: 'PENDING' },
      ],
    });
    await p.comment.createMany({
      data: [
        { quizId: q2.id, userId: u.id, body: 'x' },
        { quizId: q2.id, userId: u.id, body: 'x' },
        { quizId: q1.id, userId: u.id, body: 'own quiz' },
        { quizId: q2.id, userId: u.id, body: 'gone', deletedAt: new Date() },
        { quizId: q1.id, userId: a.id, body: 'x' },
        { quizId: q1.id, userId: a.id, body: 'x' },
        { quizId: q1.id, userId: b.id, body: 'gone', deletedAt: new Date() },
      ],
    });
    await p.favorite.createMany({
      data: [
        { quizId: q1.id, userId: a.id },
        { quizId: q1.id, userId: b.id },
        { quizId: q2.id, userId: u.id },
      ],
    });
    await p.rating.create({ data: { quizId: q2.id, userId: u.id, stars: 5 } });
    await p.pick.createMany({
      data: [
        { quizId: q1.id, type: 'CURATOR', byUserId: a.id },
        { quizId: q1.id, type: 'FEATURED', byUserId: a.id },
        { quizId: q2.id, type: 'FEATURED', byUserId: a.id },
      ],
    });
    await p.quizCollaborator.create({ data: { quizId: q2.id, userId: u.id } });
    // Full default rules: the rows share the e2e database, where GET /modes is schema-checked.
    const rules = mergeRules({}) as unknown as Prisma.InputJsonValue;
    await p.mode.createMany({
      data: [
        { authorId: u.id, name: `M ${hex()}`, rules, status: 'PUBLISHED' },
        { authorId: u.id, name: `M ${hex()}`, rules, status: 'DRAFT' },
      ],
    });
    await p.playlist.create({ data: { authorId: u.id, title: 'mine' } });
    const date = new Date('2001-01-01T00:00:00Z');
    const missions = await Promise.all(
      [1, 2, 3].map(() =>
        p.mission.create({
          data: {
            date,
            lang: 'en',
            slug: `bm-${hex()}`,
            titleAr: 'x',
            titleEn: 'x',
            rule: { metric: 'plays', target: 1 },
          },
        }),
      ),
    );
    await p.missionProgress.createMany({
      data: missions.map((ms, i) => ({
        userId: u.id,
        missionId: ms.id,
        progress: 1,
        completedAt: i < 2 ? new Date() : null,
      })),
    });
    await p.room.create({
      data: { code: `BM${hex()}`, hostUserId: u.id, settings: {} },
    });
    await p.auditLog.createMany({
      data: [
        { userId: u.id, action: 'quiz.alias_added' },
        { userId: u.id, action: 'quiz.alias_added' },
        { userId: u.id, action: 'quiz.published' },
      ],
    });

    m = await badges.metrics(u.id);
  });
  afterAll(() => t.close());

  it('counts plays, perfection and variety', () => {
    expect(m).toEqual(
      expect.objectContaining({
        plays_total: 5,
        plays_finished: 4,
        perfect_plays: 2,
        fast_perfect_plays: 1,
        distinct_quizzes: 2,
        formats_played: 2,
        categories_played: 2,
        'plays_format:MULTIPLE_CHOICE': 3,
        'plays_format:MAP': 2,
        'plays_category:geography': 3,
        'plays_category:sports': 2,
        'plays_lang:ar-EG': 3,
        'plays_lang:en': 2,
        'plays_context:SOLO': 3,
        'plays_context:DAILY': 1,
        'plays_context:PACK': 1,
      }),
    );
    expect(m['plays_mode:classic']).toBe(3);
    expect(m[`plays_mode:${other.slug}`]).toBe(2);
  });

  it('counts matches by kind, rank, team and bingo rules (finished only)', () => {
    expect(m).toEqual(
      expect.objectContaining({
        matches_played: 4,
        matches_won: 3,
        showdown_wins: 1,
        showdown_played: 2,
        live5_played: 1,
        team_matches: 1,
        bingo_wins: 1,
      }),
    );
  });

  it('counts creator, social and account facts', () => {
    expect(m).toEqual(
      expect.objectContaining({
        quizzes_published: 1,
        plays_received: 10,
        favorites_received: 2,
        comments_received: 2,
        picks_received: 2,
        featured_received: 1,
        collaborations: 1,
        modes_published: 1,
        playlists_created: 1,
        friends: 2,
        comments: 3,
        ratings_given: 1,
        favorites_given: 1,
        missions_completed: 2,
        rooms_hosted: 1,
        disputes_accepted: 2,
        streak_current: 4,
        streak_best: 9,
        xp: 1234,
        early_adopter: 1,
      }),
    );
  });

  it('buckets play days in Africa/Cairo, with weekend, night and early-bird habits', () => {
    expect(m.days_played).toBe(4);
    expect(m.weekend_plays).toBe(3);
    expect(m.night_owl_plays).toBe(2);
    expect(m.early_bird_plays).toBe(1);
    for (const d of ['03-01', '03-02', '03-30', '06-06'])
      expect(m[`date:${d}`]).toBe(1);
    expect(Object.keys(m).filter((k) => k.startsWith('date:'))).toHaveLength(4);
  });

  it('maps play days to the Umm al-Qura calendar for Ramadan and Eid badges', () => {
    for (const h of ['09-01', '09-02', '10-01', '12-10'])
      expect(m[`hijri:${h}`]).toBe(1);
    expect(m.ramadan_plays).toBe(3);
    expect(m.eid_fitr_plays).toBe(1);
    expect(m.eid_adha_plays).toBe(1);
    expect(m.eid_plays).toBe(2);
  });

  it('returns zeros for an empty account and no early-adopter after launch', async () => {
    const late = await makeUser(t.prisma, {
      createdAt: new Date('2027-05-01T00:00:00Z'),
    });
    const z = await badges.metrics(late.id);
    for (const k of FIXED_KEYS) expect(z[k]).toBe(0);
    expect(Object.keys(z).sort()).toEqual([...FIXED_KEYS].sort());
  });

  it('every seeded badge reads a metric the service produces', async () => {
    const defs = await t.prisma.badgeDefinition.findMany({
      where: { isActive: true },
    });
    expect(defs.length).toBeGreaterThanOrEqual(120);
    const unknown = defs
      .map((d) => (d.rule as unknown as BadgeRule).metric)
      .filter(
        (metric) =>
          !FIXED_KEYS.includes(metric) &&
          !PREFIXES.some((p) => metric.startsWith(p)),
      );
    expect(unknown).toEqual([]);
    for (const d of defs) {
      const rule = d.rule as unknown as BadgeRule;
      expect(rule.thresholds.length).toBeGreaterThan(0);
      expect([...rule.thresholds].sort((x, y) => x - y)).toEqual(
        rule.thresholds,
      );
    }
  });

  it('evaluate writes the levels the metrics earn and pays their XP', async () => {
    const defs = await t.prisma.badgeDefinition.findMany({
      where: { isActive: true },
    });
    const job = { data: { userId: u.id, reason: 'play' } } as Job<{
      userId: string;
      reason: string;
    }>;
    await badges.evaluate(job);
    const rows = await t.prisma.badgeProgress.findMany({
      where: { userId: u.id },
    });
    const byId = new Map(rows.map((r) => [r.badgeId, r]));
    let xp = 0;
    for (const d of defs) {
      const rule = d.rule as unknown as BadgeRule;
      const value = m[rule.metric] ?? 0;
      const level = Math.min(
        d.maxLevel,
        rule.thresholds.filter((x) => value >= x).length,
      );
      const row = byId.get(d.id);
      expect(row?.level ?? 0).toBe(level);
      expect((row?.progress as { value?: number })?.value).toBe(value);
      if (level > 0) expect(row?.unlockedAt).toBeInstanceOf(Date);
      xp += d.xpReward * level;
    }
    const user = await t.prisma.user.findUniqueOrThrow({
      where: { id: u.id },
    });
    expect(user.xp).toBe(1234 + xp);
    const slugLevel = (slug: string) =>
      byId.get(defs.find((d) => d.slug === slug)!.id)?.level;
    expect(slugLevel('first-play')).toBe(1);
    expect(slugLevel('perfect')).toBe(1);
  });
});
