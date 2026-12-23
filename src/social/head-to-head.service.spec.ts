import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  HEAD_TO_HEAD_GAMES_PAGE,
  HEAD_TO_HEAD_LIST_MAX,
  HeadToHeadService,
} from './head-to-head.service';
import { RESET_REQUEST_TTL_MS } from './head-to-head';
import { makePrisma, makeRealtime, PrismaMock } from '../../test/kit/mocks';

const ME = 'me';
const THEM = 'them';
const PAIR = { userLowId: ME, userHighId: THEM };
const user = (id: string) => ({
  id,
  name: `name-${id}`,
  username: id,
  avatarUrl: null,
  country: null,
  xp: 0,
});
const record = (over: Record<string, unknown> = {}) => ({
  userId: THEM,
  played: 4,
  wins: 2,
  losses: 1,
  draws: 1,
  together: 0,
  lastPlayedAt: new Date('2026-12-20T10:00:00.000Z'),
  ...over,
});
const pairRow = (over: Record<string, unknown> = {}) => ({
  id: 'h-1',
  ...PAIR,
  resetAt: null,
  resetCount: 0,
  resetRequestedById: null,
  resetRequestedAt: null,
  ...over,
});
const flush = () => new Promise((r) => setImmediate(r));

describe('HeadToHeadService', () => {
  let prisma: PrismaMock;
  let realtime: ReturnType<typeof makeRealtime>;
  let push: { send: jest.Mock };
  let svc: HeadToHeadService;

  /** What the service reads after its write: both cards, the record, the row. */
  const seed = (o: { records?: unknown[]; row?: unknown } = {}) => {
    prisma.user.findUnique.mockImplementation(
      ({ where }: { where: { id: string } }) =>
        Promise.resolve([ME, THEM].includes(where.id) ? user(where.id) : null),
    );
    prisma.$queryRaw.mockResolvedValue(o.records ?? [record()]);
    prisma.headToHead.findUnique.mockResolvedValue(o.row ?? null);
    prisma.headToHead.createMany.mockResolvedValue({ count: 1 });
    prisma.friendship.findFirst.mockResolvedValue(null);
    prisma.clientEvent.create.mockResolvedValue({});
  };
  const events = () => realtime.events('social:head_to_head_reset');

  beforeEach(() => {
    prisma = makePrisma();
    realtime = makeRealtime();
    push = { send: jest.fn().mockResolvedValue('skipped') };
    svc = new HeadToHeadService(
      prisma as never,
      realtime as never,
      push as never,
    );
  });

  describe('get', () => {
    it('answers the record, the last reset and no pending request', async () => {
      seed({
        row: pairRow({
          resetAt: new Date('2026-12-01T00:00:00.000Z'),
          resetCount: 2,
        }),
      });
      expect(await svc.get(ME, THEM)).toEqual({
        user: user(THEM),
        record: {
          played: 4,
          wins: 2,
          losses: 1,
          draws: 1,
          together: 0,
          lastPlayedAt: new Date('2026-12-20T10:00:00.000Z'),
        },
        since: new Date('2026-12-01T00:00:00.000Z'),
        resets: 2,
        reset: null,
      });
    });

    it('answers zeros for two players who never finished a match together', async () => {
      seed({ records: [] });
      const res = await svc.get(ME, THEM);
      expect(res.record).toEqual({
        played: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        together: 0,
        lastPlayedAt: null,
      });
      expect(res).toMatchObject({ since: null, resets: 0, reset: null });
    });

    it('refuses myself and an unknown player', async () => {
      seed();
      await expect(svc.get(ME, ME)).rejects.toThrow(BadRequestException);
      await expect(svc.get(ME, 'ghost')).rejects.toThrow(NotFoundException);
    });
  });

  describe('list', () => {
    it('keeps the order of the records and gives each its pair row', async () => {
      seed({
        records: [record({ userId: 'x' }), record({ userId: THEM, wins: 9 })],
      });
      prisma.user.findMany.mockResolvedValue([user(THEM), user('x')]);
      prisma.headToHead.findMany.mockResolvedValue([
        pairRow({
          resetCount: 1,
          resetRequestedById: THEM,
          resetRequestedAt: new Date(),
        }),
      ]);
      const { items } = await svc.list(ME);
      expect(items.map((i) => i.user.id)).toEqual(['x', THEM]);
      expect(items[0]).toMatchObject({ resets: 0, reset: null });
      expect(items[1]).toMatchObject({
        resets: 1,
        record: { wins: 9 },
        reset: { requestedBy: THEM, byMe: false },
      });
    });

    it('drops a record whose player is gone and asks nothing for no ids', async () => {
      seed({ records: [record({ userId: 'gone' }), record()] });
      prisma.user.findMany.mockResolvedValue([user(THEM)]);
      prisma.headToHead.findMany.mockResolvedValue([]);
      expect((await svc.list(ME)).items).toHaveLength(1);

      prisma.$queryRaw.mockClear();
      expect(await svc.list(ME, { ids: [] })).toEqual({ items: [] });
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('keeps the limit inside its range', async () => {
      seed({ records: [] });
      await svc.list(ME, { limit: 10_000 });
      await svc.list(ME, { limit: 0 });
      const limits = prisma.$queryRaw.mock.calls.map(
        ([q]: [{ values: unknown[] }]) => q.values[q.values.length - 1],
      );
      expect(limits).toEqual([HEAD_TO_HEAD_LIST_MAX, 1]);
    });
  });

  describe('games', () => {
    const game = (i: number, over: Record<string, unknown> = {}) => ({
      matchId: `m-${i}`,
      endedAt: new Date(Date.UTC(2026, 11, 20, 10, 0, i)),
      kind: 'ROOM',
      outcome: 'WIN',
      myScore: 300,
      myRank: 1,
      myTeam: null,
      theirScore: 100,
      theirRank: 2,
      theirTeam: null,
      players: 2,
      quizId: 'q-1',
      quizTitle: 'عواصم',
      modeId: 'mode-1',
      modeSlug: 'classic',
      modeName: 'Classic',
      modeOfficial: true,
      ...over,
    });

    it('shapes a match, names an official mode in the locale and has no next page', async () => {
      seed();
      prisma.$queryRaw.mockResolvedValue([
        game(1),
        game(2, {
          outcome: 'TOGETHER',
          quizId: null,
          quizTitle: null,
          modeSlug: null,
          modeName: 'بتاعتي',
          modeOfficial: false,
          myTeam: 0,
          theirTeam: 0,
        }),
      ]);
      const res = await svc.games(ME, THEM, undefined, 'ar-EG');
      expect(res.nextCursor).toBeNull();
      expect(res.items[0]).toEqual({
        matchId: 'm-1',
        endedAt: game(1).endedAt,
        kind: 'ROOM',
        outcome: 'WIN',
        mode: { id: 'mode-1', slug: 'classic', name: expect.any(String) },
        quiz: { id: 'q-1', title: 'عواصم' },
        me: { score: 300, rank: 1, team: null },
        them: { score: 100, rank: 2, team: null },
        players: 2,
      });
      expect(res.items[0].mode.name).not.toBe('Classic');
      expect(res.items[1]).toMatchObject({
        outcome: 'TOGETHER',
        quiz: null,
        mode: { slug: null, name: 'بتاعتي' },
      });
    });

    it('answers a full page and the cursor of its last match', async () => {
      seed();
      prisma.$queryRaw.mockResolvedValue(
        Array.from({ length: HEAD_TO_HEAD_GAMES_PAGE + 1 }, (_, i) => game(i)),
      );
      const res = await svc.games(ME, THEM, 'm-99', 'en');
      expect(res.items).toHaveLength(HEAD_TO_HEAD_GAMES_PAGE);
      expect(res.nextCursor).toBe(`m-${HEAD_TO_HEAD_GAMES_PAGE - 1}`);
    });
  });

  describe('requestReset', () => {
    it('refuses myself, an unknown player, a block and an empty record', async () => {
      seed();
      await expect(svc.requestReset(ME, ME)).rejects.toThrow(
        BadRequestException,
      );
      await expect(svc.requestReset(ME, 'ghost')).rejects.toThrow(
        NotFoundException,
      );
      prisma.friendship.findFirst.mockResolvedValueOnce({ id: 'f-1' });
      await expect(svc.requestReset(ME, THEM)).rejects.toThrow(
        ForbiddenException,
      );
      prisma.$queryRaw.mockResolvedValue([]);
      await expect(svc.requestReset(ME, THEM)).rejects.toThrow(
        ConflictException,
      );
      expect(prisma.headToHead.createMany).not.toHaveBeenCalled();
      expect(events()).toHaveLength(0);
    });

    it('waits for the other player after the first yes, and tells them', async () => {
      seed();
      prisma.headToHead.updateMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 1 });
      const requestedAt = new Date();
      prisma.headToHead.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValue(
          pairRow({ resetRequestedById: ME, resetRequestedAt: requestedAt }),
        );
      const res = await svc.requestReset(ME, THEM);
      expect(res.status).toBe('PENDING');
      expect(res.headToHead.reset).toMatchObject({
        requestedBy: ME,
        byMe: true,
      });
      expect(prisma.headToHead.createMany).toHaveBeenCalledWith({
        data: [PAIR],
        skipDuplicates: true,
      });
      expect(events()).toEqual([
        {
          to: `user:${THEM}`,
          event: 'social:head_to_head_reset',
          payload: {
            status: 'REQUESTED',
            headToHead: expect.objectContaining({
              user: user(ME),
              record: expect.objectContaining({ wins: 1, losses: 2 }),
              reset: expect.objectContaining({ requestedBy: ME, byMe: false }),
            }),
            serverNow: expect.any(Number),
          },
        },
      ]);
      expect(push.send).toHaveBeenCalledWith(THEM, {
        kind: 'head_to_head_reset_request',
        vars: { name: `name-${ME}` },
        data: { userId: ME },
      });
    });

    it('says PENDING again without a second notification', async () => {
      seed({
        row: pairRow({
          resetRequestedById: ME,
          resetRequestedAt: new Date(),
        }),
      });
      const res = await svc.requestReset(ME, THEM);
      expect(res.status).toBe('PENDING');
      expect(prisma.headToHead.updateMany).not.toHaveBeenCalled();
      expect(events()).toHaveLength(0);
      expect(push.send).not.toHaveBeenCalled();
    });

    it('resets on the second yes, tells the first player and keeps what was wiped', async () => {
      seed({
        row: pairRow({
          resetRequestedById: THEM,
          resetRequestedAt: new Date(),
        }),
      });
      prisma.headToHead.updateMany.mockResolvedValueOnce({ count: 1 });
      // After the write nothing is counted and nothing waits.
      prisma.$queryRaw.mockResolvedValueOnce([record()]).mockResolvedValue([]);
      prisma.headToHead.findUnique
        .mockResolvedValueOnce(
          pairRow({ resetRequestedById: THEM, resetRequestedAt: new Date() }),
        )
        .mockResolvedValue(pairRow({ resetAt: new Date(), resetCount: 1 }));
      const res = await svc.requestReset(ME, THEM);
      expect(res.status).toBe('RESET');
      expect(res.headToHead).toMatchObject({
        record: { played: 0, wins: 0, losses: 0 },
        resets: 1,
        reset: null,
        since: expect.any(Date),
      });
      const write = prisma.headToHead.updateMany.mock.calls[0][0];
      expect(write.where).toMatchObject({
        ...PAIR,
        resetRequestedById: THEM,
        resetRequestedAt: { gt: expect.any(Date) },
      });
      expect(write.data).toEqual({
        resetAt: expect.any(Date),
        resetCount: { increment: 1 },
        resetRequestedById: null,
        resetRequestedAt: null,
      });
      expect(events()[0].payload).toMatchObject({
        status: 'RESET',
        headToHead: { user: user(ME), reset: null, resets: 1 },
      });
      expect(push.send).toHaveBeenCalledWith(
        THEM,
        expect.objectContaining({ kind: 'head_to_head_reset_done' }),
      );
      await flush();
      expect(prisma.clientEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: ME,
          name: 'srv.head_to_head_reset',
          props: expect.objectContaining({
            withUserId: THEM,
            played: 4,
            wins: 2,
            losses: 1,
          }),
        }),
      });
    });

    it('asks anew when the other player’s request has run out', async () => {
      seed({
        row: pairRow({
          resetRequestedById: THEM,
          resetRequestedAt: new Date(Date.now() - RESET_REQUEST_TTL_MS - 1),
        }),
      });
      prisma.headToHead.updateMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 1 });
      const res = await svc.requestReset(ME, THEM);
      expect(res.status).toBe('PENDING');
      expect(prisma.headToHead.updateMany.mock.calls[1][0].where.OR).toEqual([
        { resetRequestedById: null },
        { resetRequestedById: ME },
        { resetRequestedAt: { lte: expect.any(Date) } },
      ]);
      expect(events()[0].payload).toMatchObject({ status: 'REQUESTED' });
    });

    it('resets when the other player’s yes lands between its two writes', async () => {
      seed();
      prisma.headToHead.updateMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 1 });
      const res = await svc.requestReset(ME, THEM);
      expect(res.status).toBe('RESET');
      expect(events()).toHaveLength(1);
    });

    it('answers what it finds when neither write lands', async () => {
      seed();
      prisma.headToHead.updateMany.mockResolvedValue({ count: 0 });
      const res = await svc.requestReset(ME, THEM);
      expect(res.status).toBe('NONE');
      expect(prisma.headToHead.updateMany).toHaveBeenCalledTimes(4);
      expect(events()).toHaveLength(0);
    });
  });

  describe('cancelReset', () => {
    it('takes back my request and tells the other player', async () => {
      const requestedAt = new Date();
      seed();
      prisma.headToHead.findUnique
        .mockResolvedValueOnce(
          pairRow({ resetRequestedById: ME, resetRequestedAt: requestedAt }),
        )
        .mockResolvedValue(pairRow());
      prisma.headToHead.updateMany.mockResolvedValue({ count: 1 });
      const res = await svc.cancelReset(ME, THEM);
      expect(res).toMatchObject({
        status: 'NONE',
        headToHead: { reset: null },
      });
      expect(prisma.headToHead.updateMany).toHaveBeenCalledWith({
        where: {
          ...PAIR,
          resetRequestedById: ME,
          resetRequestedAt: requestedAt,
        },
        data: { resetRequestedById: null, resetRequestedAt: null },
      });
      expect(events()[0]).toMatchObject({
        to: `user:${THEM}`,
        payload: { status: 'WITHDRAWN', headToHead: { reset: null } },
      });
      expect(push.send).not.toHaveBeenCalled();
    });

    it('declines the other player’s request', async () => {
      seed();
      prisma.headToHead.findUnique
        .mockResolvedValueOnce(
          pairRow({ resetRequestedById: THEM, resetRequestedAt: new Date() }),
        )
        .mockResolvedValue(pairRow());
      prisma.headToHead.updateMany.mockResolvedValue({ count: 1 });
      await svc.cancelReset(ME, THEM);
      expect(events()[0].payload).toMatchObject({ status: 'DECLINED' });
    });

    it('says nothing when no request waits, or when it went first', async () => {
      seed();
      expect((await svc.cancelReset(ME, THEM)).status).toBe('NONE');
      expect(prisma.headToHead.updateMany).not.toHaveBeenCalled();

      prisma.headToHead.findUnique.mockResolvedValueOnce(
        pairRow({ resetRequestedById: THEM, resetRequestedAt: new Date() }),
      );
      prisma.headToHead.updateMany.mockResolvedValue({ count: 0 });
      await svc.cancelReset(ME, THEM);
      expect(events()).toHaveLength(0);
    });
  });
});
