import { randomUUID } from 'crypto';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, client, guest, signUp } from '../kit/actors';
import { connect, GameClient } from '../kit/socket';
import {
  fastPhases,
  fixtureQuiz,
  openRoom,
  playMatch,
  quiesce,
  sleep,
} from '../kit/live';
import { expectCode } from '../kit/content';

export const COVERS = [
  'DELETE /social/head-to-head/{userId}/reset',
  'GET /social/head-to-head',
  'GET /social/head-to-head/{userId}',
  'GET /social/head-to-head/{userId}/games',
  'POST /social/head-to-head/{userId}/reset',
];

describe('head-to-head (e2e)', () => {
  let t: TestApp;
  let restorePhases: () => void;
  let classicId: string;
  const open: GameClient[] = [];
  let clock = Date.now() - 3_600_000;

  beforeAll(async () => {
    t = await createTestApp();
    restorePhases = fastPhases();
    await resetThrottles(t);
    classicId = (
      await t.prisma.mode.findUniqueOrThrow({ where: { slug: 'classic' } })
    ).id;
  });
  afterAll(async () => {
    await quiesce(t, open);
    restorePhases();
    await t.close();
  });

  const users = (n: number) =>
    Promise.all(Array.from({ length: n }, () => signUp(t)));
  const live = async (a: Actor) => {
    const c = await connect(t, a.accessToken);
    open.push(c);
    return c;
  };
  const path = (other: { id: string }, tail = '') =>
    `/social/head-to-head/${other.id}${tail}`;
  /** A finished match as the engine leaves it, a minute after the last one. */
  const played = (winner: { id: string }, loser: { id: string }) => {
    clock += 60_000;
    return t.prisma.match.create({
      data: {
        modeId: classicId,
        quizVersion: 0,
        rules: {},
        itemOrder: [],
        status: 'FINISHED',
        startedAt: new Date(clock),
        endedAt: new Date(clock),
        players: {
          create: [
            { userId: winner.id, finalScore: 300, finalRank: 1 },
            { userId: loser.id, finalScore: 100, finalRank: 2 },
          ],
        },
      },
    });
  };
  const resetEvents = (c: GameClient) =>
    c.events.filter((e) => e.event === 'social:head_to_head_reset');

  describe('auth', () => {
    it.each([
      ['get', '/social/head-to-head'],
      ['get', `/social/head-to-head/${randomUUID()}`],
      ['get', `/social/head-to-head/${randomUUID()}/games`],
      ['post', `/social/head-to-head/${randomUUID()}/reset`],
      ['delete', `/social/head-to-head/${randomUUID()}/reset`],
    ])('%s %s is 401 without a token', async (method, url) => {
      const res = await (client(t) as any)[method](url);
      expectCode(res, 401, 'UNAUTHORIZED');
    });
  });

  describe('the record', () => {
    it('counts a room match both players finished, from each side', async () => {
      const [a, b] = await users(2);
      const quiz = await fixtureQuiz(t, 'mcq-1');
      const { roomId, clients } = await openRoom(t, a, [b]);
      open.push(...clients);
      const [ca, cb] = clients;
      const started = await ca.emit('room:start', {
        roomId,
        quizId: quiz.id,
        modeId: 'classic',
      });
      expect(started.ok).toBe(true);
      const matchId = started.matchId as string;
      await Promise.all([
        playMatch(t, ca, matchId),
        playMatch(t, cb, matchId, { delayMs: 300, answer: () => false }),
      ]);

      const mine = await client(t, a).get(path(b));
      expect(mine.status).toBe(200);
      expect(mine.body).toEqual({
        user: expect.objectContaining({ id: b.id, name: b.name }),
        record: {
          played: 1,
          wins: 1,
          losses: 0,
          draws: 0,
          together: 0,
          lastPlayedAt: expect.any(String),
        },
        since: null,
        resets: 0,
        reset: null,
      });
      expect(Object.keys(mine.body.user).sort()).toEqual([
        'avatarUrl',
        'country',
        'id',
        'name',
        'username',
        'xp',
      ]);
      const theirs = await client(t, b).get(path(a));
      expect(theirs.body.record).toMatchObject({
        played: 1,
        wins: 0,
        losses: 1,
      });

      const list = await client(t, a).get('/social/head-to-head');
      expect(list.status).toBe(200);
      expect(list.body.items).toEqual([mine.body]);

      const games = await client(t, a).get(path(b, '/games'));
      expect(games.status).toBe(200);
      expect(games.body).toEqual({
        items: [
          {
            matchId,
            endedAt: mine.body.record.lastPlayedAt,
            kind: 'ROOM',
            outcome: 'WIN',
            mode: { id: classicId, slug: 'classic', name: expect.any(String) },
            quiz: { id: quiz.id, title: expect.any(String) },
            me: { score: expect.any(Number), rank: 1, team: null },
            them: { score: 0, rank: 2, team: null },
            players: 2,
          },
        ],
        nextCursor: null,
      });
      expect(games.body.items[0].me.score).toBeGreaterThan(0);
      expect(
        (await client(t, b).get(path(a, '/games'))).body.items[0].outcome,
      ).toBe('LOSS');
    });

    it('lists the latest opponent first and narrows to ids and a limit', async () => {
      const [a, b, c] = await users(3);
      await played(a, b);
      await played(c, a);
      const all = await client(t, a).get('/social/head-to-head');
      expect(all.body.items.map((i: any) => i.user.id)).toEqual([c.id, b.id]);
      expect(all.body.items[0].record).toMatchObject({ played: 1, losses: 1 });
      const only = await client(t, a).get(
        `/social/head-to-head?ids=${b.id},${randomUUID()}`,
      );
      expect(only.body.items.map((i: any) => i.user.id)).toEqual([b.id]);
      const one = await client(t, a).get('/social/head-to-head?limit=1');
      expect(one.body.items.map((i: any) => i.user.id)).toEqual([c.id]);
      expectCode(
        await client(t, a).get('/social/head-to-head?limit=0'),
        400,
        'VALIDATION',
      );
      expectCode(
        await client(t, a).get('/social/head-to-head?page=2'),
        400,
        'VALIDATION',
      );
    });

    it('is zeros for two players with no match, and a guest reads theirs', async () => {
      const [a, b] = await users(2);
      const g = await guest(t);
      const none = await client(t, a).get(path(b));
      expect(none.status).toBe(200);
      expect(none.body).toMatchObject({
        user: { id: b.id },
        record: { played: 0, lastPlayedAt: null },
        reset: null,
      });
      expect((await client(t, a).get(path(b, '/games'))).body).toEqual({
        items: [],
        nextCursor: null,
      });
      await played(g, a);
      expect((await client(t, g).get(path(a))).body.record).toMatchObject({
        played: 1,
        wins: 1,
      });
    });

    it('refuses myself and an unknown player on every route', async () => {
      const [a] = await users(1);
      const ghost = { id: randomUUID() };
      for (const [method, tail] of [
        ['get', ''],
        ['get', '/games'],
        ['post', '/reset'],
        ['delete', '/reset'],
      ] as const) {
        expectCode(
          await client(t, a)[method](path(a, tail)),
          400,
          'BAD_REQUEST',
        );
        expectCode(
          await client(t, a)[method](path(ghost, tail)),
          404,
          'USER_NOT_FOUND',
        );
      }
    });
  });

  describe('reset', () => {
    it('waits for the other player, then resets for both and says so live', async () => {
      const [a, b] = await users(2);
      await played(a, b);
      await played(a, b);
      const [sa, sb] = [await live(a), await live(b)];

      const asked = await client(t, a).post(path(b, '/reset'));
      expect(asked.status).toBe(201);
      expect(asked.body).toMatchObject({
        status: 'PENDING',
        headToHead: {
          user: { id: b.id },
          record: { played: 2, wins: 2 },
          reset: {
            requestedBy: a.id,
            byMe: true,
            requestedAt: expect.any(String),
            expiresAt: expect.any(String),
          },
        },
      });
      const ev = await sb.waitFor('social:head_to_head_reset');
      expect(ev).toMatchObject({
        status: 'REQUESTED',
        headToHead: {
          user: { id: a.id, name: a.name },
          record: { played: 2, wins: 0, losses: 2 },
          reset: { requestedBy: a.id, byMe: false },
        },
        serverNow: expect.any(Number),
      });
      const notify = await sb.waitFor(
        'notify',
        (p) => p.kind === 'head_to_head_reset_request',
      );
      expect(notify).toMatchObject({
        title: expect.stringContaining(a.name),
        data: { userId: a.id },
      });

      // Asking again changes nothing and tells nobody.
      const again = await client(t, a).post(path(b, '/reset'));
      expect(again.body.status).toBe('PENDING');
      expect(again.body.headToHead.reset.requestedAt).toBe(
        asked.body.headToHead.reset.requestedAt,
      );
      await sleep(150);
      expect(resetEvents(sb)).toHaveLength(1);

      const seen = await client(t, b).get(path(a));
      expect(seen.body.reset).toMatchObject({
        requestedBy: a.id,
        byMe: false,
      });
      expect(
        (await client(t, b).get('/social/head-to-head')).body.items[0].reset,
      ).toMatchObject({ byMe: false });

      const done = await client(t, b).post(path(a, '/reset'));
      expect(done.status).toBe(201);
      expect(done.body).toMatchObject({
        status: 'RESET',
        headToHead: {
          user: { id: a.id },
          record: { played: 0, wins: 0, losses: 0, lastPlayedAt: null },
          since: expect.any(String),
          resets: 1,
          reset: null,
        },
      });
      const told = await sa.waitFor('social:head_to_head_reset');
      expect(told).toMatchObject({
        status: 'RESET',
        headToHead: {
          user: { id: b.id },
          record: { played: 0 },
          since: done.body.headToHead.since,
          resets: 1,
          reset: null,
        },
      });
      await sa.waitFor('notify', (p) => p.kind === 'head_to_head_reset_done');

      expect((await client(t, a).get(path(b))).body.record.played).toBe(0);
      expect(
        (await client(t, a).get('/social/head-to-head')).body.items,
      ).toEqual([]);
      expect((await client(t, a).get(path(b, '/games'))).body.items).toEqual(
        [],
      );
      expectCode(
        await client(t, a).post(path(b, '/reset')),
        409,
        'HEAD_TO_HEAD_EMPTY',
      );
      // What they play next counts from zero.
      clock = Date.now() + 5_000;
      await played(b, a);
      expect((await client(t, a).get(path(b))).body).toMatchObject({
        record: { played: 1, losses: 1 },
        resets: 1,
      });
    });

    it('is declined by the other player or taken back by the one who asked', async () => {
      const [a, b] = await users(2);
      await played(a, b);
      const [sa, sb] = [await live(a), await live(b)];

      await client(t, a).post(path(b, '/reset'));
      await sb.waitFor('social:head_to_head_reset');
      const declined = await client(t, b).delete(path(a, '/reset'));
      expect(declined.status).toBe(200);
      expect(declined.body).toMatchObject({
        status: 'NONE',
        headToHead: { record: { played: 1, losses: 1 }, reset: null },
      });
      expect(await sa.waitFor('social:head_to_head_reset')).toMatchObject({
        status: 'DECLINED',
        headToHead: { user: { id: b.id }, reset: null },
      });

      sb.clear();
      expect((await client(t, a).post(path(b, '/reset'))).body.status).toBe(
        'PENDING',
      );
      await sb.waitFor(
        'social:head_to_head_reset',
        (p) => p.status === 'REQUESTED',
      );
      const withdrawn = await client(t, a).delete(path(b, '/reset'));
      expect(withdrawn.body).toMatchObject({
        status: 'NONE',
        headToHead: { reset: null },
      });
      expect(
        await sb.waitFor(
          'social:head_to_head_reset',
          (p) => p.status === 'WITHDRAWN',
        ),
      ).toMatchObject({ headToHead: { user: { id: a.id }, reset: null } });

      // Nothing waits now: the same call is a no-op, and a yes asks anew.
      expect((await client(t, a).delete(path(b, '/reset'))).body.status).toBe(
        'NONE',
      );
      expect((await client(t, b).post(path(a, '/reset'))).body.status).toBe(
        'PENDING',
      );
      expect((await client(t, a).get(path(b))).body.record.played).toBe(1);
    });

    it('is refused between two players when one blocked the other', async () => {
      const [a, b] = await users(2);
      await played(a, b);
      await client(t, a).post(path(b, '/reset'));
      expect(
        (await client(t, b).post(`/social/block/${a.id}`)).body.blocked,
      ).toBe(true);
      expectCode(
        await client(t, a).post(path(b, '/reset')),
        403,
        'USER_BLOCKED',
      );
      expectCode(
        await client(t, b).post(path(a, '/reset')),
        403,
        'USER_BLOCKED',
      );
      // The record stays readable, and the request can still be declined.
      expect((await client(t, a).get(path(b))).body.record.played).toBe(1);
      expect((await client(t, b).delete(path(a, '/reset'))).body.status).toBe(
        'NONE',
      );
    });
  });
});
