import { randomUUID } from 'crypto';
import { createTestApp, TestApp } from '../kit/app';
import { Actor, client, signUp } from '../kit/actors';
import { connect, GameClient } from '../kit/socket';
import {
  closeAll,
  correctPayload,
  engineConst,
  eventsOf,
  fastPhases,
  fixtureQuiz,
  FixtureQuiz,
  openRoom,
  phasesOf,
  phaseTime,
  playMatch,
  PlayResult,
  sleep,
  wrongPayload,
  quiesce,
} from '../kit/live';
import { removeBank, seedBank } from '../kit/content';

/** Socket-only suite: the REST routes it touches are declared by rooms/modes/quiz files. */
export const COVERS: string[] = [];

const waitPhase = (
  c: GameClient,
  matchId: string,
  phase: string,
  pred: (p: any) => boolean = () => true,
  timeoutMs?: number,
) =>
  c.waitFor(
    'match:phase',
    (p) => p.matchId === matchId && p.phase === phase && pred(p),
    timeoutMs,
  );

async function createMode(
  t: TestApp,
  author: Actor,
  rules: object,
  applicableFormats: string[],
) {
  const res = await client(t, author).post('/modes', {
    name: `Mode ${randomUUID().slice(0, 8)}`,
    rules,
    applicableFormats,
    publish: true,
  });
  if (res.status !== 201)
    throw new Error(`POST /modes ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
}

describe('socket match (e2e)', () => {
  let t: TestApp;
  let restorePhases: () => void;
  let mcq1: FixtureQuiz;
  let mcq2: FixtureQuiz;

  beforeAll(async () => {
    t = await createTestApp();
    restorePhases = fastPhases();
    mcq1 = await fixtureQuiz(t, 'mcq-1');
    mcq2 = await fixtureQuiz(t, 'mcq-2');
  });
  afterAll(async () => {
    await quiesce(t);
    restorePhases();
    await t.close();
  });

  describe('three players, early advance and a mid-match reconnect', () => {
    let s1: Actor, s2: Actor, s3: Actor;
    let p1: GameClient, p2: GameClient, p3: GameClient;
    let roomId: string;
    let matchId: string;
    let startedEv: any;
    let joins: any[];
    let rejoin: any;
    let r1: PlayResult, r2: PlayResult, r3: PlayResult;
    let nonHostStart: any;

    beforeAll(async () => {
      [s1, s2, s3] = await Promise.all([signUp(t), signUp(t), signUp(t)]);
      const res = await client(t, s1).post('/rooms', {
        title: 'Smoke room',
        lang: 'ar-EG',
        settings: { videoEnabled: true },
      });
      const room = res.body.room;
      roomId = room.id;
      [p1, p2, p3] = await Promise.all([
        connect(t, s1.accessToken),
        connect(t, s2.accessToken),
        connect(t, s3.accessToken),
      ]);
      joins = [
        await p1.emit('room:join', { roomId }),
        await p2.emit('room:join', { code: room.code }),
        await p3.emit('room:join', { roomId, inviteCode: room.code }),
      ];
      await p1.waitFor('room:player_joined', (p) => p.player?.userId === s3.id);
      nonHostStart = await p2.emit('room:start', {
        roomId,
        quizId: mcq1.id,
        modeId: 'classic',
      });
      const started = await p1.emit('room:start', {
        roomId,
        quizId: mcq1.id,
        modeId: 'classic',
      });
      if (!started.ok) throw new Error(JSON.stringify(started));
      matchId = started.matchId;
      startedEv = await p2.waitFor(
        'match:started',
        (p) => p.matchId === matchId,
      );
      let wrongFlip = false;
      [r1, r2, r3] = await Promise.all([
        playMatch(t, p1, matchId, { delayMs: 150 }),
        playMatch(t, p2, matchId, {
          delayMs: 400,
          answer: () => (wrongFlip = !wrongFlip),
        }),
        playMatch(t, p3, matchId, {
          delayMs: 250,
          answer: () => false,
          onQuestion: async (idx, c) => {
            if (idx !== 2) return;
            c.close();
            await sleep(300);
            const again = await connect(t, s3.accessToken);
            rejoin = await again.emit('room:join', { roomId });
            p3 = again;
            return again;
          },
        }),
      ]);
      await waitPhase(p1, matchId, 'ENDED');
    }, 120_000);
    afterAll(() => closeAll(p1, p2, p3));

    it('joins by id, by code and by id + invite code', () => {
      expect(joins.map((j) => j.ok)).toEqual([true, true, true]);
      expect(joins[2].snapshot.players).toHaveLength(3);
      expect(
        eventsOf(p1, 'room:player_joined')
          .slice(0, 2)
          .map((e) => e.player.userId),
      ).toEqual([s2.id, s3.id]);
    });

    it('a non-host cannot start', () => {
      expect(nonHostStart.ok).toBe(false);
      expect(nonHostStart.error.code).toBe('NOT_HOST');
    });

    it('match:started carries the quiz, rules, players and item time', () => {
      expect(startedEv.players).toHaveLength(3);
      expect(startedEv.rules.timer).toBeDefined();
      expect(startedEv.itemTimeMs).toBeGreaterThan(0);
      expect(startedEv.quiz).toMatchObject({
        id: mcq1.id,
        format: 'MULTIPLE_CHOICE',
        itemCount: 5,
      });
      expect(startedEv.mode.slug).toBe('classic');
    });

    it('a reconnecting player gets the running match back from room:join', () => {
      expect(rejoin.ok).toBe(true);
      expect(rejoin.match.matchId).toBe(matchId);
      expect(rejoin.match.itemIdx).toBeGreaterThanOrEqual(2);
    });

    it('every client reaches the podium and the always-right player wins', () => {
      for (const r of [r1, r2, r3]) expect(r.podium.matchId).toBe(matchId);
      expect(r1.podium.standings[0].userId).toBe(s1.id);
      expect(r1.podium.standings.map((s: any) => s.rank)).toEqual([1, 2, 3]);
      expect(Object.keys(r1.podium.xp)).toHaveLength(3);
    });

    it('phases run STARTING → ROUND_INTRO → QUESTION → LOCKED → REVEAL → PODIUM', () => {
      const phases = phasesOf(p1, matchId);
      expect(phases[0]).toBe('STARTING');
      for (const ph of ['ROUND_INTRO', 'QUESTION', 'LOCKED', 'REVEAL'])
        expect(phases).toContain(ph);
      expect(phases[phases.length - 2]).toBe('PODIUM');
      expect(phases[phases.length - 1]).toBe('ENDED');
    });

    it('match event seq is strictly increasing', () => {
      const seqs = p1.events
        .filter(
          (e) =>
            e.payload?.matchId === matchId && typeof e.payload.seq === 'number',
        )
        .map((e) => e.payload.seq as number);
      expect(seqs.length).toBeGreaterThan(10);
      seqs.forEach((s, i) => i && expect(s).toBeGreaterThan(seqs[i - 1]));
    });

    it('five reveals, each with every player in perPlayer', () => {
      const reveals = eventsOf(p1, 'match:reveal', matchId);
      expect(reveals).toHaveLength(5);
      for (const r of reveals)
        expect(r.perPlayer.length).toBeGreaterThanOrEqual(2);
      for (const r of reveals) {
        const mine = r.perPlayer.find((x: any) => x.userId === s1.id);
        expect(mine.isCorrect).toBe(true);
        expect(mine.points).toBeGreaterThan(0);
      }
    });

    it('match:item never leaks the answer', () => {
      const items = eventsOf(p1, 'match:item', matchId);
      expect(items).toHaveLength(5);
      for (const i of items) {
        expect(i.item.answer).toBeUndefined();
        expect(i.item.input.correctOptionId).toBeUndefined();
        expect(i.item.input.correct).toBeUndefined();
        expect(i.timeLimitMs).toBe(startedEv.itemTimeMs);
      }
    });

    it('answers are accepted', () => {
      expect(r1.acks.map((a) => a.status)).toEqual(Array(5).fill('accepted'));
    });

    it('advances early once everyone answered', () => {
      const q = p1.events.find(
        (e) => e.event === 'match:phase' && e.payload.phase === 'QUESTION',
      )!;
      const l = p1.events.find(
        (e) => e.event === 'match:phase' && e.payload.phase === 'LOCKED',
      )!;
      expect(l.at - q.at).toBeLessThan(startedEv.itemTimeMs - 1000);
    });

    it('emits host lines and answer counts', () => {
      expect(eventsOf(p1, 'match:host_line', matchId).length).toBeGreaterThan(
        0,
      );
      const counts = eventsOf(p1, 'match:answer_count', matchId);
      expect(counts.length).toBeGreaterThan(0);
      expect(counts[0]).toMatchObject({ itemIdx: 0 });
      expect(counts[0].total).toBeGreaterThanOrEqual(2);
    });

    it('REST snapshot after the match and the room is open again', async () => {
      const snap = await client(t, s1).get(`/matches/${matchId}`);
      expect(snap.status).toBe(200);
      expect(['PODIUM', 'ENDED']).toContain(snap.body.phase);
      const room = await client(t, s1).get(`/rooms/${roomId}`);
      expect(room.body.room.status).toBe('OPEN');
      expect(room.body.room.currentMatchId).toBeNull();
      const row = await t.prisma.match.findUniqueOrThrow({
        where: { id: matchId },
        include: { players: true },
      });
      expect(row.status).toBe('FINISHED');
      expect(row.players.find((p) => p.userId === s1.id)?.finalRank).toBe(1);
      expect(await t.prisma.answer.count({ where: { matchId } })).toBe(
        r1.acks.length +
          r2.acks.filter((a) => a.status === 'accepted').length +
          r3.acks.filter((a) => a.status === 'accepted').length,
      );
    });
  });

  describe('every format plays to the podium', () => {
    const fixtures: Array<[string, string]> = [
      ['CLASSIC', 'classic-5'],
      ['MULTIPLE_CHOICE', 'mcq-5'],
      ['CLICKABLE', 'clickable-4'],
      ['PICTURE_CLICK', 'pictureclick-4'],
      ['MAP', 'map-5'],
      ['GRID', 'grid-1'],
      ['ORDER_UP', 'orderup-3'],
      ['SORTABLE', 'sortable-1'],
      ['SLIDESHOW', 'slideshow-2'],
      ['PICTURE_BOX', 'picturebox-3'],
    ];
    let host: Actor, rival: Actor;
    let hc: GameClient, rc: GameClient;
    let roomId: string;

    beforeAll(async () => {
      [host, rival] = await Promise.all([signUp(t), signUp(t)]);
      const room = await openRoom(t, host, [rival]);
      roomId = room.roomId;
      [hc, rc] = room.clients;
    });
    afterAll(() => closeAll(hc, rc));

    it.each(fixtures)(
      '%s (%s): right answers score, wrong ones do not',
      async (format, name) => {
        const quiz = await fixtureQuiz(t, name);
        expect(quiz.format).toBe(format);
        const started = await hc.emit('room:start', {
          roomId,
          quizId: quiz.id,
          modeId: 'classic',
        });
        expect(started.ok).toBe(true);
        const matchId = started.matchId as string;
        const [rh, rr] = await Promise.all([
          playMatch(t, hc, matchId, { delayMs: 150 }),
          playMatch(t, rc, matchId, { delayMs: 300, answer: () => false }),
        ]);
        const itemCount = quiz.doc.items.filter((i) => !i.extra).length;
        expect(rh.acks.map((a) => a.status)).toEqual(
          Array(itemCount).fill('accepted'),
        );
        expect(rr.acks.every((a) => a.status === 'accepted')).toBe(true);
        const reveals = eventsOf(hc, 'match:reveal', matchId);
        expect(reveals).toHaveLength(itemCount);
        for (const r of reveals) {
          const me = r.perPlayer.find((x: any) => x.userId === host.id);
          const them = r.perPlayer.find((x: any) => x.userId === rival.id);
          expect(me.isCorrect).toBe(true);
          expect(them.isCorrect).toBe(false);
          expect(r.correct).toBeDefined();
        }
        if (format === 'PICTURE_BOX') {
          // Each item preloads the same full picture set, so the preload
          // never singles out the box being asked about.
          const ids = (p: any) =>
            (p.preload as Array<{ id: string }>).map((m) => m.id).sort();
          const items = eventsOf(hc, 'match:item', matchId);
          expect(items.length).toBe(itemCount);
          const all = ids(items[0]);
          expect(all.length).toBe((quiz.doc.media ?? []).length);
          for (const it of items) expect(ids(it)).toEqual(all);
          for (const r of reveals) expect(all).toContain(r.correct.mediaId);
        }
        const [first, second] = rh.podium.standings;
        expect(first).toMatchObject({ userId: host.id, rank: 1 });
        expect(first.score).toBeGreaterThan(0);
        expect(second).toMatchObject({ userId: rival.id, score: 0 });
        await waitPhase(hc, matchId, 'ENDED');
      },
      60_000,
    );
  });

  describe('match:answer', () => {
    let s1: Actor, s2: Actor, s3: Actor;
    let p1: GameClient, p2: GameClient, spec: GameClient;
    let matchId: string;

    beforeAll(async () => {
      [s1, s2, s3] = await Promise.all([signUp(t), signUp(t), signUp(t)]);
      const room = await openRoom(t, s1, [s2, s3], {
        settings: { maxPlayers: 2 },
      });
      [p1, p2, spec] = room.clients;
      expect(room.joins[2].snapshot.me.role).toBe('SPECTATOR');
      const started = await p1.emit('room:start', {
        roomId: room.roomId,
        quizId: mcq2.id,
        modeId: 'classic',
      });
      matchId = started.matchId;
    });
    afterAll(() => closeAll(p1, p2, spec));

    it('walks through every answer status of one item', async () => {
      const intro = await waitPhase(p1, matchId, 'ROUND_INTRO');
      const early = await p1.emit('match:answer', {
        matchId,
        itemIdx: 0,
        seq: intro.phaseSeq,
        answerId: randomUUID(),
        payload: { optionId: 'x' },
      });
      expect(early).toEqual({ ok: true, status: 'wrong_phase' });

      const q = await waitPhase(p1, matchId, 'QUESTION');
      await sleep(150);
      const order = (
        await t.prisma.match.findUniqueOrThrow({ where: { id: matchId } })
      ).itemOrder as string[];
      const item = mcq2.doc.items.find((i) => i.id === order[0])!;
      const body = (extra: object = {}) => ({
        matchId,
        itemIdx: 0,
        seq: q.phaseSeq,
        answerId: randomUUID(),
        payload: correctPayload(mcq2.doc, item),
        ...extra,
      });

      expect(
        await p1.emit('match:answer', body({ seq: q.phaseSeq - 1 })),
      ).toEqual({ ok: true, status: 'wrong_phase' });
      expect(await p1.emit('match:answer', body({ itemIdx: 1 }))).toEqual({
        ok: true,
        status: 'wrong_phase',
      });
      expect(await spec.emit('match:answer', body())).toEqual({
        ok: true,
        status: 'not_player',
      });

      const first = await p1.emit('match:answer', body());
      expect(first).toMatchObject({ ok: true, status: 'accepted' });
      expect(typeof first.serverMs).toBe('number');
      const again = await p1.emit(
        'match:answer',
        body({ payload: wrongPayload(mcq2.doc, item) }),
      );
      expect(again).toEqual({
        ok: true,
        status: 'dup',
        serverMs: first.serverMs,
      });
      const count = await spec.waitFor(
        'match:answer_count',
        (p) => p.matchId === matchId && p.itemIdx === 0,
      );
      expect(count).toMatchObject({ answered: 1, total: 2 });

      const mine = await p1.emit('match:resync', { matchId });
      expect(mine.snapshot.myAnswer).toMatchObject({
        isCorrect: true,
        serverMs: first.serverMs,
      });

      expect(
        await p2.emit(
          'match:answer',
          body({ payload: wrongPayload(mcq2.doc, item) }),
        ),
      ).toMatchObject({ ok: true, status: 'accepted' });
      await waitPhase(p1, matchId, 'LOCKED', (p) => p.itemIdx === 0);
      await waitPhase(p1, matchId, 'REVEAL', (p) => p.itemIdx === 0);
      expect(
        await p1.emit('match:answer', body({ answerId: randomUUID() })),
      ).toEqual({ ok: true, status: 'wrong_phase' });
      const reveal = await spec.waitFor(
        'match:reveal',
        (p) => p.matchId === matchId && p.itemIdx === 0,
      );
      expect(reveal.correct).toEqual({ optionId: item.input.correctOptionId });
      expect(
        reveal.perPlayer.map((x: any) => [x.userId, x.isCorrect]).sort(),
      ).toEqual(
        [
          [s1.id, true],
          [s2.id, false],
        ].sort(),
      );
    });

    it('rejects malformed payloads and unknown matches', async () => {
      // The previous test drained this socket's answer bucket (5 per second).
      await sleep(1200);
      const missing = await p1.emit('match:answer', { matchId });
      expect(missing.ok).toBe(false);
      expect(missing.error.code).toBe('BAD_REQUEST');
      expect(missing.error.details).toEqual([
        'matchId, itemIdx, seq, answerId, payload required',
      ]);
      const badTypes = await p1.emit('match:answer', {
        matchId,
        itemIdx: '0',
        seq: 1,
        answerId: 'a',
        payload: {},
      });
      expect(badTypes.error.code).toBe('BAD_REQUEST');
      const unknown = await p1.emit('match:answer', {
        matchId: randomUUID(),
        itemIdx: 0,
        seq: 1,
        answerId: randomUUID(),
        payload: { optionId: 'x' },
      });
      expect(unknown).toMatchObject({
        ok: false,
        error: { code: 'MATCH_NOT_FOUND' },
      });
    });

    it('buzz and wager are no-ops outside their modes', async () => {
      const q = await waitPhase(
        p1,
        matchId,
        'QUESTION',
        (p) => p.itemIdx === 1,
      );
      expect(
        await p1.emit('match:buzz', { matchId, itemIdx: q.itemIdx }),
      ).toEqual({ ok: true, status: 'wrong_phase' });
      expect(
        await p1.emit('match:wager', {
          matchId,
          itemIdx: q.itemIdx,
          points: 100,
        }),
      ).toEqual({ ok: true, accepted: false, wager: null });
    });

    it('rate-limits answer floods per socket', async () => {
      const acks = await Promise.all(
        Array.from({ length: 10 }, () =>
          p2.emit('match:answer', {
            matchId: randomUUID(),
            itemIdx: 0,
            seq: 1,
            answerId: randomUUID(),
            payload: { optionId: 'x' },
          }),
        ),
      );
      const limited = acks.filter((a) => a.error?.code === 'RATE_LIMITED');
      expect(limited.length).toBeGreaterThan(0);
      expect(limited[0].error.message).toEqual(expect.any(String));
    });

    it('the match still finishes', async () => {
      await Promise.all([
        playMatch(t, p1, matchId, { fromItem: 1 }),
        playMatch(t, p2, matchId, { fromItem: 1, delayMs: 300 }),
      ]);
    });
  });

  describe('leaving the app (match:focus)', () => {
    let s1: Actor, s2: Actor;
    let p1: GameClient, p2: GameClient;
    let matchId: string;

    beforeAll(async () => {
      [s1, s2] = await Promise.all([signUp(t), signUp(t)]);
      const room = await openRoom(t, s1, [s2]);
      [p1, p2] = room.clients;
      const started = await p1.emit('room:start', {
        roomId: room.roomId,
        quizId: mcq2.id,
        modeId: 'classic',
      });
      matchId = started.matchId;
    });
    afterAll(() => closeAll(p1, p2));

    it('a player who leaves an open question loses it, and the room is told', async () => {
      const intro = await waitPhase(p1, matchId, 'ROUND_INTRO');
      // Before the question opens nothing is lost.
      expect(await p1.emit('match:focus', { matchId, focused: false })).toEqual(
        { ok: true, leftApp: false, forfeited: false },
      );

      const q = await waitPhase(p1, matchId, 'QUESTION');
      expect(q.phaseSeq).toBeGreaterThan(intro.phaseSeq);
      expect(await p1.emit('match:focus', { matchId, focused: false })).toEqual(
        { ok: true, leftApp: true, forfeited: true },
      );
      const told = await p2.waitFor(
        'match:left_app',
        (e) => e.matchId === matchId,
      );
      expect(told).toMatchObject({
        itemIdx: q.itemIdx,
        userId: s1.id,
        forfeited: true,
      });

      const order = (
        await t.prisma.match.findUniqueOrThrow({ where: { id: matchId } })
      ).itemOrder as string[];
      const item = mcq2.doc.items.find((i) => i.id === order[q.itemIdx])!;
      expect(
        await p1.emit('match:answer', {
          matchId,
          itemIdx: q.itemIdx,
          seq: q.phaseSeq,
          answerId: randomUUID(),
          payload: correctPayload(mcq2.doc, item),
        }),
      ).toEqual({ ok: true, status: 'locked' });

      const snap = await p1.emit('match:resync', { matchId });
      expect(snap.snapshot.leftApp).toEqual([s1.id]);
      expect(snap.snapshot.myLockedOut).toBe(true);
      // Coming back changes nothing, and says it once.
      expect(
        await p1.emit('match:focus', { matchId, focused: true, awayMs: 3000 }),
      ).toEqual({ ok: true, leftApp: true, forfeited: true });
      expect(eventsOf(p2, 'match:left_app', matchId)).toHaveLength(1);

      // The one player who may still answer closes the question.
      await p2.emit('match:answer', {
        matchId,
        itemIdx: q.itemIdx,
        seq: q.phaseSeq,
        answerId: randomUUID(),
        payload: correctPayload(mcq2.doc, item),
      });
      await waitPhase(p1, matchId, 'LOCKED', (p) => p.itemIdx === q.itemIdx);
      const reveal = await p1.waitFor(
        'match:reveal',
        (e) => e.matchId === matchId && e.itemIdx === q.itemIdx,
      );
      const mine = reveal.perPlayer.find((r: any) => r.userId === s1.id);
      expect(mine?.points ?? 0).toBe(0);
    });

    it('the next question is open to them again, and the match finishes', async () => {
      const q = await waitPhase(
        p1,
        matchId,
        'QUESTION',
        (p) => p.itemIdx === 1,
      );
      expect(
        (await p1.emit('match:resync', { matchId })).snapshot.leftApp,
      ).toEqual([]);
      await Promise.all([
        playMatch(t, p1, matchId, { fromItem: q.itemIdx }),
        playMatch(t, p2, matchId, { fromItem: q.itemIdx, delayMs: 300 }),
      ]);
    });

    it('rejects a body without a boolean', async () => {
      expect(
        await p1.emit('match:focus', { matchId, focused: 'no' }),
      ).toMatchObject({ ok: false, error: { code: 'BAD_REQUEST' } });
    });
  });

  describe('buzzer mode', () => {
    it('first buzz wins, a wrong buzz locks out, a right one locks the item', async () => {
      const [s1, s2] = await Promise.all([signUp(t), signUp(t)]);
      const room = await openRoom(t, s1, [s2]);
      const [p1, p2] = room.clients;
      try {
        const started = await p1.emit('room:start', {
          roomId: room.roomId,
          quizId: mcq2.id,
          modeId: 'buzzer',
        });
        const matchId = started.matchId as string;
        const intro = await waitPhase(p1, matchId, 'ROUND_INTRO');
        expect(await p1.emit('match:buzz', { matchId, itemIdx: 0 })).toEqual({
          ok: true,
          status: 'wrong_phase',
        });
        const q = await waitPhase(p1, matchId, 'QUESTION');
        expect(intro.itemIdx).toBe(0);
        await sleep(150);
        const order = (
          await t.prisma.match.findUniqueOrThrow({ where: { id: matchId } })
        ).itemOrder as string[];
        const item = mcq2.doc.items.find((i) => i.id === order[0])!;
        const answer = (c: GameClient, right: boolean) =>
          c.emit('match:answer', {
            matchId,
            itemIdx: 0,
            seq: q.phaseSeq,
            answerId: randomUUID(),
            payload: right
              ? correctPayload(mcq2.doc, item)
              : wrongPayload(mcq2.doc, item),
          });

        expect(await answer(p2, true)).toEqual({ ok: true, status: 'locked' });
        expect(await p1.emit('match:buzz', { matchId, itemIdx: 1 })).toEqual({
          ok: true,
          status: 'wrong_phase',
        });
        expect(await p1.emit('match:buzz', { matchId, itemIdx: 0 })).toEqual({
          ok: true,
          status: 'won',
        });
        expect(await p2.emit('match:buzz', { matchId, itemIdx: 0 })).toEqual({
          ok: true,
          status: 'lost',
        });
        const winner = await p2.waitFor(
          'match:buzz_winner',
          (p) => p.matchId === matchId,
        );
        expect(winner).toMatchObject({ itemIdx: 0, userId: s1.id });

        expect(await answer(p1, false)).toMatchObject({ status: 'accepted' });
        expect(await p1.emit('match:buzz', { matchId, itemIdx: 0 })).toEqual({
          ok: true,
          status: 'locked',
        });
        expect(await p2.emit('match:buzz', { matchId, itemIdx: 0 })).toEqual({
          ok: true,
          status: 'won',
        });
        const t0 = Date.now();
        expect(await answer(p2, true)).toMatchObject({ status: 'accepted' });
        await waitPhase(p1, matchId, 'LOCKED', (p) => p.itemIdx === 0);
        expect(Date.now() - t0).toBeLessThan(2000);
        const reveal = await p1.waitFor(
          'match:reveal',
          (p) => p.matchId === matchId && p.itemIdx === 0,
        );
        const by = new Map(
          reveal.perPlayer.map((x: any) => [x.userId, x.isCorrect]),
        );
        expect(by.get(s1.id)).toBe(false);
        expect(by.get(s2.id)).toBe(true);

        // The lockout resets on the next item; buzz then answer to finish.
        const playBuzz = async (c: GameClient, buzzFirst: boolean) =>
          playMatch(t, c, matchId, {
            fromItem: 1,
            delayMs: 150,
            onQuestion: async (idx, cl) => {
              if (buzzFirst)
                await cl.emit('match:buzz', { matchId, itemIdx: idx });
            },
            answer: () => (buzzFirst ? true : null),
          });
        const [r1] = await Promise.all([
          playBuzz(p1, true),
          playBuzz(p2, false),
        ]);
        expect(r1.acks.map((a) => a.status)).toEqual(['accepted', 'accepted']);
      } finally {
        closeAll(p1, p2);
      }
    }, 60_000);
  });

  describe('wager mode', () => {
    it('clamps wagers to the score, pays them out and refuses late changes', async () => {
      const [s1, s2] = await Promise.all([signUp(t), signUp(t)]);
      const mode = await createMode(
        t,
        s1,
        {
          timer: { kind: 'perItem', seconds: 10 },
          wager: { enabled: true, min: 100, max: 1000 },
        },
        ['MULTIPLE_CHOICE'],
      );
      const room = await openRoom(t, s1, [s2]);
      const [p1, p2] = room.clients;
      try {
        const started = await p1.emit('room:start', {
          roomId: room.roomId,
          quizId: mcq2.id,
          modeId: mode.id,
        });
        const matchId = started.matchId as string;
        await waitPhase(p1, matchId, 'ROUND_INTRO', (p) => p.itemIdx === 0);
        // Nothing to lose yet: the wager floors at the mode minimum.
        expect(
          await p1.emit('match:wager', { matchId, itemIdx: 0, points: 900 }),
        ).toEqual({ ok: true, accepted: true, wager: 100 });
        expect(
          await p1.emit('match:wager', { matchId, itemIdx: 1, points: 900 }),
        ).toEqual({ ok: true, accepted: false, wager: null });

        const plan: Record<number, boolean> = { 0: true, 1: true, 2: false };
        const wagers: any[] = [];
        const afterAnswering: any[] = [];
        const [r1] = await Promise.all([
          playMatch(t, p1, matchId, {
            onQuestion: async (idx, c) => {
              if (idx === 0) return;
              wagers.push(
                await c.emit('match:wager', {
                  matchId,
                  itemIdx: idx,
                  points: 5000,
                }),
              );
            },
            answer: (_i, idx) => plan[idx],
            afterAnswer: async (idx, c) => {
              afterAnswering.push(
                await c.emit('match:wager', {
                  matchId,
                  itemIdx: idx,
                  points: 100,
                }),
              );
            },
            delayMs: 150,
          }),
          playMatch(t, p2, matchId, { answer: () => false, delayMs: 300 }),
        ]);
        expect(wagers).toEqual([
          { ok: true, accepted: true, wager: 100 },
          { ok: true, accepted: true, wager: 200 },
        ]);
        const reveals = eventsOf(p1, 'match:reveal', matchId);
        const pts = reveals.map(
          (r) => r.perPlayer.find((x: any) => x.userId === s1.id).points,
        );
        expect(pts).toEqual([100, 100, -200]);
        expect(
          r1.podium.standings.find((s: any) => s.userId === s1.id).score,
        ).toBe(0);
        expect(afterAnswering.map((a) => a.accepted)).toEqual([
          false,
          false,
          false,
        ]);
      } finally {
        closeAll(p1, p2);
      }
    }, 60_000);
  });

  describe('match:media_ready', () => {
    it('starts the question as soon as every player has the media', async () => {
      const [s1, s2] = await Promise.all([signUp(t), signUp(t)]);
      const room = await openRoom(t, s1, [s2]);
      const [p1, p2] = room.clients;
      // The question has a picture, so its intro may take the longer wait.
      const restoreIntro = phaseTime('ROUND_INTRO_MEDIA', 10_000);
      try {
        const started = await p1.emit('room:start', {
          roomId: room.roomId,
          quizId: mcq2.id,
          modeId: 'classic',
        });
        const matchId = started.matchId as string;
        const intro = await waitPhase(
          p1,
          matchId,
          'ROUND_INTRO',
          (p) => p.itemIdx === 0,
          5000,
        );
        restoreIntro();
        expect(intro.endsAt - intro.startedAt).toBe(10_000);
        expect(
          await p1.emit('match:media_ready', { matchId, itemIdx: 1 }),
        ).toEqual({ ok: true });
        expect(
          await p1.emit('match:media_ready', { matchId, itemIdx: 0 }),
        ).toEqual({ ok: true });
        await sleep(300);
        expect(phasesOf(p1, matchId)).not.toContain('QUESTION');
        const t0 = Date.now();
        expect(
          await p2.emit('match:media_ready', { matchId, itemIdx: 0 }),
        ).toEqual({ ok: true });
        await waitPhase(p1, matchId, 'QUESTION', (p) => p.itemIdx === 0, 3000);
        expect(Date.now() - t0).toBeLessThan(2000);
        expect(
          await p1.emit('match:media_ready', {
            matchId: randomUUID(),
            itemIdx: 0,
          }),
        ).toEqual({ ok: true });
        await Promise.all([
          playMatch(t, p1, matchId),
          playMatch(t, p2, matchId, { delayMs: 300 }),
        ]);
      } finally {
        restoreIntro();
        closeAll(p1, p2);
      }
    }, 60_000);
  });

  describe('match:resync', () => {
    it('returns the full snapshot for the caller', async () => {
      const [s1, s2] = await Promise.all([signUp(t), signUp(t)]);
      const room = await openRoom(t, s1, [s2]);
      const [p1, p2] = room.clients;
      try {
        const started = await p1.emit('room:start', {
          roomId: room.roomId,
          quizId: mcq2.id,
          modeId: 'classic',
        });
        const matchId = started.matchId as string;
        const q = await waitPhase(p1, matchId, 'QUESTION');
        const ack = await p2.emit('match:resync', { matchId, lastSeq: 0 });
        expect(ack.ok).toBe(true);
        const snap = ack.snapshot;
        expect(snap).toMatchObject({
          matchId,
          phase: 'QUESTION',
          phaseSeq: q.phaseSeq,
          questionSeq: q.phaseSeq,
          itemIdx: 0,
          itemCount: 3,
          hostUserId: s1.id,
          kind: 'ROOM',
          quizId: mcq2.id,
          myAnswer: null,
          answered: 0,
          teams: null,
          bingo: null,
          reveal: null,
        });
        expect(snap.item.id).toBeDefined();
        expect(snap.item.input.correctOptionId).toBeUndefined();
        expect(snap.players.map((p: any) => p.userId).sort()).toEqual(
          [s1.id, s2.id].sort(),
        );
        expect(snap.standings).toHaveLength(2);
        expect(snap.seq).toBeGreaterThan(0);
        expect(snap.itemTimeMs).toBeGreaterThan(0);
        expect(snap.rules.timer).toBeDefined();
        expect(
          await p2.emit('match:resync', { matchId: randomUUID() }),
        ).toMatchObject({ ok: false, error: { code: 'MATCH_NOT_FOUND' } });
        await Promise.all([
          playMatch(t, p1, matchId),
          playMatch(t, p2, matchId, { delayMs: 300 }),
        ]);
        const after = await p2.emit('match:resync', { matchId });
        expect(['PODIUM', 'ENDED']).toContain(after.snapshot.phase);
        expect(after.snapshot.item).toBeNull();
      } finally {
        closeAll(p1, p2);
      }
    }, 60_000);
  });

  describe('disconnect and pause', () => {
    it('pauses when every player drops and resumes the same item on rejoin', async () => {
      const [s1, s2, s3] = await Promise.all([signUp(t), signUp(t), signUp(t)]);
      const room = await openRoom(t, s1, [s2, s3], {
        settings: { maxPlayers: 2 },
      });
      let [p1, p2] = room.clients;
      const watcher = room.clients[2];
      try {
        const started = await p1.emit('room:start', {
          roomId: room.roomId,
          quizId: mcq2.id,
          modeId: 'classic',
        });
        const matchId = started.matchId as string;
        await waitPhase(watcher, matchId, 'QUESTION', (p) => p.itemIdx === 0);
        p2.close();
        const presence = await watcher.waitFor(
          'room:presence',
          (p) => p.userId === s2.id,
        );
        expect(presence.connected).toBe(false);
        expect(phasesOf(watcher, matchId)).not.toContain('PAUSED');
        p1.close();
        const paused = await waitPhase(watcher, matchId, 'PAUSED');
        expect(paused.itemIdx).toBe(0);
        const rest = await client(t, s3).get(`/matches/${matchId}`);
        expect(rest.body.phase).toBe('PAUSED');
        expect(
          rest.body.players
            .filter((p: any) => p.role === 'PLAYER')
            .map((p: any) => p.connected),
        ).toEqual([false, false]);

        p1 = await connect(t, s1.accessToken);
        const back = await p1.emit('room:join', { roomId: room.roomId });
        expect(back.ok).toBe(true);
        const resumed = await waitPhase(
          watcher,
          matchId,
          'ROUND_INTRO',
          (p) => p.phaseSeq > paused.phaseSeq,
        );
        expect(resumed.itemIdx).toBe(0);
        p2 = await connect(t, s2.accessToken);
        await p2.emit('room:join', { roomId: room.roomId });
        await Promise.all([
          playMatch(t, p1, matchId),
          playMatch(t, p2, matchId, { delayMs: 300 }),
        ]);
      } finally {
        closeAll(p1, p2, watcher);
      }
    }, 60_000);

    it('aborts a paused match once the pause runs out', async () => {
      const restore = engineConst('PAUSE_ABORT_MS', 1500);
      const [s1, s2] = await Promise.all([signUp(t), signUp(t)]);
      const room = await openRoom(t, s1, [s2], {
        settings: { maxPlayers: 2 },
      });
      const [p1, watcher] = room.clients;
      try {
        const promo = await p1.emit('room:promote', {
          roomId: room.roomId,
          userId: s2.id,
          role: 'SPECTATOR',
        });
        expect(promo.ok).toBe(true);
        const started = await p1.emit('room:start', {
          roomId: room.roomId,
          quizId: mcq2.id,
          modeId: 'classic',
        });
        const matchId = started.matchId as string;
        await waitPhase(watcher, matchId, 'QUESTION');
        p1.close();
        await waitPhase(watcher, matchId, 'PAUSED');
        await waitPhase(watcher, matchId, 'ABORTED', undefined, 8000);
        // The phase event goes out before the row is written.
        let status = '';
        for (let i = 0; i < 50 && status !== 'ABORTED'; i++) {
          const row = await t.prisma.match.findUniqueOrThrow({
            where: { id: matchId },
          });
          status = row.status;
          if (status !== 'ABORTED')
            await new Promise((r) => setTimeout(r, 100));
        }
        expect(status).toBe('ABORTED');
        const state = await client(t, s2).get(`/rooms/${room.roomId}`);
        expect(state.body.room.status).toBe('OPEN');
        expect(state.body.room.currentMatchId).toBeNull();
      } finally {
        restore();
        closeAll(p1, watcher);
      }
    }, 30_000);
  });

  describe('leaderboard, podium and recap', () => {
    it('shows a leaderboard after each round of five, awards and an AI recap', async () => {
      const quiz = await fixtureQuiz(t, 'classic-1');
      const [s1, s2] = await Promise.all([signUp(t), signUp(t)]);
      const xpBefore = (
        await t.prisma.user.findUniqueOrThrow({ where: { id: s1.id } })
      ).xp;
      t.ai.respondWith(() => ({
        recap: 'A close one.',
        awards: [{ name: 'p1', title: 'Rocket' }],
      }));
      const room = await openRoom(t, s1, [s2]);
      const [p1, p2] = room.clients;
      try {
        const started = await p1.emit('room:start', {
          roomId: room.roomId,
          quizId: quiz.id,
          modeId: 'classic',
        });
        const matchId = started.matchId as string;
        const [r1] = await Promise.all([
          playMatch(t, p1, matchId),
          playMatch(t, p2, matchId, {
            delayMs: 300,
            answer: (_i, idx) => idx % 2 === 0,
          }),
        ]);
        const boards = eventsOf(p1, 'match:leaderboard', matchId);
        expect(boards).toHaveLength(1);
        expect(boards[0]).toMatchObject({ roundIdx: 0, teams: null });
        expect(boards[0].standings[0].userId).toBe(s1.id);
        const phases = phasesOf(p1, matchId);
        expect(phases.indexOf('LEADERBOARD')).toBeGreaterThan(0);

        const podium = r1.podium;
        expect(podium.recapPending).toBe(true);
        expect(podium.teams).toBeNull();
        expect(podium.awards.map((a: any) => a.key).sort()).toEqual([
          'fastest_thumb',
          'on_fire',
          'sharpshooter',
        ]);
        expect(
          podium.awards.find((a: any) => a.key === 'sharpshooter'),
        ).toMatchObject({ userId: s1.id, value: 100 });
        expect(podium.awards.find((a: any) => a.key === 'on_fire').value).toBe(
          6,
        );
        const xp = podium.xp[s1.id];
        expect(xp).toBe(
          Math.min(
            200,
            Math.max(5, Math.round(podium.standings[0].score / 50)),
          ),
        );

        const recap = await p2.waitFor(
          'match:recap',
          (p) => p.matchId === matchId,
          10_000,
        );
        expect(recap.recap).toBe('A close one.');
        const row = await t.prisma.match.findUniqueOrThrow({
          where: { id: matchId },
          include: { players: true },
        });
        expect(row.recap).toMatchObject({ recap: 'A close one.' });
        expect(row.players.find((p) => p.userId === s1.id)).toMatchObject({
          finalRank: 1,
          xpAwarded: xp,
          bestStreak: 6,
        });
        const xpAfter = (
          await t.prisma.user.findUniqueOrThrow({ where: { id: s1.id } })
        ).xp;
        // Badges unlocked by the match may add their own XP on top.
        expect(xpAfter - xpBefore).toBeGreaterThanOrEqual(xp);
      } finally {
        t.ai.respondWith(null);
        closeAll(p1, p2);
      }
    }, 60_000);
  });

  describe('sudden death', () => {
    it('knocks out a wrong answer and keeps the match going without them', async () => {
      const [s1, s2] = await Promise.all([signUp(t), signUp(t)]);
      const room = await openRoom(t, s1, [s2]);
      const [p1, p2] = room.clients;
      try {
        const started = await p1.emit('room:start', {
          roomId: room.roomId,
          quizId: mcq2.id,
          modeId: 'sudden-death',
        });
        const matchId = started.matchId as string;
        const [r1, r2] = await Promise.all([
          playMatch(t, p1, matchId),
          playMatch(t, p2, matchId, { answer: () => false, delayMs: 300 }),
        ]);
        const out = await p1.waitFor(
          'match:player_eliminated',
          (p) => p.matchId === matchId,
        );
        expect(out).toMatchObject({ userId: s2.id, itemIdx: 0 });
        expect(r2.acks.map((a) => a.status)).toEqual([
          'accepted',
          'not_player',
          'not_player',
        ]);
        expect(r1.acks.every((a) => a.status === 'accepted')).toBe(true);
        expect(
          r1.podium.standings.find((s: any) => s.userId === s2.id).eliminated,
        ).toBe(true);
      } finally {
        closeAll(p1, p2);
      }
    }, 60_000);
  });

  describe('promote mid-match and auto-rematch', () => {
    it('a promoted spectator scores from now on and the room rematches itself', async () => {
      const [s1, s2, s3] = await Promise.all([signUp(t), signUp(t), signUp(t)]);
      const room = await openRoom(t, s1, [s2, s3], {
        title: 'Rematch room',
        settings: { maxPlayers: 2, autoRematch: true },
      });
      const [p1, p2, p3] = room.clients;
      try {
        expect(room.joins[2].snapshot.me.role).toBe('SPECTATOR');
        const st = await p1.emit('room:start', {
          roomId: room.roomId,
          quizId: mcq1.id,
          modeId: 'classic',
        });
        expect(st.ok).toBe(true);
        const matchId = st.matchId as string;
        await waitPhase(p1, matchId, 'QUESTION', (p) => p.itemIdx === 0);
        const promoteAt = Date.now();
        const widen = await p1.emit('room:settings', {
          roomId: room.roomId,
          patch: { maxPlayers: 3 },
        });
        const promo = await p1.emit('room:promote', {
          roomId: room.roomId,
          userId: s3.id,
          role: 'PLAYER',
        });
        expect(widen.ok).toBe(true);
        expect(promo).toEqual({ ok: true, role: 'PLAYER' });
        const roleEv = await p3.waitFor(
          'match:player_joined',
          (p) => p.matchId === matchId && p.userId === s3.id,
          5000,
        );
        expect(roleEv).toMatchObject({ role: 'PLAYER', joinedAtItem: 0 });
        const roomRole = await p1.waitFor(
          'room:role_changed',
          (p) => p.userId === s3.id,
        );
        expect(roomRole.role).toBe('PLAYER');

        let flip = false;
        const [, , r3] = await Promise.all([
          playMatch(t, p1, matchId, { delayMs: 150 }),
          playMatch(t, p2, matchId, {
            delayMs: 300,
            answer: () => (flip = !flip),
          }),
          playMatch(t, p3, matchId, { delayMs: 400, answer: () => false }),
        ]);
        const late = r3.acks.filter((a) => a.at >= promoteAt);
        expect(late.map((a) => a.status)).toContain('accepted');
        const standings = r3.podium.standings;
        expect(standings).toHaveLength(3);
        expect(standings[0].userId).toBe(s1.id);
        expect(standings[2]).toMatchObject({ userId: s3.id, score: 0 });

        const sched = await p1.waitFor(
          'room:rematch_scheduled',
          (p) => p.roomId === room.roomId,
          5000,
        );
        expect(sched).toMatchObject({
          afterMatchId: matchId,
          quizId: mcq1.id,
        });
        expect(sched.startsAt).toBeGreaterThan(Date.now() - 1000);
        const next = await p2.waitFor(
          'match:started',
          (p) => p.matchId !== matchId,
          20_000,
        );
        expect(next.quiz.id).toBe(mcq1.id);
        expect(next.players).toHaveLength(3);
        await p1.emit('room:settings', {
          roomId: room.roomId,
          patch: { autoRematch: false },
        });
        expect(
          (await client(t, s1).post(`/rooms/${room.roomId}/close`)).status,
        ).toBe(201);
      } finally {
        closeAll(p1, p2, p3);
      }
    }, 90_000);

    it('cancels the scheduled rematch once autoRematch is turned off', async () => {
      const [s1, s2] = await Promise.all([signUp(t), signUp(t)]);
      const room = await openRoom(t, s1, [s2], {
        settings: { autoRematch: true },
      });
      const [p1, p2] = room.clients;
      try {
        const st = await p1.emit('room:start', {
          roomId: room.roomId,
          quizId: mcq2.id,
          modeId: 'classic',
        });
        const matchId = st.matchId as string;
        await Promise.all([
          playMatch(t, p1, matchId),
          playMatch(t, p2, matchId, { delayMs: 300 }),
        ]);
        await p2.waitFor(
          'room:rematch_scheduled',
          (p) => p.afterMatchId === matchId,
        );
        await p1.emit('room:settings', {
          roomId: room.roomId,
          patch: { autoRematch: false },
        });
        const cancelled = await p2.waitFor(
          'room:rematch_cancelled',
          (p) => p.roomId === room.roomId,
          15_000,
        );
        expect(cancelled.reason).toBe('disabled');
      } finally {
        closeAll(p1, p2);
      }
    }, 60_000);
  });

  describe('trivia bingo', () => {
    let s1: Actor, s2: Actor;
    beforeAll(async () => {
      [s1, s2] = await Promise.all([signUp(t), signUp(t)]);
    });

    it('solo: deals a seeded card and the first line ends the play', async () => {
      const q5 = await fixtureQuiz(t, 'clickable-5');
      const c = client(t, s1);
      const card = (
        await c.get(`/quizzes/${q5.id}/bingo-card?modeId=trivia-bingo`)
      ).body;
      expect(card.size).toBe(5);
      expect(card.cells).toHaveLength(25);
      expect(new Set(card.cells.map((x: any) => x.id)).size).toBe(25);
      expect(card.cardSeed.length).toBeGreaterThanOrEqual(8);
      expect(card.lineBonus).toBe(5000);
      const again = (
        await c.get(`/quizzes/${q5.id}/bingo-card?modeId=trivia-bingo`)
      ).body;
      expect(again.cardSeed).not.toBe(card.cardSeed);

      const answers = q5.doc.items.map((i) => ({
        itemId: i.id,
        payload: correctPayload(q5.doc, i),
        latencyMs: 1500,
      }));
      const base = {
        version: q5.publishedVersion,
        modeId: 'trivia-bingo',
        durationMs: 30000,
        answers,
      };
      const noSeed = await c.post(`/quizzes/${q5.id}/plays`, base);
      expect(noSeed.status).toBe(400);
      expect(noSeed.body.code).toBe('BINGO_CARD_REQUIRED');

      const play = await c.post(`/quizzes/${q5.id}/plays`, {
        ...base,
        cardSeed: card.cardSeed,
      });
      expect(play.status).toBe(201);
      const b = play.body.bingo;
      expect(b.lines).toBeGreaterThanOrEqual(1);
      expect(b.bingoAtItem).toBeGreaterThanOrEqual(5);
      expect(b.bingoAtItem).toBeLessThanOrEqual(25);
      expect(b.bonus).toBeGreaterThanOrEqual(5000);
      expect(play.body.correct).toBe(b.bingoAtItem);
      expect(play.body.total).toBe(25);
      expect(play.body.score).toBeGreaterThan(b.bonus);
      expect(play.body.maxScore).toBeGreaterThan(25 * 1000);
      expect(b.cells.join()).toBe(card.cells.map((x: any) => x.id).join());

      const classic = await c.post(`/quizzes/${q5.id}/plays`, {
        ...base,
        modeId: 'classic',
      });
      expect(classic.body.bingo).toBeNull();
      expect(classic.body.correct).toBe(25);

      const small = await fixtureQuiz(t, 'clickable-4');
      const smallCard = (
        await c.get(`/quizzes/${small.id}/bingo-card?modeId=trivia-bingo`)
      ).body;
      expect(smallCard.size).toBe(2);
      expect(smallCard.cells).toHaveLength(4);
    });

    it('live: private cards, the first line ends the match with a bonus', async () => {
      const mode = await createMode(
        t,
        s1,
        {
          bingo: { enabled: true, size: 3 },
          timer: { kind: 'perItem', seconds: 8 },
        },
        ['CLICKABLE'],
      );
      expect(mode.rules.bingo.size).toBe(3);
      const quiz = await fixtureQuiz(t, 'clickable-2');
      const room = await openRoom(t, s1, [s2], { title: 'Bingo room' });
      const [p1, p2] = room.clients;
      try {
        const started = await p1.emit('room:start', {
          roomId: room.roomId,
          quizId: quiz.id,
          modeId: mode.id,
        });
        expect(started.ok).toBe(true);
        const matchId = started.matchId as string;
        const [c1, c2] = await Promise.all([
          p1.waitFor('match:bingo_card', (p) => p.matchId === matchId),
          p2.waitFor('match:bingo_card', (p) => p.matchId === matchId),
        ]);
        expect(c1.size).toBe(3);
        expect(c1.cells).toHaveLength(9);
        expect(c2.cells).toHaveLength(9);
        expect(c1.cells.join()).not.toBe(c2.cells.join());
        expect(eventsOf(p2, 'match:bingo_card', matchId)).toHaveLength(1);
        const snap = await p2.emit('match:resync', { matchId });
        expect(snap.snapshot.bingo.cells.join()).toBe(c2.cells.join());

        const [r1] = await Promise.all([
          playMatch(t, p1, matchId),
          playMatch(t, p2, matchId, { answer: () => false, delayMs: 300 }),
        ]);
        const bingo = await p1.waitFor(
          'match:bingo',
          (p) => p.matchId === matchId,
        );
        expect(bingo.userId).toBe(s1.id);
        expect(bingo.lines).toBeGreaterThanOrEqual(1);
        const podiumPhase = await waitPhase(p1, matchId, 'PODIUM');
        expect(podiumPhase.itemIdx).toBe(bingo.itemIdx);
        expect(podiumPhase.itemIdx).toBeLessThan(9);
        const st = r1.podium.standings;
        expect(st[0].userId).toBe(s1.id);
        expect(st[0].score).toBeGreaterThanOrEqual(3000 + 1000);
        expect(
          (await client(t, s1).post(`/rooms/${room.roomId}/close`)).status,
        ).toBe(201);
      } finally {
        closeAll(p1, p2);
      }
    }, 60_000);
  });

  describe('team mode', () => {
    it('assigns teams at start and the podium ranks summed team scores', async () => {
      const [s1, s2, s3] = await Promise.all([signUp(t), signUp(t), signUp(t)]);
      const mode = await createMode(
        t,
        s1,
        { team: { enabled: true, size: 2 } },
        ['MULTIPLE_CHOICE'],
      );
      expect(mode.rules.team.enabled).toBe(true);
      const room = await openRoom(t, s1, [s2, s3], { title: 'Team room' });
      const [t1, t2, t3] = room.clients;
      try {
        const ts = await t1.emit('room:start', {
          roomId: room.roomId,
          quizId: mcq1.id,
          modeId: mode.id,
        });
        expect(ts.ok).toBe(true);
        const started = await t2.waitFor(
          'match:started',
          (p) => p.matchId === ts.matchId,
        );
        const teamOf = (id: string) =>
          started.players.find((p: any) => p.userId === id)?.team;
        expect([teamOf(s1.id), teamOf(s2.id), teamOf(s3.id)]).toEqual([
          0, 1, 0,
        ]);
        let flip = false;
        const [r1] = await Promise.all([
          playMatch(t, t1, ts.matchId, { delayMs: 150 }),
          playMatch(t, t2, ts.matchId, { delayMs: 300, answer: () => false }),
          playMatch(t, t3, ts.matchId, {
            delayMs: 400,
            answer: () => (flip = !flip),
          }),
        ]);
        const { teams, standings } = r1.podium;
        const sumOf = (members: string[]) =>
          standings
            .filter((x: any) => members.includes(x.userId))
            .reduce((a: number, x: any) => a + x.score, 0);
        expect(teams).toHaveLength(2);
        expect(teams[0].score).toBeGreaterThanOrEqual(teams[1].score);
        for (const team of teams) expect(team.score).toBe(sumOf(team.members));
        expect(teams[0].members.sort()).toEqual([s1.id, s3.id].sort());
        expect(teams[1].members).toEqual([s2.id]);
        const snap = await client(t, s1).get(`/matches/${ts.matchId}`);
        expect(snap.body.teams).toHaveLength(2);
        const boards = eventsOf(t1, 'match:reveal', ts.matchId);
        expect(boards).toHaveLength(5);
      } finally {
        closeAll(t1, t2, t3);
      }
    }, 60_000);
  });

  describe('a question bank', () => {
    it('plays one round of its pool when the host names no count', async () => {
      const bank = await seedBank(t.prisma, { items: 40, drawCount: 5 });
      const [host, rival] = await Promise.all([signUp(t), signUp(t)]);
      const room = await openRoom(t, host, [rival], { title: 'Topic room' });
      const [hc, rc] = room.clients;
      try {
        const started = await hc.emit('room:start', {
          roomId: room.roomId,
          quizId: bank.id,
          modeId: 'classic',
        });
        expect(started.ok).toBe(true);
        const matchId = started.matchId as string;
        const ev = await rc.waitFor(
          'match:started',
          (p) => p.matchId === matchId,
        );
        expect(ev.quiz).toMatchObject({ id: bank.id, itemCount: 5 });
        const match = await t.prisma.match.findUniqueOrThrow({
          where: { id: matchId },
          select: { itemOrder: true },
        });
        const order = match.itemOrder as string[];
        expect(new Set(order).size).toBe(5);
        const pool = new Set(bank.doc.items.map((i) => i.id));
        expect(order.every((id) => pool.has(id))).toBe(true);

        const [rh] = await Promise.all([
          playMatch(t, hc, matchId, { delayMs: 150 }),
          playMatch(t, rc, matchId, { delayMs: 300, answer: () => false }),
        ]);
        expect(rh.acks.map((a) => a.status)).toEqual(Array(5).fill('accepted'));
        expect(eventsOf(hc, 'match:reveal', matchId)).toHaveLength(5);
        expect(rh.podium.standings[0]).toMatchObject({
          userId: host.id,
          rank: 1,
        });
        await waitPhase(hc, matchId, 'ENDED');
      } finally {
        closeAll(hc, rc);
        await removeBank(t.prisma, bank);
      }
    }, 60_000);

    it('deals the level the host picks, counts the round toward every player, and the next match brings new questions', async () => {
      // bankDoc: 16 easy, 16 medium, 8 hard.
      const bank = await seedBank(t.prisma, { items: 40, drawCount: 5 });
      const levelOf = new Map(bank.doc.items.map((i) => [i.id, i.difficulty]));
      const [host, rival] = await Promise.all([signUp(t), signUp(t)]);
      const room = await openRoom(t, host, [rival], { title: 'Hard topic' });
      const [hc, rc] = room.clients;
      const round = async () => {
        const started = await hc.emit('room:start', {
          roomId: room.roomId,
          quizId: bank.id,
          modeId: 'classic',
          difficulty: 'HARD',
        });
        expect(started.ok).toBe(true);
        const matchId = started.matchId as string;
        await Promise.all([
          playMatch(t, hc, matchId, { delayMs: 100 }),
          playMatch(t, rc, matchId, { delayMs: 150 }),
        ]);
        await waitPhase(hc, matchId, 'ENDED');
        const match = await t.prisma.match.findUniqueOrThrow({
          where: { id: matchId },
          select: { itemOrder: true },
        });
        return match.itemOrder as string[];
      };
      const seenBy = async (who: Actor) => {
        const res = await client(t, who).get('/me/bank-progress');
        expect(res.status).toBe(200);
        return (res.body.items as any[]).find((p) => p.quizId === bank.id);
      };
      try {
        const first = await round();
        expect(first.map((id) => levelOf.get(id))).toEqual(
          Array(5).fill('HARD'),
        );
        for (const who of [host, rival])
          expect(await seenBy(who)).toMatchObject({ seen: 5, total: 40 });

        // Three hard questions are still new to both: the rest comes from medium.
        const second = await round();
        expect(second.filter((id) => first.includes(id))).toEqual([]);
        expect(second.map((id) => levelOf.get(id)).sort()).toEqual([
          'HARD',
          'HARD',
          'HARD',
          'MEDIUM',
          'MEDIUM',
        ]);
        for (const who of [host, rival])
          expect(await seenBy(who)).toMatchObject({ seen: 10 });
      } finally {
        closeAll(hc, rc);
        await removeBank(t.prisma, bank);
      }
    }, 90_000);

    it('sends a picture question of a topic its picture in the preload', async () => {
      const bank = await seedBank(t.prisma, {
        items: 40,
        drawCount: 5,
        pictures: 'HARD',
      });
      const [host, rival] = await Promise.all([signUp(t), signUp(t)]);
      const room = await openRoom(t, host, [rival], { title: 'Flags' });
      const [hc, rc] = room.clients;
      try {
        const started = await hc.emit('room:start', {
          roomId: room.roomId,
          quizId: bank.id,
          modeId: 'classic',
          difficulty: 'HARD',
        });
        expect(started.ok).toBe(true);
        const matchId = started.matchId as string;
        const ev = await rc.waitFor(
          'match:item',
          (p) => p.matchId === matchId && p.itemIdx === 0,
        );
        expect(ev.item.prompt).toMatchObject({
          kind: 'image',
          mediaId: expect.any(String),
        });
        expect(ev.preload).toEqual([
          expect.objectContaining({
            id: ev.item.prompt.mediaId,
            status: 'READY',
            url: expect.any(String),
            attribution: 'E2E Author, CC BY-SA 4.0, Wikimedia Commons',
          }),
        ]);
        await Promise.all([
          playMatch(t, hc, matchId, { delayMs: 100 }),
          playMatch(t, rc, matchId, { delayMs: 150 }),
        ]);
        await waitPhase(hc, matchId, 'ENDED');
      } finally {
        closeAll(hc, rc);
        await removeBank(t.prisma, bank);
      }
    }, 60_000);
  });
});
