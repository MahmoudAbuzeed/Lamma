import { randomUUID } from 'crypto';
import { createTestApp, TestApp } from '../kit/app';
import { Actor, asAdmin, client, setFlags, signUp } from '../kit/actors';
import { connect, GameClient } from '../kit/socket';
import {
  eventsOf,
  fastPhases,
  fixtureQuiz,
  playMatch,
  sleep,
  quiesce,
} from '../kit/live';

/** Socket-only suite: the REST routes it touches are declared by their own files. */
export const COVERS: string[] = [];

/**
 * Showdown's 8 s STARTING and the 10 s bot fallback are local constants in
 * the service, so these tests wait them out; every queue uses its own quiz so
 * a leftover waiter can never pair with the next test.
 */
describe('socket showdown (e2e)', () => {
  let t: TestApp;
  let restorePhases: () => void;
  const open: GameClient[] = [];
  const conn = async (a: Actor) => {
    const c = await connect(t, a.accessToken);
    open.push(c);
    return c;
  };
  const users = (n: number) =>
    Promise.all(Array.from({ length: n }, () => signUp(t)));
  const waitingKey = (userId: string) => `showdown:waiting:${userId}`;
  const queueKey = (quizId: string) => `showdown:q:ar-EG:${quizId}`;

  beforeAll(async () => {
    t = await createTestApp();
    restorePhases = fastPhases();
  });
  afterAll(async () => {
    await quiesce(t, open);
    restorePhases();
    await t.close();
  });

  describe('showdown:queue validation', () => {
    it('refuses unknown quizzes, unsupported formats and the flag being off', async () => {
      const [a] = await users(1);
      const c = await conn(a);
      const unknown = await c.emit('showdown:queue', {
        lang: 'ar-EG',
        quizId: randomUUID(),
      });
      expect(unknown).toMatchObject({
        ok: false,
        error: { code: 'SHOWDOWN_QUIZ_UNAVAILABLE' },
      });
      const orderUp = await fixtureQuiz(t, 'orderup-1');
      const wrongFormat = await c.emit('showdown:queue', {
        lang: 'ar-EG',
        quizId: orderUp.id,
      });
      expect(wrongFormat.error.code).toBe('SHOWDOWN_QUIZ_UNAVAILABLE');

      const admin = await asAdmin(t);
      const restore = await setFlags(t, admin, { showdown: false });
      try {
        const off = await c.emit('showdown:queue', { lang: 'ar-EG' });
        expect(off).toMatchObject({
          ok: false,
          error: { code: 'SHOWDOWN_OFF' },
        });
      } finally {
        await restore();
      }
    });
  });

  describe('showdown:queue and showdown:cancel', () => {
    it('cancel takes the player out of the queue', async () => {
      const quiz = await fixtureQuiz(t, 'mcq-4');
      const [a, b] = await users(2);
      const [ac, bc] = [await conn(a), await conn(b)];
      expect(
        await ac.emit('showdown:queue', { lang: 'ar-EG', quizId: quiz.id }),
      ).toEqual({ ok: true, queued: true });
      expect(await t.redis.client.get(waitingKey(a.id))).toBe(
        queueKey(quiz.id),
      );
      expect(await ac.emit('showdown:cancel')).toEqual({
        ok: true,
        cancelled: true,
      });
      expect(await ac.emit('showdown:cancel')).toEqual({
        ok: true,
        cancelled: false,
      });
      expect(await t.redis.client.get(waitingKey(a.id))).toBeNull();
      const lone = await bc.emit('showdown:queue', {
        lang: 'ar-EG',
        quizId: quiz.id,
      });
      expect(lone).toEqual({ ok: true, queued: true });
      expect(await bc.emit('showdown:cancel')).toEqual({
        ok: true,
        cancelled: true,
      });
    });

    it('disconnecting leaves the queue', async () => {
      const quiz = await fixtureQuiz(t, 'mcq-5');
      const [a] = await users(1);
      const c = await conn(a);
      await c.emit('showdown:queue', { lang: 'ar-EG', quizId: quiz.id });
      expect(
        await t.redis.client.zscore(queueKey(quiz.id), a.id),
      ).not.toBeNull();
      c.close();
      for (let i = 0; i < 50; i++) {
        if (!(await t.redis.client.get(waitingKey(a.id)))) break;
        await sleep(50);
      }
      expect(await t.redis.client.get(waitingKey(a.id))).toBeNull();
      expect(await t.redis.client.zscore(queueKey(quiz.id), a.id)).toBeNull();
    });
  });

  describe('pairing', () => {
    it('pairs two players into one room and plays to the podium', async () => {
      const quiz = await fixtureQuiz(t, 'mcq-2');
      const [a, b] = await users(2);
      const [ac, bc] = [await conn(a), await conn(b)];
      const qa = await ac.emit('showdown:queue', {
        lang: 'ar-EG',
        quizId: quiz.id,
      });
      expect(qa).toEqual({ ok: true, queued: true });
      const qb = await bc.emit('showdown:queue', {
        lang: 'ar-EG',
        quizId: quiz.id,
      });
      expect(qb).toMatchObject({
        ok: true,
        queued: true,
        matched: { roomId: expect.any(String), matchId: expect.any(String) },
      });
      const [ma, mb] = await Promise.all([
        ac.waitFor('showdown:matched'),
        bc.waitFor('showdown:matched'),
      ]);
      expect(ma.roomId).toBe(mb.roomId);
      expect(ma.roomId).toBe(qb.matched.roomId);
      expect(ma).toMatchObject({
        quizId: quiz.id,
        isBot: false,
        opponent: { id: b.id },
        code: expect.stringMatching(/^SD/),
      });
      expect(mb.opponent.id).toBe(a.id);
      expect(await t.redis.client.get(waitingKey(a.id))).toBeNull();
      expect(await t.redis.client.zcard(queueKey(quiz.id))).toBe(0);

      const pending = await ac.waitFor(
        'match:pending',
        (e) => e.roomId === ma.roomId,
      );
      expect(pending.matchId).toBe(qb.matched.matchId);
      const ja = await ac.emit('room:join', { roomId: ma.roomId });
      const jb = await bc.emit('room:join', { roomId: mb.roomId });
      expect(ja.ok && jb.ok).toBe(true);
      expect(ja.match).toMatchObject({
        matchId: pending.matchId,
        kind: 'SHOWDOWN',
        hostUserId: a.id,
      });
      expect(ja.snapshot.room.settings).toMatchObject({
        maxPlayers: 2,
        maxSpectators: 0,
        videoEnabled: false,
        allowLateJoin: false,
      });

      const [ra, rb] = await Promise.all([
        playMatch(t, ac, pending.matchId, { delayMs: 150 }),
        playMatch(t, bc, pending.matchId, { delayMs: 150 }),
      ]);
      // Both are asked every question, whoever answers first.
      for (const c of [ac, bc])
        expect(
          eventsOf(c, 'match:item', pending.matchId).map((e) => e.itemIdx),
        ).toEqual([0, 1, 2]);
      expect(ra.podium.standings).toHaveLength(2);
      expect(rb.podium.matchId).toBe(pending.matchId);
      // First right answer takes the item; the other is beaten (or, when
      // the item already locked, too late for the phase).
      for (let idx = 0; idx < 3; idx++) {
        const statuses = [...ra.acks, ...rb.acks]
          .filter((x) => x.itemIdx === idx)
          .map((x) => x.status);
        expect(statuses.filter((s) => s === 'accepted')).toHaveLength(1);
        for (const s of statuses.filter((x) => x !== 'accepted'))
          expect(['beaten', 'wrong_phase']).toContain(s);
      }
      const reveals = ac.events.filter(
        (e) =>
          e.event === 'match:reveal' && e.payload.matchId === pending.matchId,
      );
      for (const r of reveals) {
        const points = r.payload.perPlayer
          .filter((p: any) => p.isCorrect)
          .map((p: any) => p.points)
          .sort((x: number, y: number) => y - x);
        expect(points[0]).toBeGreaterThan(0);
        if (points.length > 1) expect(points[1]).toBe(0);
      }
      const row = await t.prisma.match.findUniqueOrThrow({
        where: { id: pending.matchId },
      });
      expect(row).toMatchObject({ kind: 'SHOWDOWN', status: 'FINISHED' });
      await sleep(300);
      expect(ac.events.some((e) => e.event === 'room:rematch_scheduled')).toBe(
        false,
      );
    }, 60_000);
  });

  describe('a player who drops out for a moment', () => {
    it('joins the room again and gets the rest of the questions', async () => {
      const quiz = await fixtureQuiz(t, 'mcq-3');
      const [a, b] = await users(2);
      const [ac, bc] = [await conn(a), await conn(b)];
      for (const c of [ac, bc])
        await c.emit('showdown:queue', { lang: 'ar-EG', quizId: quiz.id });
      const { roomId } = await ac.waitFor('showdown:matched');
      const { matchId } = await ac.waitFor(
        'match:pending',
        (e) => e.roomId === roomId,
      );
      for (const c of [ac, bc]) await c.emit('room:join', { roomId });
      let back: GameClient | undefined;
      const [, rb] = await Promise.all([
        playMatch(t, ac, matchId, { delayMs: 300, answer: () => null }),
        playMatch(t, bc, matchId, {
          delayMs: 300,
          onQuestion: async (idx, c) => {
            if (idx !== 0 || back) return;
            c.close();
            back = await conn(b);
            const joined = await back.emit('room:join', { roomId });
            expect(joined.match).toMatchObject({ matchId });
            return back;
          },
        }),
      ]);
      expect(rb.client).toBe(back);
      const asked = eventsOf(back!, 'match:item', matchId).map(
        (e) => e.itemIdx,
      );
      expect(asked).toEqual(quiz.doc.items.slice(1).map((_, i) => i + 1));
    }, 120_000);
  });

  describe('bot fallback', () => {
    it('a lone player gets the host bot after the wait', async () => {
      const quiz = await fixtureQuiz(t, 'mcq-3');
      const [a, quitter] = await users(2);
      const ac = await conn(a);
      const qc = await conn(quitter);
      const mcq4 = await fixtureQuiz(t, 'mcq-4');
      await qc.emit('showdown:queue', { lang: 'ar-EG', quizId: mcq4.id });
      await qc.emit('showdown:cancel');

      const q = await ac.emit('showdown:queue', {
        lang: 'ar-EG',
        quizId: quiz.id,
      });
      expect(q).toEqual({ ok: true, queued: true });
      const matched = await ac.waitFor(
        'showdown:matched',
        (e) => e.isBot === true,
        20_000,
      );
      expect(matched).toMatchObject({
        quizId: quiz.id,
        opponent: { id: 'bot', username: 'host_bot' },
      });
      await ac.emit('room:join', { roomId: matched.roomId });
      const pending = await ac.waitFor(
        'match:pending',
        (e) => e.roomId === matched.roomId,
      );
      const r = await playMatch(t, ac, pending.matchId, { delayMs: 150 });
      expect(r.podium.standings).toHaveLength(2);
      const bot = r.podium.standings.find((s: any) => s.isBot);
      expect(bot).toBeDefined();
      expect(r.podium.standings[0].userId).toBe(a.id);
      expect(Object.keys(r.podium.xp)).toEqual([a.id]);
      expect(qc.events.some((e) => e.event === 'showdown:matched')).toBe(false);
      const state = await client(t, a).get(`/rooms/${matched.roomId}`);
      expect(state.body.room.title).toBe('Showdown');
    }, 60_000);
  });
});
