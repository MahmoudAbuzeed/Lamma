import type { Job } from 'bullmq';
import {
  makePrisma,
  makeQueue,
  makeRealtime,
  PrismaMock,
} from '../../test/kit/mocks';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { QUEUES } from '../queue/queue.constants';
import { BadgeService, hijriMonthDay, Metrics } from './badge.service';

const job = (userId = 'u1') =>
  ({ data: { userId, reason: 'play' } }) as Job<{
    userId: string;
    reason: string;
  }>;

function def(
  id: string,
  metric: string,
  thresholds: number[],
  over: Record<string, unknown> = {},
) {
  return {
    id,
    slug: id,
    nameAr: `${id}-ar`,
    nameEn: `${id}-en`,
    descriptionAr: `${id}-dar`,
    descriptionEn: `${id}-den`,
    icon: '🏅',
    category: 'PLAY',
    rule: { metric, thresholds },
    maxLevel: thresholds.length,
    xpReward: 10,
    isActive: true,
    ...over,
  };
}

describe('hijriMonthDay', () => {
  it.each([
    ['2025-03-01', 9, 1, '09-01'], // 1 Ramadan 1446
    ['2025-03-02', 9, 2, '09-02'],
    ['2025-03-30', 10, 1, '10-01'], // Eid al-Fitr
    ['2025-06-06', 12, 10, '12-10'], // Eid al-Adha
    ['2025-06-26', 1, 1, '01-01'], // Hijri new year 1447
    ['2026-02-18', 9, 1, '09-01'],
    ['2026-03-20', 10, 1, '10-01'],
    ['2026-05-27', 12, 10, '12-10'],
    ['2026-11-03', 5, 23, '05-23'],
  ])('%s → %i/%i', (iso, month, day, md) => {
    expect(hijriMonthDay(iso)).toEqual({ month, day, md });
  });

  it('returns null for an unparseable date', () => {
    expect(hijriMonthDay('not-a-date')).toBeNull();
    expect(hijriMonthDay('2025-13-45')).toBeNull();
  });
});

describe('BadgeService', () => {
  let prisma: PrismaMock;
  let queue: ReturnType<typeof makeQueue>;
  let realtime: ReturnType<typeof makeRealtime>;
  let svc: BadgeService;

  beforeEach(() => {
    prisma = makePrisma();
    queue = makeQueue();
    realtime = makeRealtime();
    svc = new BadgeService(
      prisma as unknown as PrismaService,
      queue as unknown as QueueService,
      realtime as unknown as RealtimeService,
    );
  });
  afterEach(() => jest.useRealTimers());

  it('registers the badge worker, which runs evaluate', async () => {
    expect(queue.worker).toHaveBeenCalledWith(
      QUEUES.BADGE,
      expect.any(Function),
      { concurrency: 4 },
    );
    const spy = jest.spyOn(svc, 'evaluate').mockResolvedValue();
    await queue.run(QUEUES.BADGE, { name: 'eval', data: { userId: 'u1' } });
    expect(spy).toHaveBeenCalled();
  });

  it('enqueue dedupes per user per 5 s with a colon-free job id', async () => {
    jest.useFakeTimers({ now: 1_000_004_999 });
    await svc.enqueue('u1', 'play');
    expect(queue.add).toHaveBeenCalledWith(
      QUEUES.BADGE,
      'eval',
      { userId: 'u1', reason: 'play' },
      { jobId: 'badge-u1-200000', removeOnComplete: true, attempts: 1 },
    );
    const id = queue.add.mock.calls[0][3]!.jobId as string;
    expect(id).not.toContain(':');
  });

  describe('evaluate', () => {
    let levels: Map<string, number>;

    beforeEach(() => {
      levels = new Map();
      prisma.user.findUnique.mockResolvedValue({ locale: 'en' });
      prisma.badgeProgress.findUniqueOrThrow.mockImplementation(
        ({ where }: any) =>
          Promise.resolve({
            id: `p-${where.userId_badgeId.badgeId}`,
            level: levels.get(where.userId_badgeId.badgeId) ?? 0,
          }),
      );
      prisma.badgeProgress.updateMany.mockResolvedValue({ count: 1 });
    });

    const run = async (
      defs: ReturnType<typeof def>[],
      metrics: Metrics,
      progress: Array<{ badgeId: string; level: number; progress?: unknown }>,
    ) => {
      prisma.badgeDefinition.findMany.mockResolvedValue(defs);
      prisma.badgeProgress.findMany.mockResolvedValue(progress);
      for (const p of progress) levels.set(p.badgeId, p.level);
      jest.spyOn(svc, 'metrics').mockResolvedValue(metrics);
      await svc.evaluate(job());
    };

    it('levels up by the thresholds met, capped at maxLevel, and pays per level gained', async () => {
      await run(
        [
          def('first', 'plays_total', [1], { xpReward: 20 }),
          def('player', 'plays_total', [1, 10, 50], { xpReward: 10 }),
          def('capped', 'plays_total', [1, 2, 3], {
            maxLevel: 2,
            xpReward: 5,
          }),
        ],
        { plays_total: 12 },
        [{ badgeId: 'player', level: 1, progress: { value: 4 } }],
      );
      const cas = prisma.badgeProgress.updateMany.mock.calls.map(
        ([a]: any[]) => [a.where, a.data.level],
      );
      expect(cas).toEqual([
        [{ id: 'p-first', level: 0 }, 1],
        [{ id: 'p-player', level: 1 }, 2],
        [{ id: 'p-capped', level: 0 }, 2],
      ]);
      const xp = prisma.user.update.mock.calls.map(
        ([a]: any[]) => a.data.xp.increment,
      );
      expect(xp).toEqual([20, 10, 10]);
      expect(prisma.badgeProgress.createMany).toHaveBeenCalledWith({
        data: [
          {
            userId: 'u1',
            badgeId: 'first',
            level: 0,
            progress: { value: 12 },
          },
        ],
        skipDuplicates: true,
      });
      const [ev] = realtime.events('badge:unlocked');
      expect(ev.to).toBe('user:u1');
      expect(ev.payload).toEqual(
        expect.objectContaining({ xpGain: 40, serverNow: expect.any(Number) }),
      );
      expect((ev.payload as any).badges).toEqual([
        expect.objectContaining({
          slug: 'first',
          level: 1,
          name: 'first-en',
          description: 'first-den',
          nameAr: 'first-ar',
          nameEn: 'first-en',
          icon: '🏅',
          xpReward: 20,
        }),
        expect.objectContaining({ slug: 'player', level: 2 }),
        expect.objectContaining({ slug: 'capped', level: 2 }),
      ]);
    });

    it('a badge without XP reward levels up without touching the user', async () => {
      await run(
        [def('free', 'plays_total', [1], { xpReward: 0 })],
        { plays_total: 1 },
        [],
      );
      expect(prisma.badgeProgress.updateMany).toHaveBeenCalledTimes(1);
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(realtime.events('badge:unlocked')).toHaveLength(1);
    });

    it('pays nothing when a concurrent evaluation already raised the level', async () => {
      prisma.badgeProgress.updateMany.mockResolvedValueOnce({ count: 0 });
      prisma.badgeProgress.findUniqueOrThrow
        .mockResolvedValueOnce({ id: 'p-first', level: 0 })
        .mockResolvedValueOnce({ id: 'p-first', level: 1 });
      await run([def('first', 'plays_total', [1])], { plays_total: 1 }, []);
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(realtime.events('badge:unlocked')).toHaveLength(0);
    });

    it('pays only the remaining levels when a concurrent evaluation got part way', async () => {
      prisma.badgeProgress.updateMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 1 });
      prisma.badgeProgress.findUniqueOrThrow
        .mockResolvedValueOnce({ id: 'p', level: 0 })
        .mockResolvedValueOnce({ id: 'p', level: 1 });
      await run(
        [def('player', 'plays_total', [1, 10, 50], { xpReward: 10 })],
        { plays_total: 60 },
        [],
      );
      expect(prisma.badgeProgress.updateMany.mock.calls[1][0].where).toEqual({
        id: 'p',
        level: 1,
      });
      expect(prisma.user.update.mock.calls[0][0].data.xp.increment).toBe(20);
      const [ev] = realtime.events('badge:unlocked');
      expect((ev.payload as any).xpGain).toBe(20);
    });

    it('records progress below the next threshold only when the value changed', async () => {
      await run(
        [
          def('new', 'plays_total', [10]),
          def('same', 'plays_total', [10]),
          def('moved', 'plays_total', [10]),
          def('unknown-metric', 'nope', [1]),
        ],
        { plays_total: 3 },
        [
          { badgeId: 'same', level: 0, progress: { value: 3 } },
          { badgeId: 'moved', level: 0, progress: { value: 2 } },
        ],
      );
      const upserts = prisma.badgeProgress.upsert.mock.calls.map(
        ([a]: any[]) => a,
      );
      expect(upserts.map((u: any) => u.where.userId_badgeId.badgeId)).toEqual([
        'new',
        'moved',
        'unknown-metric',
      ]);
      expect(upserts[0]).toEqual({
        where: { userId_badgeId: { userId: 'u1', badgeId: 'new' } },
        update: { progress: { value: 3 } },
        create: {
          userId: 'u1',
          badgeId: 'new',
          level: 0,
          progress: { value: 3 },
        },
      });
      expect(upserts[2].create.progress).toEqual({ value: 0 });
      expect(prisma.badgeProgress.updateMany).not.toHaveBeenCalled();
      expect(realtime.events('badge:unlocked')).toHaveLength(0);
    });

    it('never lowers a level when the metric drops', async () => {
      await run([def('player', 'plays_total', [1, 10])], { plays_total: 2 }, [
        { badgeId: 'player', level: 2, progress: { value: 12 } },
      ]);
      expect(prisma.badgeProgress.updateMany).not.toHaveBeenCalled();
      expect(prisma.badgeProgress.upsert.mock.calls[0][0].update).toEqual({
        progress: { value: 2 },
      });
    });

    it('localizes unlocked names for an Arabic user', async () => {
      prisma.user.findUnique.mockResolvedValue({ locale: 'ar-EG' });
      await run([def('first', 'plays_total', [1])], { plays_total: 1 }, []);
      const [ev] = realtime.events('badge:unlocked');
      expect((ev.payload as any).badges[0].name).toBe('first-ar');
    });
  });

  describe('metrics', () => {
    const sqlOf = (strings: TemplateStringsArray) => strings.join('?');

    beforeEach(() => {
      prisma.$queryRaw.mockImplementation((strings: TemplateStringsArray) => {
        const sql = sqlOf(strings);
        const n = (v: number) => Promise.resolve([{ n: BigInt(v) }]);
        if (sql.includes('to_char('))
          return Promise.resolve([
            { d: '2025-03-01', n: 2n, weekend: 2n, night: 0n, early: 1n },
            { d: '2025-03-30', n: 1n, weekend: 0n, night: 1n, early: 0n },
            { d: '2025-06-06', n: 1n, weekend: 1n, night: 0n, early: 0n },
          ]);
        if (sql.includes('"durationMs" < 60000')) return n(1);
        if (sql.includes('"correct" >= "total"')) return n(2);
        if (sql.includes('GROUP BY q."format"'))
          return Promise.resolve([
            { format: 'MAP', n: 3n },
            { format: 'CLASSIC', n: 1n },
          ]);
        if (sql.includes('GROUP BY c."slug"'))
          return Promise.resolve([{ slug: 'geography', n: 4n }]);
        if (sql.includes('GROUP BY q."lang"'))
          return Promise.resolve([{ lang: 'en', n: 4n }]);
        if (sql.includes('GROUP BY m."slug"'))
          return Promise.resolve([{ slug: 'classic', n: 4n }]);
        if (sql.includes('COUNT(DISTINCT "quizId")')) return n(3);
        if (sql.includes("'team'")) return n(5);
        if (sql.includes("'bingo'")) return n(6);
        if (sql.includes('FROM "Comment"')) return n(7);
        if (sql.includes("'FEATURED'")) return n(8);
        if (sql.includes('FROM "Pick"')) return n(9);
        throw new Error(`unexpected SQL ${sql}`);
      });
      prisma.quizPlay.count.mockImplementation(({ where }: any) =>
        Promise.resolve(where.finished ? 3 : 4),
      );
      prisma.quizPlay.groupBy.mockResolvedValue([
        { context: 'DAILY', _count: { _all: 2 } },
      ]);
      prisma.matchPlayer.count.mockImplementation(({ where }: any) => {
        const kind = where.match.kind;
        if (kind === 'SHOWDOWN')
          return Promise.resolve(where.finalRank ? 1 : 2);
        if (kind === 'LIVE5') return Promise.resolve(11);
        return Promise.resolve(where.finalRank ? 12 : 13);
      });
      prisma.userStreak.findUnique.mockResolvedValue({
        currentStreak: 4,
        longestStreak: 9,
      });
      prisma.user.findUnique.mockResolvedValue({
        xp: 777,
        createdAt: new Date('2026-01-01'),
      });
      prisma.quiz.count.mockResolvedValue(14);
      prisma.quiz.aggregate.mockResolvedValue({ _sum: { plays: null } });
      prisma.friendship.count.mockResolvedValue(15);
      prisma.comment.count.mockResolvedValue(16);
      prisma.favorite.count.mockImplementation(({ where }: any) =>
        Promise.resolve(where.quiz ? 17 : 18),
      );
      prisma.quizCollaborator.count.mockResolvedValue(19);
      prisma.mode.count.mockResolvedValue(20);
      prisma.playlist.count.mockResolvedValue(21);
      prisma.rating.count.mockResolvedValue(22);
      prisma.missionProgress.count.mockResolvedValue(23);
      prisma.room.count.mockResolvedValue(24);
      prisma.auditLog.count.mockResolvedValue(25);
    });

    it('maps every query onto its metric', async () => {
      const m = await svc.metrics('u1');
      expect(m).toEqual(
        expect.objectContaining({
          plays_total: 4,
          plays_finished: 3,
          perfect_plays: 2,
          fast_perfect_plays: 1,
          distinct_quizzes: 3,
          formats_played: 2,
          categories_played: 1,
          quizzes_published: 14,
          matches_played: 13,
          matches_won: 12,
          showdown_wins: 1,
          showdown_played: 2,
          live5_played: 11,
          team_matches: 5,
          bingo_wins: 6,
          streak_current: 4,
          streak_best: 9,
          xp: 777,
          early_adopter: 1,
          friends: 15,
          comments: 16,
          favorites_received: 17,
          comments_received: 7,
          plays_received: 0,
          picks_received: 9,
          featured_received: 8,
          collaborations: 19,
          modes_published: 20,
          playlists_created: 21,
          ratings_given: 22,
          favorites_given: 18,
          missions_completed: 23,
          rooms_hosted: 24,
          disputes_accepted: 25,
          'plays_format:MAP': 3,
          'plays_format:CLASSIC': 1,
          'plays_category:geography': 4,
          'plays_lang:en': 4,
          'plays_mode:classic': 4,
          'plays_context:DAILY': 2,
        }),
      );
    });

    it('derives calendar, habit and Hijri metrics from the play days', async () => {
      const m = await svc.metrics('u1');
      expect(m.days_played).toBe(3);
      expect(m.weekend_plays).toBe(3);
      expect(m.night_owl_plays).toBe(1);
      expect(m.early_bird_plays).toBe(1);
      expect(m['date:03-01']).toBe(1);
      expect(m['date:03-30']).toBe(1);
      expect(m['date:06-06']).toBe(1);
      expect(m['hijri:09-01']).toBe(1);
      expect(m['hijri:10-01']).toBe(1);
      expect(m['hijri:12-10']).toBe(1);
      expect(m.ramadan_plays).toBe(2);
      expect(m.eid_fitr_plays).toBe(1);
      expect(m.eid_adha_plays).toBe(1);
      expect(m.eid_plays).toBe(2);
    });

    it('defaults when the user, streak and rows are missing', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.userStreak.findUnique.mockResolvedValue(null);
      prisma.quiz.aggregate.mockResolvedValue({ _sum: { plays: 42 } });
      const m = await svc.metrics('u1');
      expect(m.xp).toBe(0);
      expect(m.early_adopter).toBe(0);
      expect(m.streak_current).toBe(0);
      expect(m.streak_best).toBe(0);
      expect(m.plays_received).toBe(42);
    });

    it('no early adopter for accounts created after launch', async () => {
      prisma.user.findUnique.mockResolvedValue({
        xp: 0,
        createdAt: new Date('2027-04-01T00:00:00Z'),
      });
      expect((await svc.metrics('u1')).early_adopter).toBe(0);
    });
  });

  describe('list', () => {
    it('merges the catalogue with my progress, localized', async () => {
      prisma.badgeDefinition.findMany.mockResolvedValue([
        def('a', 'plays_total', [1, 10, 50]),
        def('b', 'plays_total', [5]),
        def('c', 'plays_total', [5]),
      ]);
      const unlockedAt = new Date('2026-11-01');
      prisma.badgeProgress.findMany.mockResolvedValue([
        { badgeId: 'a', level: 1, progress: { value: 4 }, unlockedAt },
        { badgeId: 'b', level: 1, progress: { value: 5 }, unlockedAt },
      ]);
      const list = await svc.list('u1', 'en');
      expect(prisma.badgeDefinition.findMany).toHaveBeenCalledWith({
        where: { isActive: true },
        orderBy: [{ category: 'asc' }, { slug: 'asc' }],
      });
      expect(list[0]).toEqual({
        slug: 'a',
        name: 'a-en',
        description: 'a-den',
        nameAr: 'a-ar',
        nameEn: 'a-en',
        descriptionAr: 'a-dar',
        descriptionEn: 'a-den',
        icon: '🏅',
        category: 'PLAY',
        maxLevel: 3,
        level: 1,
        value: 4,
        nextThreshold: 10,
        unlockedAt,
      });
      expect(list[1].nextThreshold).toBeNull();
      expect(list[2]).toEqual(
        expect.objectContaining({
          level: 0,
          value: 0,
          nextThreshold: 5,
          unlockedAt: null,
        }),
      );
      expect((await svc.list('u1', 'ar'))[0].name).toBe('a-ar');
    });
  });
});
