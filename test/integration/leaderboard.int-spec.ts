import { randomBytes } from 'crypto';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import type { Prisma } from '@prisma/client';
import { createTestApp, TestApp } from '../kit/app';
import { makeUser } from '../kit/gamification';
import { QuizService } from '../../src/quiz/quiz.service';
import { LeagueService } from '../../src/gamification/league.service';
import { AnalyticsController } from '../../src/analytics/analytics.controller';

describe('leaderboards and ranked summaries on real Postgres (integration)', () => {
  let t: TestApp;
  let quizzes: QuizService;
  let leagues: LeagueService;
  let analytics: AnalyticsController;
  let classicId: string;
  let blitzId: string;

  beforeAll(async () => {
    t = await createTestApp();
    quizzes = t.app.get(QuizService);
    leagues = t.app.get(LeagueService);
    analytics = t.app.get(AnalyticsController);
    classicId = (
      await t.prisma.mode.findUniqueOrThrow({ where: { slug: 'classic' } })
    ).id;
    const other = await t.prisma.mode.findFirstOrThrow({
      where: { status: 'PUBLISHED', slug: { not: 'classic' } },
    });
    blitzId = other.id;
  });
  afterAll(() => t.close());

  /** A public quiz of our own, so rows from other suites never mix in; itemCount 0 keeps it out of Daily Dose. */
  async function ownQuiz(status: 'LAB' | 'DRAFT' = 'LAB') {
    const author = await makeUser(t.prisma);
    return t.prisma.quiz.create({
      data: {
        authorId: author.id,
        title: `LB ${randomBytes(4).toString('hex')}`,
        format: 'MULTIPLE_CHOICE',
        status,
        publishedVersion: 1,
        // Public quizzes always carry it; a null would sort first in "new".
        publishedAt: new Date(Date.now() - 86_400_000),
        defaultModeId: classicId,
      },
    });
  }

  describe('QuizService.leaderboard', () => {
    let quizId: string;
    const users: Record<string, { id: string }> = {};
    const base = Date.now() - 60_000;

    beforeAll(async () => {
      quizId = (await ownQuiz()).id;
      const rows: Array<[string, number, number | null, string | null]> = [
        // name, bestScore, bestTimeMs, country
        ['a', 900, 30_000, 'EG'],
        ['b', 900, 20_000, 'SA'],
        ['c', 1000, 50_000, 'EG'],
        ['d', 500, null, 'EG'],
        ['e', 900, 20_000, 'EG'],
      ];
      for (const [
        i,
        [name, bestScore, bestTimeMs, country],
      ] of rows.entries()) {
        const u = await makeUser(t.prisma, { name, country });
        users[name] = u;
        await t.prisma.leaderboardEntry.create({
          data: {
            quizId,
            modeId: classicId,
            userId: u.id,
            bestScore,
            bestTimeMs,
            country,
          },
        });
        // updatedAt breaks the b/e tie: b first.
        await t.prisma
          .$executeRaw`UPDATE "LeaderboardEntry" SET "updatedAt" = ${new Date(base + i * 1000)} WHERE "userId" = ${u.id}`;
      }
      const other = await makeUser(t.prisma, { name: 'other-mode' });
      await t.prisma.leaderboardEntry.create({
        data: {
          quizId,
          modeId: blitzId,
          userId: other.id,
          bestScore: 5000,
          bestTimeMs: 1,
          country: 'EG',
        },
      });
    });

    it('orders by score desc, then time asc, then first to set it', async () => {
      const lb = await quizzes.leaderboard(quizId, {});
      expect(lb.modeId).toBe(classicId);
      expect(lb.entries.map((e) => e.name)).toEqual(['c', 'b', 'e', 'a', 'd']);
      expect(lb.entries.map((e) => e.rank)).toEqual([1, 2, 3, 4, 5]);
      expect(lb.entries[0]).toEqual(
        expect.objectContaining({
          userId: users.c.id,
          bestScore: 1000,
          bestTimeMs: 50_000,
          country: 'EG',
        }),
      );
      expect(lb.me).toBeNull();
    });

    it('defaults to the quiz default mode and filters by modeId', async () => {
      const lb = await quizzes.leaderboard(quizId, { modeId: blitzId });
      expect(lb.entries.map((e) => e.name)).toEqual(['other-mode']);
    });

    it('limits the page', async () => {
      const lb = await quizzes.leaderboard(quizId, { limit: 2 });
      expect(lb.entries.map((e) => e.name)).toEqual(['c', 'b']);
    });

    it("country scope keeps only the caller's country", async () => {
      const lb = await quizzes.leaderboard(
        quizId,
        { scope: 'country' },
        users.a.id,
      );
      expect(lb.entries.map((e) => e.name)).toEqual(['c', 'e', 'a', 'd']);
      expect(lb.entries.every((e) => e.country === 'EG')).toBe(true);
    });

    it('my rank is my position in entries, ties broken the same way', async () => {
      const lb = await quizzes.leaderboard(quizId, {});
      for (const e of lb.entries) {
        const mine = await quizzes.leaderboard(quizId, {}, e.userId);
        expect(mine.me).toEqual({
          rank: e.rank,
          bestScore: e.bestScore,
          bestTimeMs: e.bestTimeMs,
        });
      }
      const a = await quizzes.leaderboard(quizId, {}, users.a.id);
      expect(a.me).toEqual({ rank: 4, bestScore: 900, bestTimeMs: 30_000 });
      const e = await quizzes.leaderboard(quizId, {}, users.e.id);
      expect(e.me?.rank).toBe(3);
      const d = await quizzes.leaderboard(quizId, {}, users.d.id);
      expect(d.me).toEqual({ rank: 5, bestScore: 500, bestTimeMs: null });
      const dCountry = await quizzes.leaderboard(
        quizId,
        { scope: 'country' },
        users.d.id,
      );
      expect(dCountry.me?.rank).toBe(4);
      const aCountry = await quizzes.leaderboard(
        quizId,
        { scope: 'country' },
        users.a.id,
      );
      expect(aCountry.me?.rank).toBe(3);
      const b = await quizzes.leaderboard(
        quizId,
        { scope: 'country' },
        users.b.id,
      );
      expect(b.entries.map((e) => e.name)).toEqual(['b']);
      expect(b.me?.rank).toBe(1);
    });

    it('a user with no entry gets me: null', async () => {
      const stranger = await makeUser(t.prisma);
      const lb = await quizzes.leaderboard(quizId, {}, stranger.id);
      expect(lb.me).toBeNull();
    });

    it('ties on score and time fall back to who set it first, then a stable id order', async () => {
      const tied = (await ownQuiz()).id;
      const at = new Date(base);
      const ids: string[] = [];
      for (const name of ['t1', 't2', 't3']) {
        const u = await makeUser(t.prisma, { name });
        ids.push(u.id);
        await t.prisma.leaderboardEntry.create({
          data: {
            quizId: tied,
            modeId: classicId,
            userId: u.id,
            bestScore: 100,
            bestTimeMs: null,
          },
        });
        await t.prisma
          .$executeRaw`UPDATE "LeaderboardEntry" SET "updatedAt" = ${at} WHERE "userId" = ${u.id}`;
      }
      const lb = await quizzes.leaderboard(tied, {});
      expect(lb.entries.map((e) => e.rank)).toEqual([1, 2, 3]);
      for (const e of lb.entries) {
        const mine = await quizzes.leaderboard(tied, {}, e.userId);
        expect(mine.me?.rank).toBe(e.rank);
      }
      const again = await quizzes.leaderboard(tied, {});
      expect(again.entries.map((e) => e.userId)).toEqual(
        lb.entries.map((e) => e.userId),
      );
    });

    it('the rank a play returns is the player’s place in entries', async () => {
      const quiz = await ownQuiz();
      const doc = (
        JSON.parse(
          readFileSync(
            resolve(__dirname, '../../contracts/fixtures/classic-1.json'),
            'utf8',
          ),
        ) as { doc: Prisma.InputJsonValue }
      ).doc;
      await t.prisma.quizVersion.create({
        data: { quizId: quiz.id, version: 1, doc, publishedAt: new Date() },
      });
      for (const ms of [10_000, 20_000]) {
        const u = await makeUser(t.prisma);
        await t.prisma.leaderboardEntry.create({
          data: {
            quizId: quiz.id,
            modeId: classicId,
            userId: u.id,
            bestScore: 0,
            bestTimeMs: ms,
          },
        });
      }
      const me = await makeUser(t.prisma);
      const submit = (durationMs: number) =>
        quizzes.submitPlay(me.id, quiz.id, {
          version: 1,
          modeId: 'classic',
          answers: [],
          durationMs,
        });
      const slow = await submit(30_000);
      expect(slow.score).toBe(0);
      expect(slow.rank).toBe(3);
      expect((await quizzes.leaderboard(quiz.id, {}, me.id)).me?.rank).toBe(3);
      expect((await submit(15_000)).rank).toBe(2);
      // A worse play keeps the better entry, so the place does not move.
      expect((await submit(40_000)).rank).toBe(2);
      const lb = await quizzes.leaderboard(quiz.id, {}, me.id);
      expect(lb.entries.find((e) => e.userId === me.id)?.rank).toBe(2);
      expect(lb.me).toEqual({ rank: 2, bestScore: 0, bestTimeMs: 15_000 });
    });

    it('404s a quiz that is not public', async () => {
      const draft = await ownQuiz('DRAFT');
      await expect(quizzes.leaderboard(draft.id, {})).rejects.toMatchObject({
        status: 404,
      });
    });
  });

  describe('LeagueService.getMyLeague ranking', () => {
    it('ranks a cohort by weekly XP, then join order', async () => {
      const a = await makeUser(t.prisma);
      const mA = await leagues.ensureMembership(a.id);
      expect(mA).not.toBeNull();
      // Fill a private cohort: move the membership into a fresh league so
      // members from other suites do not mix in.
      const league = await t.prisma.league.create({
        data: {
          tier: 'BRONZE',
          weekStart: mA!.league.weekStart,
          cohortIndex: 100_000 + Math.floor(Math.random() * 1_000_000),
        },
      });
      await t.prisma.leagueMembership.update({
        where: { id: mA!.id },
        data: { leagueId: league.id, weeklyXp: 50 },
      });
      const others: Array<[number, number]> = [
        [80, 0],
        [50, 1],
        [10, 2],
      ];
      const ids: string[] = [];
      for (const [xp, i] of others) {
        const u = await makeUser(t.prisma);
        ids.push(u.id);
        await t.prisma.leagueMembership.create({
          data: {
            leagueId: league.id,
            userId: u.id,
            weeklyXp: xp,
            joinedAt: new Date(Date.now() + (i + 1) * 1000),
          },
        });
      }
      const res = await leagues.getMyLeague(a.id);
      expect(res.enabled).toBe(true);
      const l = (res as any).league;
      expect(l.size).toBe(4);
      expect(l.members.map((m: any) => m.weeklyXp)).toEqual([80, 50, 50, 10]);
      // a joined before the other 50-XP member, so it ranks above it.
      expect(l.members[1].userId).toBe(a.id);
      expect(l.myRank).toBe(2);
      expect(l.members.filter((m: any) => m.isMe)).toHaveLength(1);
      expect(l.promoteCutoff).toBe(7);
      expect(l.demoteCutoff).toBe(0);
    });

    it('incrementWeeklyXp adds to the membership and ignores guests and opted-out users', async () => {
      const u = await makeUser(t.prisma);
      await leagues.incrementWeeklyXp(u.id, 30);
      await leagues.incrementWeeklyXp(u.id, 12);
      await leagues.incrementWeeklyXp(u.id, 0);
      const m = await t.prisma.leagueMembership.findFirstOrThrow({
        where: { userId: u.id },
      });
      expect(m.weeklyXp).toBe(42);

      const g = await makeUser(t.prisma, { isGuest: true });
      await leagues.incrementWeeklyXp(g.id, 30);
      const off = await makeUser(t.prisma, { leaguesEnabled: false });
      await leagues.incrementWeeklyXp(off.id, 30);
      expect(
        await t.prisma.leagueMembership.count({
          where: { userId: { in: [g.id, off.id] } },
        }),
      ).toBe(0);
      expect(await leagues.getMyLeague(off.id)).toEqual({ enabled: false });
    });

    it('concurrent first-time joins create one membership', async () => {
      const u = await makeUser(t.prisma);
      await Promise.all([1, 2, 3, 4].map(() => leagues.ensureMembership(u.id)));
      expect(
        await t.prisma.leagueMembership.count({ where: { userId: u.id } }),
      ).toBe(1);
    });
  });

  describe('admin analytics summary SQL', () => {
    it('groups events per day and name with distinct users, inside the window', async () => {
      const name = `gami_int_${randomBytes(4).toString('hex')}`;
      const old = `${name}_old`;
      const [u1, u2] = [await makeUser(t.prisma), await makeUser(t.prisma)];
      const now = new Date();
      await t.prisma.clientEvent.createMany({
        data: [
          { userId: u1.id, name, props: {}, ts: now },
          { userId: u1.id, name, props: {}, ts: now },
          { userId: u2.id, name, props: {}, ts: now },
          { userId: null, name, props: {}, ts: now },
          {
            userId: u1.id,
            name: old,
            props: {},
            ts: new Date(Date.now() - 3 * 86_400_000),
          },
        ],
      });
      const one = await analytics.summary('1');
      expect(one.days).toBe(1);
      const row = one.events.find((e) => e.name === name);
      expect(row).toEqual({
        day: now.toISOString().slice(0, 10),
        name,
        n: 4,
        users: 2,
      });
      expect(one.events.some((e) => e.name === old)).toBe(false);
      const week = await analytics.summary('7');
      expect(week.events.some((e) => e.name === old)).toBe(true);
      // Days are clamped to 1..90 and default to 7.
      expect((await analytics.summary('500')).days).toBe(90);
      expect((await analytics.summary('0')).days).toBe(7);
      expect((await analytics.summary('-3')).days).toBe(1);
      expect((await analytics.summary('abc')).days).toBe(7);
    });

    it('counts daily active players from plays', async () => {
      const quiz = await ownQuiz();
      const u = await makeUser(t.prisma);
      await t.prisma.quizPlay.createMany({
        data: [1, 2].map(() => ({
          quizId: quiz.id,
          quizVersion: 1,
          modeId: classicId,
          userId: u.id,
          score: 1,
          maxScore: 1,
          correct: 1,
          total: 1,
          durationMs: 1000,
        })),
      });
      const s = await analytics.summary('1');
      const today = new Date().toISOString().slice(0, 10);
      const row = s.dailyActivePlayers.find((d) => d.day === today);
      expect(row?.users).toBeGreaterThanOrEqual(1);
      expect(typeof row?.users).toBe('number');
    });
  });
});
