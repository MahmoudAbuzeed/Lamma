import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, guest, setFlags, signUp } from '../kit/actors';
import {
  eventually,
  fixtureQuiz,
  loadFixture,
  perfectAnswers,
} from '../kit/gamification';
import { expectCategoryRef } from '../kit/content';
import { levelForXp, levelInfo } from '../../src/gamification/level';

export const COVERS = [
  'GET /me/progress',
  'GET /me/streak',
  'GET /me/badges',
  'GET /leagues/me',
  'POST /leagues/preference',
  'GET /daily',
];

type Json = Record<string, any>;

/** The XP a finished play credited: its own plus the missions it completed. */
const xpGained = (play: Json): number =>
  play.progress.missions.reduce(
    (sum: number, m: Json) => sum + m.rewardXp,
    play.xpAwarded,
  );

describe('gamification (e2e)', () => {
  let t: TestApp;
  let me: Actor;

  beforeAll(async () => {
    t = await createTestApp();
    me = await signUp(t);
  });
  afterAll(() => t.close());
  // One actor drives most of the file; keep the 10/s per-user limit out of the way.
  beforeEach(() => resetThrottles(t));

  // One evaluation raises badges one at a time, in no fixed order.
  const unlockedAfterPlay = async () => {
    const res = await client(t, me).get('/me/badges');
    const level = (slug: string) =>
      (res.body as Json[]).find((b) => b.slug === slug)?.level as number;
    return level('first-play') > 0 && level('perfect') > 0;
  };

  describe('auth', () => {
    it.each([
      ['get', '/me/progress'],
      ['get', '/me/streak'],
      ['get', '/me/badges'],
      ['get', '/leagues/me'],
      ['post', '/leagues/preference'],
    ] as const)('%s %s without a token is 401', async (method, path) => {
      const res = await client(t)[method](path);
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('UNAUTHORIZED');
    });
  });

  it('a new account starts empty', async () => {
    const fresh = await signUp(t);
    const c = client(t, fresh);
    const progress = await c.get('/me/progress');
    expect(progress.status).toBe(200);
    expect(progress.body).toEqual(
      expect.objectContaining({
        xp: 0,
        level: 1,
        xpIntoLevel: 0,
        xpForNextLevel: 50,
        coins: 0,
        badges: [],
        badgeCount: 0,
        streak: {
          currentStreak: 0,
          longestStreak: 0,
          playedToday: false,
          freezesAvailable: 1,
          atRisk: false,
        },
      }),
    );
    expect(progress.body.badgeTotal).toBeGreaterThanOrEqual(120);
    expect(progress.body.league.enabled).toBe(true);
    expect(progress.body.league.league.tier).toBe('BRONZE');
  });

  describe('end-to-end flow: play, streak, badges, progress, daily, league', () => {
    let before: Json;
    let play: Json;

    beforeAll(async () => {
      before = (await client(t, me).get('/me/progress')).body;
      const q = await fixtureQuiz(t.prisma, 'mcq-1');
      const res = await client(t, me).post(`/quizzes/${q.id}/plays`, {
        version: q.publishedVersion,
        modeId: 'classic',
        durationMs: 12000,
        answers: perfectAnswers(loadFixture('mcq-1').doc),
      });
      expect(res.status).toBe(201);
      play = res.body;
    });

    it('play returns progress (streak, missions, level)', () => {
      expect(Object.keys(play.progress).sort()).toEqual(
        ['level', 'missions', 'streak'].sort(),
      );
      expect(play.progress.streak.currentStreak).toBeGreaterThanOrEqual(1);
      expect(play.progress.streak.isNewDay).toBe(true);
      expect(Array.isArray(play.progress.missions)).toBe(true);
      expect(play.xpAwarded).toBeGreaterThan(0);
      expect(play.progress.level).toEqual({
        ...levelInfo(before.xp + xpGained(play)),
        previousLevel: before.level,
      });
      expect(play.progress.level.level).toBeGreaterThanOrEqual(
        play.progress.level.previousLevel,
      );
    });

    it('streak endpoint', async () => {
      const res = await client(t, me).get('/me/streak');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        currentStreak: 1,
        longestStreak: 1,
        playedToday: true,
        freezesAvailable: 1,
        atRisk: false,
      });
    });

    it('badge catalogue has at least 120 definitions, and badges unlock after play', async () => {
      await eventually(unlockedAfterPlay);
      const res = await client(t, me).get('/me/badges');
      expect(res.status).toBe(200);
      const badges = res.body as Json[];
      expect(badges.length).toBeGreaterThanOrEqual(120);
      const firstPlay = badges.find((b) => b.slug === 'first-play')!;
      const perfect = badges.find((b) => b.slug === 'perfect')!;
      expect(firstPlay.level).toBe(1);
      expect(perfect.level).toBeGreaterThanOrEqual(1);
      expect(firstPlay).toEqual({
        slug: 'first-play',
        name: expect.any(String),
        description: expect.any(String),
        nameAr: expect.any(String),
        nameEn: 'First Steps',
        descriptionAr: expect.any(String),
        descriptionEn: expect.any(String),
        icon: expect.any(String),
        category: 'PLAY',
        maxLevel: 1,
        level: 1,
        value: 1,
        nextThreshold: null,
        unlockedAt: expect.any(String),
      });
      // Locale ar-EG by default: names are the Arabic ones.
      expect(firstPlay.name).toBe(firstPlay.nameAr);
    });

    it('progress summary', async () => {
      await eventually(unlockedAfterPlay);
      const res = await client(t, me).get('/me/progress');
      expect(res.status).toBe(200);
      const p = res.body;
      expect(p.xp).toBeGreaterThan(before.xp);
      expect(p.level).toBe(levelForXp(p.xp));
      expect({
        level: p.level,
        xpIntoLevel: p.xpIntoLevel,
        xpForNextLevel: p.xpForNextLevel,
      }).toEqual(levelInfo(p.xp));
      expect(p.level).toBeGreaterThanOrEqual(play.progress.level.level);
      expect(p.badgeCount).toBeGreaterThanOrEqual(2);
      expect(p.badges.every((b: Json) => b.level > 0)).toBe(true);
      expect(p.league.enabled).toBe(true);
      expect(p.league.league.tier).toBe('BRONZE');
      expect(p.streak.playedToday).toBe(true);
    });

    it('daily dose today, and a Daily play is recorded', async () => {
      // The day's pick is random among the featured quizzes, and other suites
      // feature quizzes of their own in the shared database: set it to a
      // golden fixture so the play below can be answered perfectly.
      const pinned = await fixtureQuiz(t.prisma, 'classic-1');
      const classic = await t.prisma.mode.findUniqueOrThrow({
        where: { slug: 'classic' },
        select: { id: true },
      });
      const date = new Date(
        `${new Date().toISOString().slice(0, 10)}T00:00:00Z`,
      );
      await t.prisma.dailyDose.upsert({
        where: { date_lang: { date, lang: 'ar-EG' } },
        update: { quizId: pinned.id, modeId: classic.id },
        create: {
          date,
          lang: 'ar-EG',
          quizId: pinned.id,
          modeId: classic.id,
        },
      });

      const daily = await client(t, me).get('/daily');
      expect(daily.status).toBe(200);
      const d = daily.body;
      expect(d.quiz).toEqual(
        expect.objectContaining({
          id: expect.any(String),
          title: expect.any(String),
          lang: 'ar-EG',
        }),
      );
      expect(Object.keys(d.quiz).sort()).toEqual(
        [
          'author',
          'category',
          'categoryId',
          'coverMediaId',
          'difficulty',
          'drawCount',
          'estimatedSeconds',
          'format',
          'id',
          'isPremium',
          'itemCount',
          'lang',
          'plays',
          'title',
        ].sort(),
      );
      expectCategoryRef(d.quiz);
      expect(d.missions).toHaveLength(3);
      expect(d.date).toBe(new Date().toISOString().slice(0, 10));
      expect(d.lang).toBe('ar-EG');
      expect(d.played).toBeNull();
      for (const m of d.missions)
        expect(m).toEqual(
          expect.objectContaining({
            id: expect.any(String),
            slug: expect.any(String),
            title: m.titleAr,
            rule: expect.objectContaining({ metric: expect.any(String) }),
            rewardXp: expect.any(Number),
            rewardCoins: expect.any(Number),
            progress: expect.any(Number),
          }),
        );

      expect(d.quiz.id).toBe(pinned.id);
      expect(d.modeId).toBe(classic.id);
      const answers = perfectAnswers(loadFixture('classic-1').doc, 1200);
      const dp = await client(t, me).post(`/quizzes/${d.quiz.id}/plays`, {
        version: pinned.publishedVersion,
        modeId: d.modeId,
        durationMs: 15000,
        context: 'DAILY',
        answers,
      });
      expect(dp.status).toBe(201);

      const after = (await client(t, me).get('/daily')).body;
      expect(after.played).toEqual({
        score: dp.body.score,
        correct: expect.any(Number),
        total: expect.any(Number),
      });
      // Missions are a random 3 of 7: check the ones two perfect plays must move.
      const byMetric = (metric: string) =>
        after.missions.find((m: Json) => m.rule.metric === metric);
      if (byMetric('plays')) expect(byMetric('plays').progress).toBe(2);
      if (byMetric('perfect'))
        expect(byMetric('perfect').completedAt).not.toBeNull();
      for (const m of after.missions)
        if (
          ['live_matches', 'showdown_wins', 'comments'].includes(m.rule.metric)
        )
          expect(m.progress).toBe(0);

      // Another language: the same missions with the same progress, and the
      // Daily Dose already played today.
      const en = (await client(t, me).get('/daily?lang=en')).body;
      expect(en.lang).toBe('en');
      expect(en.missions.map((m: Json) => [m.id, m.progress])).toEqual(
        after.missions.map((m: Json) => [m.id, m.progress]),
      );
      expect(en.played).toEqual(after.played);
      // A second Daily play that day is an ordinary one.
      const again = await client(t, me).post(`/quizzes/${d.quiz.id}/plays`, {
        version: pinned.publishedVersion,
        modeId: d.modeId,
        durationMs: 15000,
        context: 'DAILY',
        answers,
      });
      expect(again.status).toBe(201);
      const row = await t.prisma.quizPlay.findUniqueOrThrow({
        where: { id: again.body.playId },
        select: { context: true },
      });
      expect(row.context).toBe('SOLO');
    });

    it('league membership with weekly xp', async () => {
      const res = await client(t, me).get('/leagues/me');
      expect(res.status).toBe(200);
      expect(res.body.enabled).toBe(true);
      const l = res.body.league;
      expect(l).toEqual(
        expect.objectContaining({
          tier: 'BRONZE',
          weekStart: expect.any(String),
          size: l.members.length,
          promoteCutoff: 7,
          demoteCutoff: Math.max(0, l.members.length - 5),
          myRank: expect.any(Number),
        }),
      );
      const mine = l.members.find((m: Json) => m.isMe);
      expect(mine.weeklyXp).toBeGreaterThan(0);
      expect(mine.rank).toBe(l.myRank);
      expect(mine).toEqual(
        expect.objectContaining({ userId: me.id, name: me.name }),
      );
      expect(new Date(l.weekStart).getUTCDay()).toBe(1);
    });
  });

  describe('GET /daily', () => {
    it('works anonymously, with missions at zero', async () => {
      const res = await client(t).get('/daily');
      expect(res.status).toBe(200);
      expect(res.body.played).toBeNull();
      expect(res.body.missions).toHaveLength(3);
      expect(
        res.body.missions.every(
          (m: Json) => m.progress === 0 && m.completedAt === null,
        ),
      ).toBe(true);
    });

    it('?lang= picks the content language, Accept-Language the titles', async () => {
      const res = await client(t)
        .get('/daily?lang=en')
        .set('Accept-Language', 'en');
      expect(res.status).toBe(200);
      expect(res.body.lang).toBe('en');
      for (const m of res.body.missions) expect(m.title).toBe(m.titleEn);
      if (res.body.quiz) {
        expect(res.body.quiz.lang).toBe('en');
        expectCategoryRef(res.body.quiz);
      }
    });
  });

  describe('player level', () => {
    const playMcq = async (who: Actor, finished = true) => {
      const q = await fixtureQuiz(t.prisma, 'mcq-1');
      const res = await client(t, who).post(`/quizzes/${q.id}/plays`, {
        version: q.publishedVersion,
        modeId: 'classic',
        durationMs: 12000,
        finished,
        answers: perfectAnswers(loadFixture('mcq-1').doc),
      });
      expect(res.status).toBe(201);
      return res.body as Json;
    };
    const setXp = (who: Actor, xp: number) =>
      t.prisma.user.update({ where: { id: who.id }, data: { xp } });

    it('a play that crosses a boundary reports the level-up, and the summary agrees', async () => {
      const u = await signUp(t);
      await setXp(u, 49);
      const play = await playMcq(u);
      expect(play.xpAwarded).toBeGreaterThan(0);
      expect(play.progress.level).toEqual({
        ...levelInfo(49 + xpGained(play)),
        previousLevel: 1,
      });
      expect(play.progress.level.level).toBeGreaterThanOrEqual(2);
      const p = (await client(t, u).get('/me/progress')).body;
      expect(p.xp).toBeGreaterThanOrEqual(49 + xpGained(play));
      expect(p.level).toBe(levelForXp(p.xp));
      expect(p.level).toBeGreaterThanOrEqual(play.progress.level.level);
    });

    it('a play inside a level keeps previousLevel equal to level', async () => {
      const u = await signUp(t);
      await setXp(u, 100_000);
      const play = await playMcq(u);
      const at = levelForXp(100_000);
      expect(play.progress.level.level).toBe(at);
      expect(play.progress.level.previousLevel).toBe(at);
      expect(play.progress.level.xpIntoLevel).toBeLessThan(
        play.progress.level.xpForNextLevel,
      );
    });

    it('guests get a level too; an unfinished play has no progress block', async () => {
      const g = await guest(t);
      const play = await playMcq(g);
      expect(play.progress.level).toEqual({
        ...levelInfo(xpGained(play)),
        previousLevel: 1,
      });
      const u = await signUp(t);
      const abandoned = await playMcq(u, false);
      expect(abandoned.progress).toBeNull();
      const p = (await client(t, u).get('/me/progress')).body;
      expect(p.xp).toBe(abandoned.xpAwarded);
      expect(p.level).toBe(levelForXp(p.xp));
    });
  });

  it('GET /me/badges names follow the user locale', async () => {
    const en = await signUp(t, { locale: 'en' });
    const res = await client(t, en).get('/me/badges');
    expect(res.status).toBe(200);
    const first = (res.body as Json[]).find((b) => b.slug === 'first-play')!;
    expect(first.name).toBe('First Steps');
    expect(first.level).toBe(0);
    expect(first.nextThreshold).toBe(1);
    expect(first.unlockedAt).toBeNull();
  });

  describe('POST /leagues/preference', () => {
    it('opting out hides the league; opting back in restores it', async () => {
      const u = await signUp(t);
      const c = client(t, u);
      const off = await c.post('/leagues/preference', { enabled: false });
      expect(off.status).toBe(201);
      expect(off.body).toEqual({ enabled: false });
      expect((await c.get('/leagues/me')).body).toEqual({ enabled: false });
      expect((await c.get('/me/progress')).body.league).toEqual({
        enabled: false,
      });

      const on = await c.post('/leagues/preference', { enabled: true });
      expect(on.body).toEqual({ enabled: true });
      expect((await c.get('/leagues/me')).body.enabled).toBe(true);
    });

    it('an empty body means enabled', async () => {
      const u = await signUp(t);
      const c = client(t, u);
      await c.post('/leagues/preference', { enabled: false });
      const res = await c.post('/leagues/preference', {});
      expect(res.body).toEqual({ enabled: true });
      expect(
        (
          await t.prisma.user.findUniqueOrThrow({
            where: { id: u.id },
            select: { leaguesEnabled: true },
          })
        ).leaguesEnabled,
      ).toBe(true);
    });

    it('400 for an unknown field or a non-boolean', async () => {
      const c = client(t, me);
      const unknown = await c.post('/leagues/preference', {
        enabled: true,
        extra: 1,
      });
      expect(unknown.status).toBe(400);
      expect(unknown.body.code).toBe('VALIDATION');
      const bad = await c.post('/leagues/preference', { enabled: 'no' });
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe('VALIDATION');
    });
  });

  it('guests have no league', async () => {
    const g = await guest(t);
    const res = await client(t, g).get('/leagues/me');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ enabled: false });
  });

  describe('flags leagues, badges and daily_dose off', () => {
    let restore: () => Promise<void>;
    beforeAll(async () => {
      const admin = await asAdmin(t);
      restore = await setFlags(t, admin, {
        leagues: false,
        badges: false,
        daily_dose: false,
      });
    });
    afterAll(() => restore());

    it('are published to clients as off', async () => {
      const res = await client(t).get('/feature-flags');
      const flags = new Map(
        (res.body as Json[]).map((f) => [f.key, f.enabled]),
      );
      expect(flags.get('leagues')).toBe(false);
      expect(flags.get('badges')).toBe(false);
      expect(flags.get('daily_dose')).toBe(false);
    });

    it.each(['/leagues/me', '/me/badges', '/daily'])(
      'GET %s is 403 FEATURE_UNAVAILABLE',
      async (path) => {
        const res = await client(t, me).get(path);
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('FEATURE_UNAVAILABLE');
      },
    );

    it('POST /leagues/preference is 403 FEATURE_UNAVAILABLE', async () => {
      const res = await client(t, me).post('/leagues/preference', {
        enabled: false,
      });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FEATURE_UNAVAILABLE');
    });

    it.each(['/me/progress', '/me/streak'])(
      'GET %s still answers 200',
      async (path) => {
        const res = await client(t, me).get(path);
        expect(res.status).toBe(200);
      },
    );

    it('admins keep access for preview', async () => {
      const admin = await asAdmin(t);
      for (const path of ['/leagues/me', '/me/badges', '/daily'])
        expect((await client(t, admin).get(path)).status).toBe(200);
    });
  });
});
