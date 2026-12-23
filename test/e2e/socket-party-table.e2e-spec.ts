import { randomUUID } from 'crypto';
import { createTestApp, TestApp } from '../kit/app';
import { client, signUp } from '../kit/actors';
import { GameClient } from '../kit/socket';
import {
  closeAll,
  correctPayload,
  eventsOf,
  fastPhases,
  fixtureQuiz,
  FixtureQuiz,
  openRoom,
  quiesce,
  sleep,
  wrongPayload,
} from '../kit/live';
import { MatchState } from '../../src/match/match-state';
import type { QuizDocument } from '../../src/quiz/quiz-document';

/** Socket-only suite: the REST routes it touches are declared by the rooms file. */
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

describe('socket party, table flow (e2e)', () => {
  let t: TestApp;
  let restorePhases: () => void;
  let mcq1: FixtureQuiz;

  beforeAll(async () => {
    t = await createTestApp();
    restorePhases = fastPhases();
    mcq1 = await fixtureQuiz(t, 'mcq-1');
  });
  afterAll(async () => {
    await quiesce(t);
    restorePhases();
    await t.close();
  });

  it('the host plays and paces every step: answers shown to those who sent, a value moved after answering, held reveal, own-row judging, scores after each item, bets on the table', async () => {
    const [host, p2, p3] = await Promise.all([signUp(t), signUp(t), signUp(t)]);
    const room = await openRoom(t, host, [p2, p3]);
    const [hc, c2, c3] = room.clients;
    try {
      // The lobby stores the game; room:start names only the quiz and the mode.
      const set = await hc.emit('room:settings', {
        roomId: room.roomId,
        patch: {
          nextItemCount: 3,
          nextItemSeconds: 20,
          nextPartyFlow: 'table',
          nextHostPlays: true,
          nextAnswerWay: 'typing',
        },
      });
      expect(set).toMatchObject({
        ok: true,
        settings: {
          nextItemCount: 3,
          nextItemSeconds: 20,
          nextPartyFlow: 'table',
          nextHostPlays: true,
          nextAnswerWay: 'typing',
        },
      });
      const changed = await c2.waitFor('room:settings_changed');
      expect(changed.settings.nextPartyFlow).toBe('table');
      expect(
        await hc.emit('room:start', {
          roomId: room.roomId,
          quizId: mcq1.id,
          modeId: 'party',
          itemCount: 0,
        }),
      ).toMatchObject({
        ok: false,
        error: {
          code: 'BAD_REQUEST',
          details: ['itemCount must be an integer from 1 to 100'],
        },
      });
      const started = await hc.emit('room:start', {
        roomId: room.roomId,
        quizId: mcq1.id,
        modeId: 'party',
      });
      expect(started.ok).toBe(true);
      const matchId = started.matchId as string;
      const startedEv = await c2.waitFor(
        'match:started',
        (p) => p.matchId === matchId,
      );
      expect(startedEv).toMatchObject({
        hostUserId: host.id,
        finale: true,
        itemTimeMs: 20_000,
        quiz: { itemCount: 3 },
      });
      expect(startedEv.rules.answerWay).toBe('typing');
      expect(startedEv.rules.party).toMatchObject({
        enabled: true,
        hostPlays: true,
        flow: 'table',
      });
      expect(startedEv.players.map((p: any) => p.userId).sort()).toEqual(
        [host.id, p2.id, p3.id].sort(),
      );

      const match = await t.prisma.match.findUniqueOrThrow({
        where: { id: matchId },
      });
      const order = match.itemOrder as string[];
      const N = order.length;
      expect(N).toBe(3);
      const authored = mcq1.doc.items.map((i) => i.id);
      expect(
        [...order].sort((a, b) => authored.indexOf(a) - authored.indexOf(b)),
      ).toEqual(order);
      const itemAt = (idx: number) =>
        mcq1.doc.items.find((i) => i.id === order[idx])!;
      const answer = (
        c: GameClient,
        idx: number,
        seq: number,
        payload: object,
        wager?: number,
      ) =>
        c.emit('match:answer', {
          matchId,
          itemIdx: idx,
          seq,
          answerId: randomUUID(),
          payload,
          ...(wager !== undefined && { wager }),
        });
      const next = (c: GameClient, phaseSeq?: number) =>
        c.emit('match:next', { matchId, ...(phaseSeq && { phaseSeq }) });
      const right = (idx: number) => correctPayload(mcq1.doc, itemAt(idx));
      const wrong = (idx: number) => wrongPayload(mcq1.doc, itemAt(idx));

      // ── Item 0: everyone answers; the feed reaches only those who have sent.
      const q0 = await waitPhase(
        c2,
        matchId,
        'QUESTION',
        (p) => p.itemIdx === 0,
      );
      expect(q0.itemCount).toBe(3);
      await sleep(150);
      expect(await answer(c2, 0, q0.phaseSeq, right(0), 3)).toEqual({
        ok: true,
        status: 'accepted',
        serverMs: expect.any(Number),
        wager: 3,
        remaining: [1, 2],
        peers: [],
      });
      const count1 = await hc.waitFor(
        'match:answer_count',
        (p) => p.matchId === matchId && p.itemIdx === 0,
      );
      expect(count1).toMatchObject({ answered: 1, total: 3, userId: p2.id });
      const ack3 = await answer(c3, 0, q0.phaseSeq, wrong(0), 1);
      expect(ack3).toMatchObject({
        ok: true,
        status: 'accepted',
        wager: 1,
        remaining: [2, 3],
        peers: [{ userId: p2.id, payload: right(0), wager: 3 }],
      });
      const fed = await c2.waitFor(
        'match:peer_answer',
        (p) => p.matchId === matchId && p.itemIdx === 0,
      );
      expect(fed).toMatchObject({ userId: p3.id, payload: wrong(0), wager: 1 });
      expect(fed).not.toHaveProperty('isCorrect');
      await sleep(200);
      // The host has not answered yet: nobody's answer has reached them.
      expect(eventsOf(hc, 'match:peer_answer', matchId)).toEqual([]);
      expect(eventsOf(c3, 'match:peer_answer', matchId)).toEqual([]);
      const before = await hc.emit('match:resync', { matchId });
      expect(before.snapshot).toMatchObject({
        phase: 'QUESTION',
        peerAnswers: [],
        myAnswer: null,
        myPicks: [],
      });
      expect([...before.snapshot.answeredIds].sort()).toEqual(
        [p2.id, p3.id].sort(),
      );
      const sent = await c3.emit('match:resync', { matchId });
      expect(sent.snapshot.peerAnswers).toHaveLength(2);
      expect(sent.snapshot.myAnswer).toEqual({
        answerId: expect.any(String),
        payload: wrong(0),
        serverMs: expect.any(Number),
        wager: 1,
      });
      expect(sent.snapshot.myPicks).toEqual([
        { itemIdx: 0, pick: 1, isCorrect: null },
      ]);

      expect(await answer(hc, 0, q0.phaseSeq, right(0), 9)).toEqual({
        ok: true,
        status: 'bad_wager',
        remaining: [1, 2, 3],
      });
      const ackHost = await answer(hc, 0, q0.phaseSeq, right(0), 2);
      expect(ackHost).toMatchObject({ status: 'accepted', wager: 2 });
      expect(ackHost.peers).toHaveLength(2);

      // Everyone is in: LOCKED holds for the host with every answer on screen.
      const locked0 = await waitPhase(
        c3,
        matchId,
        'LOCKED',
        (p) => p.itemIdx === 0,
      );
      expect(locked0.endsAt - locked0.startedAt).toBe(120_000);
      const all0 = await c3.waitFor(
        'match:answers',
        (p) => p.matchId === matchId && p.itemIdx === 0,
      );
      expect(all0).toMatchObject({ answered: 3, total: 3 });
      expect(all0.answers).toEqual(
        expect.arrayContaining([
          { userId: host.id, payload: right(0), wager: 2 },
          { userId: p2.id, payload: right(0), wager: 3 },
          { userId: p3.id, payload: wrong(0), wager: 1 },
        ]),
      );
      await sleep(900);
      expect(eventsOf(c2, 'match:phase', matchId).at(-1).phase).toBe('LOCKED');
      expect(eventsOf(c2, 'match:reveal', matchId)).toEqual([]);

      expect(await next(c2)).toMatchObject({
        ok: false,
        error: { code: 'NOT_HOST' },
      });
      // Two taps for the same phase: the second does nothing.
      const [tap1, tap2] = await Promise.all([
        next(hc, locked0.phaseSeq),
        next(hc, locked0.phaseSeq),
      ]);
      expect(tap1).toEqual({ ok: true, phase: 'REVEAL' });
      expect(tap2).toEqual({ ok: true, phase: 'REVEAL' });
      const reveal0 = await c2.waitFor(
        'match:reveal',
        (p) => p.matchId === matchId && p.itemIdx === 0,
      );
      expect(reveal0.perPlayer).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ userId: host.id, points: 2, wager: 2 }),
          expect.objectContaining({ userId: p2.id, points: 3, wager: 3 }),
          // A miss costs nothing; the value is spent all the same.
          expect.objectContaining({ userId: p3.id, points: 0, wager: 1 }),
        ]),
      );
      await sleep(300);
      expect(eventsOf(c2, 'match:phase', matchId).at(-1).phase).toBe('REVEAL');

      // The host judges any row, their own included.
      expect(
        await hc.emit('match:override', {
          matchId,
          itemIdx: 0,
          userId: p3.id,
          isCorrect: true,
        }),
      ).toEqual({ ok: true, points: 1, score: 1 });
      expect(
        await hc.emit('match:override', {
          matchId,
          itemIdx: 0,
          userId: host.id,
          isCorrect: false,
        }),
      ).toEqual({ ok: true, points: 0, score: 0 });
      expect(
        await c2.emit('match:override', {
          matchId,
          itemIdx: 0,
          userId: p2.id,
          isCorrect: false,
        }),
      ).toMatchObject({ ok: false, error: { code: 'NOT_HOST' } });
      const inReveal = await c2.emit('match:resync', { matchId });
      expect(inReveal.snapshot.lastReveal).toMatchObject({ itemIdx: 0 });
      expect(inReveal.snapshot.lastReveal.perPlayer).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            userId: host.id,
            isCorrect: false,
            points: 0,
          }),
          expect.objectContaining({
            userId: p3.id,
            isCorrect: true,
            points: 1,
          }),
        ]),
      );
      expect(inReveal.snapshot.myPicks).toEqual([
        { itemIdx: 0, pick: 3, isCorrect: true },
      ]);

      // Scores after the item, held for the host.
      const reveal0Phase = eventsOf(hc, 'match:phase', matchId).at(-1);
      expect(await next(hc, reveal0Phase.phaseSeq)).toEqual({
        ok: true,
        phase: 'LEADERBOARD',
      });
      const board0 = await c3.waitFor(
        'match:leaderboard',
        (p) => p.matchId === matchId,
      );
      expect(board0.standings.map((s: any) => [s.userId, s.score])).toEqual([
        [p2.id, 3],
        [p3.id, 1],
        [host.id, 0],
      ]);
      const inBoard = await c3.emit('match:resync', { matchId });
      expect(inBoard.snapshot).toMatchObject({
        phase: 'LEADERBOARD',
        lastReveal: { itemIdx: 0 },
      });
      expect(inBoard.snapshot.lastReveal.perPlayer).toHaveLength(3);
      expect(await next(hc)).toEqual({ ok: true, phase: 'ROUND_INTRO' });

      // ── Item 1: a player stays silent; the host closes the answers.
      const q1 = await waitPhase(
        c2,
        matchId,
        'QUESTION',
        (p) => p.itemIdx === 1,
      );
      await sleep(150);
      await answer(c2, 1, q1.phaseSeq, right(1), 2);
      await answer(hc, 1, q1.phaseSeq, right(1), 3);
      // A retry, even one naming a value that is already spent, changes nothing.
      expect(await answer(c2, 1, q1.phaseSeq, wrong(1), 3)).toMatchObject({
        status: 'dup',
        wager: 2,
        remaining: [1],
      });
      // Until answers close, an answer may move to another unspent value.
      const restake = (c: GameClient, idx: number, points: number) =>
        c.emit('match:wager', { matchId, itemIdx: idx, points });
      expect(await restake(c2, 1, 3)).toEqual({
        ok: true,
        accepted: false,
        wager: null,
      });
      expect(await restake(c2, 1, 2)).toEqual({
        ok: true,
        accepted: true,
        wager: 2,
        remaining: [1],
      });
      expect(await restake(c2, 1, 1)).toEqual({
        ok: true,
        accepted: true,
        wager: 1,
        remaining: [2],
      });
      // The host, who has answered, holds p2's answer and hears the new value.
      const moved = await hc.waitFor(
        'match:peer_answer',
        (p) => p.matchId === matchId && p.itemIdx === 1 && p.userId === p2.id,
      );
      expect(moved).toMatchObject({ payload: right(1), wager: 1 });
      expect(
        eventsOf(c3, 'match:peer_answer', matchId).filter(
          (p: any) => p.itemIdx === 1,
        ),
      ).toEqual([]);
      const movedSnap = await c2.emit('match:resync', { matchId });
      expect(movedSnap.snapshot.myAnswer).toMatchObject({ wager: 1 });
      expect(movedSnap.snapshot.picksUsed).toEqual([3, 1]);
      expect(await next(hc, q1.phaseSeq)).toEqual({
        ok: true,
        phase: 'LOCKED',
      });
      const all1 = await c3.waitFor(
        'match:answers',
        (p) => p.matchId === matchId && p.itemIdx === 1,
      );
      expect(all1).toMatchObject({ answered: 2, total: 3 });
      expect(all1.answers).toEqual(
        expect.arrayContaining([
          { userId: p3.id, payload: null, wager: null },
          { userId: p2.id, payload: right(1), wager: 1 },
        ]),
      );
      // Answers are closed: the value stays.
      expect(await restake(c2, 1, 2)).toEqual({
        ok: true,
        accepted: false,
        wager: null,
      });
      await sleep(400);
      // The answers are on screen: a late one is refused.
      expect(await answer(c3, 1, q1.phaseSeq, right(1), 3)).toEqual({
        ok: true,
        status: 'late',
      });
      expect(await next(hc)).toEqual({ ok: true, phase: 'REVEAL' });
      const reveal1 = await c3.waitFor(
        'match:reveal',
        (p) => p.matchId === matchId && p.itemIdx === 1,
      );
      expect(
        reveal1.perPlayer.find((x: any) => x.userId === p3.id),
      ).toMatchObject({ payload: null, points: 0, wager: 2 });
      expect(await next(hc)).toEqual({ ok: true, phase: 'LEADERBOARD' });
      expect(await next(hc)).toEqual({ ok: true, phase: 'ROUND_INTRO' });

      // ── Item 2, the last: its scores come before the vote.
      const q2 = await waitPhase(
        c2,
        matchId,
        'QUESTION',
        (p) => p.itemIdx === 2,
      );
      await sleep(150);
      await answer(c2, 2, q2.phaseSeq, right(2), 2);
      await answer(hc, 2, q2.phaseSeq, right(2), 1);
      expect(await answer(c3, 2, q2.phaseSeq, wrong(2), 3)).toMatchObject({
        status: 'accepted',
        wager: 3,
        remaining: [],
      });
      await waitPhase(c2, matchId, 'LOCKED', (p) => p.itemIdx === 2);
      expect(await next(hc)).toEqual({ ok: true, phase: 'REVEAL' });
      expect(await next(hc)).toEqual({ ok: true, phase: 'LEADERBOARD' });
      const boards = eventsOf(c2, 'match:leaderboard', matchId);
      expect(boards).toHaveLength(3);
      expect(
        boards.at(-1).standings.map((s: any) => [s.userId, s.score]),
      ).toEqual([
        [p2.id, 6],
        [host.id, 4],
        [p3.id, 1],
      ]);
      expect(await next(hc)).toEqual({ ok: true, phase: 'FINALE_VOTE' });

      // ── Finale: votes name their voter; bets are counted, then shown and closed.
      await waitPhase(c2, matchId, 'FINALE_VOTE');
      expect(
        await c2.emit('match:vote', { matchId, difficulty: 'HARD' }),
      ).toEqual({ ok: true, accepted: true });
      const vote = await c3.waitFor(
        'match:finale_vote',
        (p) => p.matchId === matchId && p.voted === 1,
      );
      expect(vote).toMatchObject({
        userId: p2.id,
        difficulty: 'HARD',
        total: 3,
      });
      await hc.emit('match:vote', { matchId, difficulty: 'HARD' });
      await c3.emit('match:vote', { matchId, difficulty: 'EASY' });
      const wagerPhase = await waitPhase(c2, matchId, 'FINALE_WAGER');
      expect(wagerPhase.endsAt - wagerPhase.startedAt).toBe(20_000);
      const bet = (c: GameClient, points: number) =>
        c.emit('match:wager', { matchId, itemIdx: N, points });
      expect(await bet(c2, 7)).toEqual({
        ok: true,
        accepted: false,
        wager: null,
      });
      expect(await bet(c2, 6)).toEqual({
        ok: true,
        accepted: false,
        wager: null,
      });
      expect(await bet(c2, 20)).toEqual({
        ok: true,
        accepted: true,
        wager: 20,
      });
      const progress = await hc.waitFor(
        'match:finale_wagers',
        (p) => p.matchId === matchId,
      );
      expect(progress).toMatchObject({ wagered: 1, total: 3, userId: p2.id });
      expect(progress).not.toHaveProperty('wagers');
      const voting = await hc.emit('match:resync', { matchId });
      expect(voting.snapshot.finale).toMatchObject({
        votes: { [p2.id]: 'HARD', [host.id]: 'HARD', [p3.id]: 'EASY' },
        wagered: 1,
        wagers: null,
      });
      expect(await bet(hc, 10)).toMatchObject({ accepted: true, wager: 10 });
      expect(await bet(c3, 10)).toMatchObject({ accepted: true, wager: 10 });
      const table = await c3.waitFor(
        'match:finale_wagers',
        (p) => p.matchId === matchId && Array.isArray(p.wagers),
      );
      expect(table).toMatchObject({
        wagered: 3,
        total: 3,
        wagers: [
          { userId: p2.id, wager: 20, score: 6 },
          { userId: host.id, wager: 10, score: 4 },
          { userId: p3.id, wager: 10, score: 1 },
        ],
      });
      const held = await waitPhase(
        c2,
        matchId,
        'FINALE_WAGER',
        (p) => p.phaseSeq > wagerPhase.phaseSeq,
      );
      expect(held.endsAt - held.startedAt).toBe(120_000);
      expect(await bet(c3, 20)).toEqual({
        ok: true,
        accepted: false,
        wager: null,
      });
      const onTable = await c2.emit('match:resync', { matchId });
      expect(onTable.snapshot.finale.wagers).toHaveLength(3);
      expect(await next(hc, held.phaseSeq)).toEqual({
        ok: true,
        phase: 'QUESTION',
      });

      // ── The finale question runs like any other, hold included.
      const fq = await waitPhase(
        c2,
        matchId,
        'QUESTION',
        (p) => p.itemIdx === N,
      );
      const ctx = await t.app.get(MatchState).context(matchId);
      const fdoc = ctx!.finale!.doc as QuizDocument;
      const fitem = fdoc.items[0];
      // Three of mcq-1's five items were played; the finale is one of the other two.
      expect(
        Object.values(ctx!.finale!.candidates).every(
          (c) => c.quizId === mcq1.id,
        ),
      ).toBe(true);
      const played = (
        await t.prisma.match.findUniqueOrThrow({ where: { id: matchId } })
      ).itemOrder as string[];
      expect(played).not.toContain(fitem.id);
      await sleep(150);
      const finaleAck = await answer(
        c2,
        N,
        fq.phaseSeq,
        correctPayload(fdoc, fitem),
        1,
      );
      expect(finaleAck).toMatchObject({
        status: 'accepted',
        wager: 20,
        peers: [],
      });
      expect(finaleAck).not.toHaveProperty('remaining');
      await answer(hc, N, fq.phaseSeq, wrongPayload(fdoc, fitem));
      expect(await next(hc, fq.phaseSeq)).toEqual({
        ok: true,
        phase: 'LOCKED',
      });
      expect(await next(hc)).toEqual({ ok: true, phase: 'REVEAL' });
      const finaleReveal = await c3.waitFor(
        'match:reveal',
        (p) => p.matchId === matchId && p.itemIdx === N,
      );
      expect(finaleReveal.perPlayer).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ userId: p2.id, points: 20, wager: 20 }),
          // The finale still charges a miss its bet.
          expect.objectContaining({ userId: host.id, points: -10, wager: 10 }),
          // And sending no answer loses the bet too.
          expect.objectContaining({
            userId: p3.id,
            payload: null,
            points: -10,
            wager: 10,
          }),
        ]),
      );
      expect(await next(hc)).toEqual({ ok: true, phase: 'PODIUM' });
      const podium = await c3.waitFor(
        'match:podium',
        (p) => p.matchId === matchId,
      );
      expect(podium.standings).toEqual([
        expect.objectContaining({ userId: p2.id, rank: 1, score: 26 }),
        expect.objectContaining({ userId: host.id, rank: 2, score: -6 }),
        expect.objectContaining({ userId: p3.id, rank: 3, score: -9 }),
      ]);
      const atPodium = await client(t, p3).get(`/matches/${matchId}`);
      expect(atPodium.body.lastReveal).toMatchObject({ itemIdx: N });
      expect(atPodium.body.myPicks).toEqual([
        { itemIdx: 0, pick: 1, isCorrect: true },
        { itemIdx: 1, pick: 2, isCorrect: null },
        { itemIdx: 2, pick: 3, isCorrect: false },
      ]);
      const players = await t.prisma.matchPlayer.findMany({
        where: { matchId },
      });
      expect(
        players
          .map((p) => [p.userId, p.finalScore])
          .sort((a, b) => Number(b[1]) - Number(a[1])),
      ).toEqual([
        [p2.id, 26],
        [host.id, -6],
        [p3.id, -9],
      ]);
      expect(match.rules).toMatchObject({ party: { flow: 'table' } });
      await waitPhase(hc, matchId, 'ENDED');
    } finally {
      closeAll(hc, c2, c3);
    }
  }, 120_000);

  it('a host who leaves hands the running game over at once', async () => {
    const [host, p2, p3] = await Promise.all([signUp(t), signUp(t), signUp(t)]);
    const room = await openRoom(t, host, [p2, p3]);
    const [hc, c2, c3] = room.clients;
    try {
      const started = await hc.emit('room:start', {
        roomId: room.roomId,
        quizId: mcq1.id,
        modeId: 'party',
        partyFlow: 'table',
        hostPlays: true,
        itemCount: 2,
      });
      expect(started.ok).toBe(true);
      const matchId = started.matchId as string;
      const q0 = await waitPhase(
        c2,
        matchId,
        'QUESTION',
        (p) => p.itemIdx === 0,
      );
      await sleep(150);
      expect(await hc.emit('room:leave', { roomId: room.roomId })).toEqual({
        ok: true,
      });
      const changed = await c3.waitFor('room:host_changed');
      expect(changed.hostUserId).toBe(p2.id);
      expect(
        await c3.emit('match:next', { matchId, phaseSeq: q0.phaseSeq }),
      ).toMatchObject({ ok: false, error: { code: 'NOT_HOST' } });
      expect(
        await c2.emit('match:next', { matchId, phaseSeq: q0.phaseSeq }),
      ).toEqual({ ok: true, phase: 'LOCKED' });
      expect(
        (await c2.emit('match:resync', { matchId })).snapshot.hostUserId,
      ).toBe(p2.id);
    } finally {
      closeAll(hc, c2, c3);
    }
  }, 60_000);

  it('a match that asks for nothing plays the referee party of 0.14', async () => {
    const [host, p2] = await Promise.all([signUp(t), signUp(t)]);
    const room = await openRoom(t, host, [p2]);
    const [hc, c2] = room.clients;
    try {
      const started = await hc.emit('room:start', {
        roomId: room.roomId,
        quizId: mcq1.id,
        modeId: 'party',
      });
      const matchId = started.matchId as string;
      const startedEv = await c2.waitFor(
        'match:started',
        (p) => p.matchId === matchId,
      );
      expect(startedEv.rules.party).not.toHaveProperty('flow');
      expect(startedEv.quiz.itemCount).toBe(mcq1.doc.items.length);
      expect(startedEv.players.map((p: any) => p.userId)).toEqual([p2.id]);
      const q0 = await waitPhase(
        c2,
        matchId,
        'QUESTION',
        (p) => p.itemIdx === 0,
      );
      await sleep(150);
      const order = (
        await t.prisma.match.findUniqueOrThrow({ where: { id: matchId } })
      ).itemOrder as string[];
      const item = mcq1.doc.items.find((i) => i.id === order[0])!;
      expect(
        await c2.emit('match:answer', {
          matchId,
          itemIdx: 0,
          seq: q0.phaseSeq,
          answerId: randomUUID(),
          payload: correctPayload(mcq1.doc, item),
        }),
      ).toEqual({ ok: true, status: 'accepted', serverMs: expect.any(Number) });
      // LOCKED passes on its own and the reveal follows.
      await c2.waitFor(
        'match:reveal',
        (p) => p.matchId === matchId && p.itemIdx === 0,
        3000,
      );
      const count = eventsOf(c2, 'match:answer_count', matchId).at(-1);
      expect(count).not.toHaveProperty('userId');
      expect(eventsOf(c2, 'match:answers', matchId)).toEqual([]);
      const snap = (await c2.emit('match:resync', { matchId })).snapshot;
      for (const key of ['answeredIds', 'peerAnswers', 'lastReveal', 'myPicks'])
        expect(snap).not.toHaveProperty(key);
      expect(await hc.emit('match:next', { matchId })).toEqual({
        ok: true,
        phase: 'ROUND_INTRO',
      });
    } finally {
      closeAll(hc, c2);
    }
  }, 60_000);
});
