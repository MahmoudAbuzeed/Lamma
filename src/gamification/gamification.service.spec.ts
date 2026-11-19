import { makePrisma, makeRealtime, PrismaMock } from '../../test/kit/mocks';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { MatchEngine } from '../match/match.engine';
import { GamificationService, PlayEvent } from './gamification.service';
import { StreakService } from './streak.service';
import { LeagueService } from './league.service';
import { BadgeService } from './badge.service';
import { DailyService } from './daily.service';

type FinishHook = (
  matchId: string,
  results: Array<{ userId: string; xp: number; rank: number }>,
) => Promise<void>;

const STREAK = {
  currentStreak: 2,
  longestStreak: 5,
  isNewDay: true,
  freezeApplied: false,
  freezesAvailable: 1,
};

function play(over: Partial<PlayEvent> = {}): PlayEvent {
  return {
    quizId: 'q1',
    score: 400,
    maxScore: 500,
    correct: 4,
    total: 5,
    finished: true,
    xp: 8,
    context: 'SOLO',
    ...over,
  };
}

describe('GamificationService', () => {
  let prisma: PrismaMock;
  let realtime: ReturnType<typeof makeRealtime>;
  let streaks: { tick: jest.Mock; get: jest.Mock };
  let leagues: { incrementWeeklyXp: jest.Mock; getMyLeague: jest.Mock };
  let badges: { enqueue: jest.Mock; list: jest.Mock };
  let daily: { record: jest.Mock };
  let onFinish: FinishHook;
  let svc: GamificationService;

  beforeEach(() => {
    prisma = makePrisma();
    realtime = makeRealtime();
    streaks = {
      tick: jest.fn().mockResolvedValue(STREAK),
      get: jest.fn().mockResolvedValue({ currentStreak: 2 }),
    };
    leagues = {
      incrementWeeklyXp: jest.fn().mockResolvedValue(undefined),
      getMyLeague: jest.fn().mockResolvedValue({ enabled: false }),
    };
    badges = {
      enqueue: jest.fn().mockResolvedValue(undefined),
      list: jest.fn().mockResolvedValue([]),
    };
    daily = { record: jest.fn().mockResolvedValue([]) };
    const engine = {
      onFinish: jest.fn((fn: FinishHook) => {
        onFinish = fn;
      }),
    };
    svc = new GamificationService(
      prisma as unknown as PrismaService,
      realtime as unknown as RealtimeService,
      streaks as unknown as StreakService,
      leagues as unknown as LeagueService,
      badges as unknown as BadgeService,
      daily as unknown as DailyService,
      engine as unknown as MatchEngine,
    );
    expect(engine.onFinish).toHaveBeenCalledTimes(1);
  });

  describe('onPlay', () => {
    beforeEach(() => {
      prisma.quiz.findUnique.mockResolvedValue({
        lang: 'en',
        category: { slug: 'geography' },
      });
    });

    it('ignores an unfinished play', async () => {
      expect(
        await svc.onPlay('u1', false, play({ finished: false })),
      ).toBeNull();
      expect(streaks.tick).not.toHaveBeenCalled();
    });

    it('ticks the streak, adds league XP, records the mission event and queues badges', async () => {
      const missions = [{ slug: 'geo-2', rewardXp: 50, rewardCoins: 10 }];
      daily.record.mockResolvedValue(missions);
      prisma.user.findUnique.mockResolvedValue({ xp: 158 });
      const r = await svc.onPlay('u1', false, play());
      // 158 XP now; the play gave 8 and the mission 50, so it started at 100.
      expect(r).toEqual({
        streak: STREAK,
        missions,
        level: {
          level: 3,
          xpIntoLevel: 8,
          xpForNextLevel: 150,
          previousLevel: 2,
        },
      });
      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { id: 'u1' },
        select: { xp: true },
      });
      expect(streaks.tick).toHaveBeenCalledWith('u1');
      expect(leagues.incrementWeeklyXp).toHaveBeenCalledWith('u1', 8);
      expect(daily.record).toHaveBeenCalledWith('u1', {
        kind: 'play',
        perfect: false,
        categorySlug: 'geography',
      });
      expect(badges.enqueue).toHaveBeenCalledWith('u1', 'play');
    });

    it('flags a perfect play', async () => {
      await svc.onPlay('u1', false, play({ correct: 5 }));
      expect(daily.record.mock.calls[0][1].perfect).toBe(true);
    });

    it('a play with no items is never perfect; a quiz without category passes null', async () => {
      prisma.quiz.findUnique.mockResolvedValue({ lang: 'en', category: null });
      await svc.onPlay('u1', false, play({ correct: 0, total: 0 }));
      expect(daily.record.mock.calls[0][1]).toEqual({
        kind: 'play',
        perfect: false,
        categorySlug: null,
      });
    });

    it('guests keep streaks and missions but get no league XP or badges', async () => {
      prisma.user.findUnique.mockResolvedValue({ xp: 8 });
      const r = await svc.onPlay('g1', true, play());
      expect(streaks.tick).toHaveBeenCalledWith('g1');
      expect(daily.record).toHaveBeenCalled();
      expect(leagues.incrementWeeklyXp).not.toHaveBeenCalled();
      expect(badges.enqueue).not.toHaveBeenCalled();
      expect(r?.level).toEqual({
        level: 1,
        xpIntoLevel: 8,
        xpForNextLevel: 50,
        previousLevel: 1,
      });
    });

    it.each([
      ['the play alone crosses a boundary', 50, 8, [], 2, 1],
      ['one XP short of the boundary', 49, 8, [], 1, 1],
      ['already past the boundary before the play', 58, 8, [], 2, 2],
      ['only the mission rewards cross it', 150, 0, [60, 90], 3, 1],
      ['a play worth no XP', 300, 0, [], 4, 4],
    ])(
      'level-up: %s',
      async (_name, xpNow, playXp, rewards, level, previousLevel) => {
        daily.record.mockResolvedValue(
          rewards.map((rewardXp, i) => ({
            slug: `m${i}`,
            rewardXp,
            rewardCoins: 0,
          })),
        );
        prisma.user.findUnique.mockResolvedValue({ xp: xpNow });
        const r = await svc.onPlay('u1', false, play({ xp: playXp }));
        expect(r?.level).toMatchObject({ level, previousLevel });
      },
    );

    it('reads the XP after the missions paid and before badges are queued', async () => {
      await svc.onPlay('u1', false, play());
      const order = (m: jest.Mock) => m.mock.invocationCallOrder[0];
      expect(order(prisma.user.findUnique)).toBeGreaterThan(
        order(daily.record),
      );
      expect(order(prisma.user.findUnique)).toBeLessThan(order(badges.enqueue));
    });

    it('a missing user row reads as level 1', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      const r = await svc.onPlay('u1', false, play());
      expect(r?.level).toEqual({
        level: 1,
        xpIntoLevel: 0,
        xpForNextLevel: 50,
        previousLevel: 1,
      });
    });
  });

  it('onPublish queues a badge evaluation', async () => {
    await svc.onPublish('u1');
    expect(badges.enqueue).toHaveBeenCalledWith('u1', 'publish');
  });

  it('onComment records the mission event and queues badges, swallowing failures', async () => {
    await svc.onComment('u1');
    expect(daily.record).toHaveBeenCalledWith('u1', { kind: 'comment' });
    expect(badges.enqueue).toHaveBeenCalledWith('u1', 'comment');
    daily.record.mockRejectedValue(new Error('db down'));
    await expect(svc.onComment('u1')).resolves.toBeUndefined();
  });

  describe('match finish hook', () => {
    it('room match: live_match for everyone and a progress event per player', async () => {
      prisma.match.findUnique.mockResolvedValue({ kind: 'ROOM' });
      daily.record.mockResolvedValueOnce([{ slug: 'live-1' }]);
      await onFinish('m1', [
        { userId: 'a', xp: 30, rank: 1 },
        { userId: 'b', xp: 10, rank: 2 },
      ]);
      expect(prisma.match.findUnique).toHaveBeenCalledWith({
        where: { id: 'm1' },
        select: { kind: true },
      });
      expect(daily.record.mock.calls).toEqual([
        ['a', { kind: 'live_match' }],
        ['b', { kind: 'live_match' }],
      ]);
      expect(leagues.incrementWeeklyXp.mock.calls).toEqual([
        ['a', 30],
        ['b', 10],
      ]);
      expect(badges.enqueue.mock.calls).toEqual([
        ['a', 'match'],
        ['b', 'match'],
      ]);
      const events = realtime.events('progress');
      expect(events.map((e) => e.to)).toEqual(['user:a', 'user:b']);
      expect(events[0].payload).toEqual({
        streak: STREAK,
        missions: [{ slug: 'live-1' }],
        xp: 30,
        serverNow: expect.any(Number),
      });
    });

    it('showdown: the winner records a win and a live match, the loser a live match', async () => {
      prisma.match.findUnique.mockResolvedValue({ kind: 'SHOWDOWN' });
      await onFinish('m1', [
        { userId: 'a', xp: 30, rank: 1 },
        { userId: 'b', xp: 10, rank: 2 },
      ]);
      expect(daily.record.mock.calls).toEqual([
        ['a', { kind: 'showdown_win' }],
        ['a', { kind: 'live_match' }],
        ['b', { kind: 'live_match' }],
      ]);
    });

    it('one failing player does not stop the others', async () => {
      prisma.match.findUnique.mockResolvedValue(null);
      streaks.tick.mockRejectedValueOnce(new Error('boom'));
      await onFinish('m1', [
        { userId: 'a', xp: 30, rank: 1 },
        { userId: 'b', xp: 10, rank: 2 },
      ]);
      expect(realtime.events('progress').map((e) => e.to)).toEqual(['user:b']);
    });
  });

  it('summary combines XP, level, coins, streak, league and unlocked badges', async () => {
    badges.list.mockResolvedValue([
      { slug: 'a', level: 1 },
      { slug: 'b', level: 0 },
      { slug: 'c', level: 2 },
    ]);
    leagues.getMyLeague.mockResolvedValue({ enabled: true, league: null });
    prisma.user.findUnique.mockResolvedValue({ xp: 120, coins: 15 });
    expect(await svc.summary('u1', 'en')).toEqual({
      xp: 120,
      level: 2,
      xpIntoLevel: 70,
      xpForNextLevel: 100,
      coins: 15,
      streak: { currentStreak: 2 },
      league: { enabled: true, league: null },
      badges: [
        { slug: 'a', level: 1 },
        { slug: 'c', level: 2 },
      ],
      badgeCount: 2,
      badgeTotal: 3,
    });
    expect(badges.list).toHaveBeenCalledWith('u1', 'en');
    prisma.user.findUnique.mockResolvedValue(null);
    const empty = await svc.summary('u1');
    expect(empty.xp).toBe(0);
    expect(empty.coins).toBe(0);
    expect(empty).toMatchObject({
      level: 1,
      xpIntoLevel: 0,
      xpForNextLevel: 50,
    });
  });
});
