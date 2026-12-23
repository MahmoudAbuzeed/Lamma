import type { Prisma } from '@prisma/client';
import { createTestApp, TestApp } from '../kit/app';
import { makeUser } from '../kit/gamification';
import {
  HEAD_TO_HEAD_GAMES_PAGE,
  HeadToHeadService,
} from '../../src/social/head-to-head.service';
import { pairOf } from '../../src/social/head-to-head';
import {
  AFLAM_MODE_SLUG,
  mergeRules,
  ModeRules,
  OFFICIAL_MODES,
  TEAMS_MODE_SLUG,
} from '../../src/mode/mode-rules';

type Seat = [
  user: { id: string },
  score: number,
  rank: number | null,
  team?: number | null,
  isBot?: boolean,
];

describe('the record between two players on real Postgres (integration)', () => {
  let t: TestApp;
  let svc: HeadToHeadService;
  let classicId: string;
  const base = Date.now() - 86_400_000;
  /** Minutes after the base, so every match has its own time. */
  const at = (minutes: number) => new Date(base + minutes * 60_000);
  let clock = 0;

  const official = (slug: string) =>
    mergeRules(OFFICIAL_MODES.find((m) => m.slug === slug)!.rules);
  const FREE = mergeRules();
  const TEAMS = official(TEAMS_MODE_SLUG);
  const AFLAM = official(AFLAM_MODE_SLUG);
  /** Players sit on teams and answer alone. */
  const EACH = mergeRules({ team: { enabled: true, size: 2 } });

  beforeAll(async () => {
    t = await createTestApp();
    svc = t.app.get(HeadToHeadService);
    classicId = (
      await t.prisma.mode.findUniqueOrThrow({ where: { slug: 'classic' } })
    ).id;
  });
  afterAll(() => t.close());

  const users = (n: number) =>
    Promise.all(Array.from({ length: n }, () => makeUser(t.prisma)));

  async function match(
    seats: Seat[],
    o: {
      rules?: ModeRules;
      status?: 'FINISHED' | 'ABORTED' | 'RUNNING';
      endedAt?: Date | null;
      kind?: 'ROOM' | 'SHOWDOWN';
    } = {},
  ) {
    clock += 1;
    const endedAt = o.endedAt === undefined ? at(clock) : o.endedAt;
    return t.prisma.match.create({
      data: {
        modeId: classicId,
        quizVersion: 0,
        kind: o.kind ?? 'ROOM',
        rules: (o.rules ?? FREE) as unknown as Prisma.InputJsonValue,
        itemOrder: [],
        status: o.status ?? 'FINISHED',
        startedAt: endedAt ?? at(clock),
        endedAt,
        players: {
          create: seats.map(([user, score, rank, team, isBot]) => ({
            userId: user.id,
            finalScore: score,
            finalRank: rank,
            team: team ?? null,
            isBot: isBot ?? false,
          })),
        },
      },
    });
  }

  const tally = async (me: { id: string }, them: { id: string }) => {
    const { played, wins, losses, draws, together } = (
      await svc.get(me.id, them.id)
    ).record;
    return { played, wins, losses, draws, together };
  };

  describe('who won', () => {
    it('goes by points where everyone plays for themselves, and equal points are a draw', async () => {
      const [a, b, c] = await users(3);
      await match([
        [a, 300, 1],
        [c, 200, 2],
        [b, 100, 3],
      ]);
      await match([
        [b, 500, 1],
        [a, 100, 2],
      ]);
      // The standings put one of two equal scores first; the record does not.
      await match([
        [a, 250, 1],
        [b, 250, 2],
      ]);
      expect(await tally(a, b)).toEqual({
        played: 3,
        wins: 1,
        losses: 1,
        draws: 1,
        together: 0,
      });
      expect(await tally(b, a)).toEqual({
        played: 3,
        wins: 1,
        losses: 1,
        draws: 1,
        together: 0,
      });
      expect(await tally(a, c)).toMatchObject({ played: 1, wins: 1 });
      expect(await tally(c, b)).toMatchObject({ played: 1, wins: 1 });
    });

    it('goes by the team’s rank in Teams, whatever the points say', async () => {
      const [a, b, c] = await users(3);
      // Every member carries the team's points and rank.
      await match(
        [
          [a, 400, 1, 0],
          [c, 400, 1, 0],
          [b, 300, 2, 1],
        ],
        { rules: TEAMS },
      );
      // Equal points, and the tie-break gave the other side the match.
      await match(
        [
          [a, 400, 2, 0],
          [b, 400, 1, 1],
        ],
        { rules: TEAMS },
      );
      await match(
        [
          [a, 200, 1, 0],
          [b, 200, 1, 1],
        ],
        { rules: TEAMS },
      );
      expect(await tally(a, b)).toEqual({
        played: 3,
        wins: 1,
        losses: 1,
        draws: 1,
        together: 0,
      });
      expect(await tally(a, c)).toEqual({
        played: 1,
        wins: 0,
        losses: 0,
        draws: 0,
        together: 1,
      });
    });

    it('goes by the winning side in Aflam, where points are a player’s own', async () => {
      const [a, b, c] = await users(3);
      await match(
        [
          [a, 0, 1, 0],
          [c, 3, 1, 0],
          [b, 2, 2, 1],
        ],
        { rules: AFLAM },
      );
      expect(await tally(a, b)).toMatchObject({ played: 1, wins: 1 });
      expect(await tally(b, c)).toMatchObject({ played: 1, losses: 1 });
      expect(await tally(a, c)).toMatchObject({ played: 1, together: 1 });
    });

    it('goes by each player’s points where teammates answer alone', async () => {
      const [a, b, c] = await users(3);
      await match(
        [
          [a, 900, 1, 0],
          [b, 500, 2, 1],
          [c, 100, 3, 0],
        ],
        { rules: EACH },
      );
      expect(await tally(a, b)).toMatchObject({ played: 1, wins: 1 });
      expect(await tally(c, b)).toMatchObject({ played: 1, losses: 1 });
      expect(await tally(a, c)).toMatchObject({ played: 1, together: 1 });
    });
  });

  describe('what counts', () => {
    it('leaves out matches that did not finish, bots, and a seat that was not ranked', async () => {
      const [a, b, bot] = await users(3);
      await match(
        [
          [a, 300, null],
          [b, 100, null],
        ],
        { status: 'ABORTED' },
      );
      await match(
        [
          [a, 300, null],
          [b, 100, null],
        ],
        { status: 'RUNNING', endedAt: null },
      );
      // A player moved to the audience keeps a seat with no rank.
      await match([
        [a, 300, 1],
        [b, 100, null],
      ]);
      await match([
        [a, 300, 1],
        [bot, 100, 2, null, true],
      ]);
      expect(await tally(a, b)).toMatchObject({ played: 0 });
      expect((await svc.list(a.id)).items).toEqual([]);
      const view = await svc.get(a.id, b.id);
      expect(view.record.lastPlayedAt).toBeNull();
      expect((await svc.games(a.id, b.id, undefined, 'en')).items).toEqual([]);
    });

    it('counts only what ended after the pair’s reset, and only for that pair', async () => {
      const [a, b, c] = await users(3);
      const old = await match([
        [a, 300, 1],
        [b, 200, 2],
        [c, 100, 3],
      ]);
      await t.prisma.headToHead.create({
        data: { ...pairOf(a.id, b.id), resetAt: old.endedAt, resetCount: 1 },
      });
      expect(await tally(a, b)).toMatchObject({ played: 0 });
      expect(await tally(a, c)).toMatchObject({ played: 1, wins: 1 });

      const fresh = await match([
        [b, 300, 1],
        [a, 100, 2],
      ]);
      const view = await svc.get(a.id, b.id);
      expect(view).toMatchObject({
        record: { played: 1, wins: 0, losses: 1 },
        since: old.endedAt,
        resets: 1,
        reset: null,
      });
      expect(view.record.lastPlayedAt).toEqual(fresh.endedAt);
      const games = await svc.games(a.id, b.id, undefined, 'en');
      expect(games.items.map((g) => g.matchId)).toEqual([fresh.id]);
      // The other pair's record is untouched by this pair's reset.
      expect(
        (await svc.games(b.id, c.id, undefined, 'en')).items.map(
          (g) => g.matchId,
        ),
      ).toEqual([old.id]);
    });
  });

  describe('list', () => {
    it('answers the latest opponent first, with ids and limit narrowing it', async () => {
      const [a, b, c, d] = await users(4);
      await match([
        [a, 300, 1],
        [b, 100, 2],
      ]);
      await match([
        [c, 300, 1],
        [a, 100, 2],
      ]);
      await match([
        [a, 300, 1],
        [b, 100, 2],
        [d, 50, 3],
      ]);
      await match([
        [a, 300, 1],
        [c, 100, 2],
      ]);
      const all = await svc.list(a.id);
      expect(all.items.map((i) => i.user.id)).toEqual(
        // d and b share their last match; the id settles the order.
        [c.id, ...[b.id, d.id].sort()],
      );
      expect(all.items[0]).toMatchObject({
        user: { id: c.id, name: c.name },
        record: { played: 2, wins: 1, losses: 1 },
        since: null,
        resets: 0,
        reset: null,
      });
      expect(all.items[0].user).not.toHaveProperty('email');
      expect(
        (await svc.list(a.id, { ids: [d.id, 'nobody'] })).items.map(
          (i) => i.user.id,
        ),
      ).toEqual([d.id]);
      expect((await svc.list(a.id, { limit: 1 })).items).toHaveLength(1);
    });
  });

  describe('games', () => {
    it('lists a match with both seats, its mode and how many played', async () => {
      const [a, b, c, bot] = await users(4);
      const m = await match(
        [
          [a, 400, 1, 0],
          [c, 400, 1, 0],
          [b, 300, 2, 1],
          [bot, 0, 3, 1, true],
        ],
        { rules: TEAMS, kind: 'SHOWDOWN' },
      );
      const { items, nextCursor } = await svc.games(
        b.id,
        a.id,
        undefined,
        'en',
      );
      expect(nextCursor).toBeNull();
      expect(items).toEqual([
        {
          matchId: m.id,
          endedAt: m.endedAt,
          kind: 'SHOWDOWN',
          outcome: 'LOSS',
          mode: { id: classicId, slug: 'classic', name: expect.any(String) },
          quiz: null,
          me: { score: 300, rank: 2, team: 1 },
          them: { score: 400, rank: 1, team: 0 },
          players: 3,
        },
      ]);
    });

    it('pages newest first without repeating or skipping a match', async () => {
      const [a, b] = await users(2);
      const total = HEAD_TO_HEAD_GAMES_PAGE + 5;
      const ids: string[] = [];
      // Three of them ended in the same instant.
      const same = at(10_000);
      for (let i = 0; i < total; i++)
        ids.push(
          (
            await match(
              [
                [a, 100 + i, 1],
                [b, 100, 2],
              ],
              i < 3 ? { endedAt: same } : {},
            )
          ).id,
        );
      const first = await svc.games(a.id, b.id, undefined, 'en');
      expect(first.items).toHaveLength(HEAD_TO_HEAD_GAMES_PAGE);
      expect(first.nextCursor).toBe(first.items.at(-1)!.matchId);
      const second = await svc.games(a.id, b.id, first.nextCursor!, 'en');
      expect(second.nextCursor).toBeNull();
      const seen = [...first.items, ...second.items].map((g) => g.matchId);
      expect(seen).toHaveLength(total);
      expect(new Set(seen)).toEqual(new Set(ids));
      const times = [...first.items, ...second.items].map((g) =>
        g.endedAt.getTime(),
      );
      expect(times).toEqual([...times].sort((x, y) => y - x));
      expect(
        (await svc.games(a.id, b.id, 'no-such-match', 'en')).items,
      ).toEqual([]);
    });
  });

  describe('reset', () => {
    it('takes both players, wipes the record once and leaves later matches counted', async () => {
      const [a, b] = await users(2);
      await match([
        [a, 300, 1],
        [b, 100, 2],
      ]);
      const asked = await svc.requestReset(a.id, b.id);
      expect(asked).toMatchObject({
        status: 'PENDING',
        headToHead: {
          record: { played: 1, wins: 1 },
          reset: { requestedBy: a.id, byMe: true },
        },
      });
      // Still counted while the other player has not answered.
      expect(await svc.get(b.id, a.id)).toMatchObject({
        record: { played: 1, losses: 1 },
        reset: { requestedBy: a.id, byMe: false },
      });

      const done = await svc.requestReset(b.id, a.id);
      expect(done).toMatchObject({
        status: 'RESET',
        headToHead: {
          record: { played: 0 },
          resets: 1,
          reset: null,
        },
      });
      expect(done.headToHead.since).toBeInstanceOf(Date);
      expect(await tally(a, b)).toMatchObject({ played: 0 });
      await expect(svc.requestReset(a.id, b.id)).rejects.toMatchObject({
        response: { code: 'HEAD_TO_HEAD_EMPTY' },
      });

      await match(
        [
          [b, 300, 1],
          [a, 100, 2],
        ],
        { endedAt: new Date(Date.now() + 1000) },
      );
      expect(await tally(a, b)).toMatchObject({ played: 1, losses: 1 });
      expect(
        await t.prisma.headToHead.count({ where: pairOf(a.id, b.id) }),
      ).toBe(1);
    });

    it('resets once when both say yes at the same moment', async () => {
      const [a, b] = await users(2);
      await match([
        [a, 300, 1],
        [b, 100, 2],
      ]);
      const answers = await Promise.all([
        svc.requestReset(a.id, b.id),
        svc.requestReset(b.id, a.id),
      ]);
      expect(answers.map((r) => r.status).sort()).toEqual(['PENDING', 'RESET']);
      const row = await t.prisma.headToHead.findUniqueOrThrow({
        where: { userLowId_userHighId: pairOf(a.id, b.id) },
      });
      expect(row).toMatchObject({
        resetCount: 1,
        resetRequestedById: null,
        resetRequestedAt: null,
      });
    });

    it('goes with either player’s account', async () => {
      const [a, b] = await users(2);
      await match([
        [a, 300, 1],
        [b, 100, 2],
      ]);
      await svc.requestReset(a.id, b.id);
      await t.prisma.user.delete({ where: { id: b.id } });
      expect(
        await t.prisma.headToHead.count({
          where: { OR: [{ userLowId: a.id }, { userHighId: a.id }] },
        }),
      ).toBe(0);
      expect((await svc.list(a.id)).items).toEqual([]);
    });
  });
});
