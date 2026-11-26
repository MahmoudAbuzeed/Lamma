import { makePrisma, makeRedis, PrismaMock } from '../../test/kit/mocks';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { DailyService, MissionTemplate } from './daily.service';

const NOW = new Date('2026-11-03T10:00:00Z');
const DATE = new Date('2026-11-03T00:00:00Z');

function mission(
  slug: string,
  rule: MissionTemplate['rule'],
  over: Record<string, unknown> = {},
) {
  return {
    id: `m-${slug}`,
    date: DATE,
    lang: 'en',
    slug,
    titleAr: `${slug}-ar`,
    titleEn: `${slug}-en`,
    rule,
    rewardXp: 50,
    rewardCoins: 10,
    ...over,
  };
}

const ALL = [
  mission('play-3', { metric: 'plays', target: 3 }),
  mission('perfect-1', { metric: 'perfect', target: 1 }, { rewardXp: 80 }),
  mission('live-1', { metric: 'live_matches', target: 1 }),
  mission('showdown-win', { metric: 'showdown_wins', target: 1 }),
  mission('geo-2', {
    metric: 'category_plays',
    target: 2,
    category: 'geography',
  }),
  mission('comment-1', { metric: 'comments', target: 1 }),
];

describe('DailyService', () => {
  let prisma: PrismaMock;
  let redis: ReturnType<typeof makeRedis>;
  let svc: DailyService;

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['setTimeout'] });
    prisma = makePrisma();
    redis = makeRedis();
    svc = new DailyService(
      prisma as unknown as PrismaService,
      redis as unknown as RedisService,
    );
  });
  afterEach(() => jest.useRealTimers());

  describe('the day roll (via today)', () => {
    it('reuses an existing Daily Dose', async () => {
      prisma.dailyDose.findUnique.mockResolvedValue({
        quizId: 'q1',
        modeId: 'classic-id',
      });
      prisma.mission.findMany.mockResolvedValue([]);
      await svc.today('en');
      expect(prisma.dailyDose.findUnique).toHaveBeenCalledWith({
        where: { date_lang: { date: DATE, lang: 'en' } },
      });
      expect(prisma.dailyDose.create).not.toHaveBeenCalled();
      expect(redis.client.set).not.toHaveBeenCalled();
    });

    it('creates the dose and three distinct missions under a lock', async () => {
      prisma.dailyDose.findUnique.mockResolvedValue(null);
      prisma.mode.findUnique.mockResolvedValue({ id: 'classic-id' });
      prisma.$queryRaw.mockResolvedValue([{ id: 'q9' }]);
      prisma.dailyDose.create.mockResolvedValue({
        quizId: 'q9',
        modeId: 'classic-id',
      });
      prisma.mission.findMany.mockResolvedValue([]);
      await svc.today('en');
      expect(redis.client.set).toHaveBeenCalledWith(
        'daily:lock:en:2026-11-03',
        '1',
        'EX',
        30,
        'NX',
      );
      const [strings, ...values] = prisma.$queryRaw.mock.calls[0];
      const sql = (strings as string[]).join('?');
      expect(sql).toContain('"itemCount" BETWEEN 3 AND 30');
      expect(sql).toContain("INTERVAL '30 days'");
      expect(values).toContain('en');
      expect(prisma.dailyDose.create).toHaveBeenCalledWith({
        data: { date: DATE, lang: 'en', quizId: 'q9', modeId: 'classic-id' },
      });
      const { data, skipDuplicates } =
        prisma.mission.createMany.mock.calls[0][0];
      expect(skipDuplicates).toBe(true);
      expect(data).toHaveLength(3);
      expect(new Set(data.map((m: any) => m.slug)).size).toBe(3);
      for (const m of data)
        expect(m).toEqual(
          expect.objectContaining({
            date: DATE,
            lang: 'en',
            titleAr: expect.any(String),
            titleEn: expect.any(String),
            rule: expect.objectContaining({ target: expect.any(Number) }),
            rewardXp: expect.any(Number),
            rewardCoins: expect.any(Number),
          }),
        );
    });

    it('repeats the quiz shown longest ago when a month has used them all', async () => {
      prisma.dailyDose.findUnique.mockResolvedValue(null);
      prisma.mode.findUnique.mockResolvedValue({ id: 'classic-id' });
      prisma.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 'q-old' }]);
      prisma.dailyDose.create.mockResolvedValue({
        quizId: 'q-old',
        modeId: 'classic-id',
      });
      prisma.mission.findMany.mockResolvedValue([]);
      await svc.today('en');
      const [strings] = prisma.$queryRaw.mock.calls[1];
      const sql = (strings as string[]).join('?');
      expect(sql).toContain('MAX(d."date")');
      expect(sql).toContain('ASC NULLS FIRST');
      expect(sql).not.toContain("INTERVAL '30 days'");
      expect(prisma.dailyDose.create).toHaveBeenCalledWith({
        data: { date: DATE, lang: 'en', quizId: 'q-old', modeId: 'classic-id' },
      });
    });

    it('returns no dose when no quiz qualifies', async () => {
      prisma.dailyDose.findUnique.mockResolvedValue(null);
      prisma.mode.findUnique.mockResolvedValue({ id: 'classic-id' });
      prisma.$queryRaw.mockResolvedValue([]);
      prisma.mission.findMany.mockResolvedValue([]);
      const r = await svc.today('en');
      expect(r.quiz).toBeNull();
      expect(r.modeId).toBeNull();
      expect(prisma.dailyDose.create).not.toHaveBeenCalled();
      expect(prisma.mission.createMany).not.toHaveBeenCalled();
    });

    it('a request that loses the lock waits and reads what the winner wrote', async () => {
      await redis.client.set('daily:lock:en:2026-11-03', '1');
      prisma.dailyDose.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ quizId: 'q9', modeId: 'classic-id' });
      prisma.mission.findMany.mockResolvedValue([]);
      prisma.quiz.findUnique.mockResolvedValue({ id: 'q9' });
      const r = await svc.today('en');
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
      expect(r.quiz).toEqual({ id: 'q9' });
      expect(r.modeId).toBe('classic-id');
    });
  });

  describe('today', () => {
    beforeEach(() => {
      prisma.dailyDose.findUnique.mockResolvedValue({
        quizId: 'q1',
        modeId: 'classic-id',
      });
      prisma.quiz.findUnique.mockResolvedValue({ id: 'q1', title: 'Q' });
      prisma.mission.findMany.mockResolvedValue(ALL.slice(0, 2));
    });

    it('anonymous: missions at zero, no played lookup', async () => {
      const r = await svc.today('en');
      expect(r).toEqual({
        date: '2026-11-03',
        lang: 'en',
        quiz: { id: 'q1', title: 'Q' },
        modeId: 'classic-id',
        played: null,
        missions: [
          {
            id: 'm-play-3',
            slug: 'play-3',
            title: 'play-3-en',
            titleAr: 'play-3-ar',
            titleEn: 'play-3-en',
            rule: { metric: 'plays', target: 3 },
            rewardXp: 50,
            rewardCoins: 10,
            progress: 0,
            completedAt: null,
          },
          expect.objectContaining({ slug: 'perfect-1', progress: 0 }),
        ],
      });
      expect(prisma.quizPlay.findFirst).not.toHaveBeenCalled();
      expect(prisma.missionProgress.findMany).not.toHaveBeenCalled();
    });

    it('signed in: my Daily play and mission progress, localized by locale', async () => {
      const completedAt = new Date();
      prisma.quizPlay.findFirst.mockResolvedValue({
        score: 900,
        correct: 5,
        total: 5,
      });
      prisma.missionProgress.findMany.mockResolvedValue([
        { missionId: 'm-perfect-1', progress: 1, completedAt },
      ]);
      const r = await svc.today('en', 'u1', 'ar-EG');
      expect(prisma.quizPlay.findFirst).toHaveBeenCalledWith({
        where: {
          userId: 'u1',
          quizId: 'q1',
          context: 'DAILY',
          createdAt: { gte: DATE },
        },
        select: { score: true, correct: true, total: true },
      });
      expect(r.played).toEqual({ score: 900, correct: 5, total: 5 });
      expect(r.missions[0]).toEqual(
        expect.objectContaining({ title: 'play-3-ar', progress: 0 }),
      );
      expect(r.missions[1]).toEqual(
        expect.objectContaining({ progress: 1, completedAt }),
      );
    });
  });

  describe('record', () => {
    beforeEach(() => {
      prisma.user.findUnique.mockResolvedValue({ locale: 'en' });
      prisma.dailyDose.findUnique.mockResolvedValue({ quizId: 'q1' });
      prisma.mission.findMany.mockResolvedValue(ALL);
      prisma.missionProgress.upsert.mockImplementation(({ where }: any) =>
        Promise.resolve({
          id: `p-${where.userId_missionId.missionId}`,
          progress: 1,
          completedAt: null,
        }),
      );
      prisma.missionProgress.updateMany.mockResolvedValue({ count: 1 });
    });
    const advanced = () =>
      prisma.missionProgress.upsert.mock.calls.map(
        ([a]: any[]) => a.where.userId_missionId.missionId,
      );

    it.each([
      [{ kind: 'play' }, ['m-play-3']],
      [{ kind: 'play', perfect: true }, ['m-play-3', 'm-perfect-1']],
      [{ kind: 'play', categorySlug: 'geography' }, ['m-play-3', 'm-geo-2']],
      [{ kind: 'play', categorySlug: 'sports' }, ['m-play-3']],
      [{ kind: 'live_match' }, ['m-live-1']],
      [{ kind: 'showdown_win' }, ['m-showdown-win']],
      [{ kind: 'comment' }, ['m-comment-1']],
      [{ kind: 'comment', perfect: true }, ['m-comment-1']],
    ] as const)('%j advances %j', async (ev, ids) => {
      await svc.record('u1', ev);
      expect(advanced()).toEqual(ids);
    });

    it("uses today's missions in the user's locale and rolls the day first", async () => {
      prisma.user.findUnique.mockResolvedValue({ locale: 'xx-unknown' });
      await svc.record('u1', { kind: 'play' });
      expect(prisma.dailyDose.findUnique).toHaveBeenCalledWith({
        where: { date_lang: { date: DATE, lang: 'ar-EG' } },
      });
      expect(prisma.mission.findMany).toHaveBeenCalledWith({
        where: { date: DATE, lang: 'ar-EG' },
      });
      expect(prisma.missionProgress.upsert.mock.calls[0][0]).toEqual({
        where: { userId_missionId: { userId: 'u1', missionId: 'm-play-3' } },
        update: { progress: { increment: 1 } },
        create: { userId: 'u1', missionId: 'm-play-3', progress: 1 },
      });
    });

    it('below the target: progress only, no reward', async () => {
      const r = await svc.record('u1', { kind: 'play' });
      expect(r).toEqual([]);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('reaching the target stamps completion and pays XP and coins in one transaction', async () => {
      const r = await svc.record('u1', { kind: 'play', perfect: true });
      expect(r).toEqual([{ slug: 'perfect-1', rewardXp: 80, rewardCoins: 10 }]);
      expect(prisma.missionProgress.updateMany).toHaveBeenCalledWith({
        where: { id: 'p-m-perfect-1', completedAt: null },
        data: { completedAt: expect.any(Date) },
      });
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { xp: { increment: 80 }, coins: { increment: 10 } },
      });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(typeof prisma.$transaction.mock.calls[0][0]).toBe('function');
    });

    it('an already completed mission pays nothing', async () => {
      prisma.missionProgress.upsert.mockResolvedValue({
        id: 'p',
        progress: 5,
        completedAt: new Date(),
      });
      expect(await svc.record('u1', { kind: 'comment' })).toEqual([]);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('a concurrent event that loses the completion stamp pays nothing', async () => {
      prisma.missionProgress.upsert.mockResolvedValue({
        id: 'p',
        progress: 2,
        completedAt: null,
      });
      prisma.missionProgress.updateMany.mockResolvedValue({ count: 0 });
      expect(await svc.record('u1', { kind: 'comment' })).toEqual([]);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('no missions today: nothing recorded', async () => {
      prisma.mission.findMany.mockResolvedValue([]);
      expect(await svc.record('u1', { kind: 'play' })).toEqual([]);
      expect(prisma.missionProgress.upsert).not.toHaveBeenCalled();
    });
  });
});
