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
import { approveQuiz } from '../kit/content';
import { mcqDoc } from '../kit/engine';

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

describe('socket party mode (e2e)', () => {
  let t: TestApp;
  let restorePhases: () => void;
  let mcq1: FixtureQuiz;
  let neighbourId: string;
  let categoryId: string | undefined;
  let originalCategory:
    { categoryId: string | null; subcategoryId: string | null } | undefined;

  beforeAll(async () => {
    t = await createTestApp();
    restorePhases = fastPhases();
    mcq1 = await fixtureQuiz(t, 'mcq-1');
    // Keep finale selection independent of the seeded catalogue's size.
    const category = await t.prisma.category.create({
      data: {
        slug: `party-finale-${randomUUID()}`,
        nameAr: 'نهائي الحفلة',
        nameEn: 'Party finale',
      },
    });
    categoryId = category.id;
    const sub = await t.prisma.subcategory.create({
      data: {
        categoryId,
        slug: 'finale',
        nameAr: 'نهائي الحفلة',
        nameEn: 'Party finale',
      },
    });
    originalCategory = await t.prisma.quiz.findUniqueOrThrow({
      where: { id: mcq1.id },
      select: { categoryId: true, subcategoryId: true },
    });
    await t.prisma.quiz.update({
      where: { id: mcq1.id },
      data: { categoryId, subcategoryId: sub.id },
    });
    // mcq-1 is played whole, leaving this neighbour as its finale source.
    const author = await signUp(t);
    const draft = await client(t, author).post('/studio/quizzes', {
      title: `Party finale neighbour ${randomUUID().slice(0, 8)}`,
      format: 'MULTIPLE_CHOICE',
      lang: 'ar-EG',
      doc: mcqDoc(3),
    });
    expect(draft.status).toBe(201);
    neighbourId = draft.body.id;
    expect(
      (
        await client(t, author).put(`/studio/quizzes/${neighbourId}/draft`, {
          categoryId: sub.categoryId,
          subcategoryId: sub.id,
        })
      ).status,
    ).toBe(200);
    expect(
      (await client(t, author).post(`/studio/quizzes/${neighbourId}/publish`))
        .status,
    ).toBe(201);
    await approveQuiz(t, neighbourId);
  });
  afterAll(async () => {
    await quiesce(t);
    if (originalCategory)
      await t.prisma.quiz.update({
        where: { id: mcq1.id },
        data: originalCategory,
      });
    if (categoryId)
      await t.prisma.category.delete({ where: { id: categoryId } });
    restorePhases();
    await t.close();
  });

  it('host referees: picks score ±value, next paces the reveal, override corrects a verdict, the finale plays', async () => {
    const [host, p2, p3] = await Promise.all([signUp(t), signUp(t), signUp(t)]);
    const room = await openRoom(t, host, [p2, p3]);
    const [hc, c2, c3] = room.clients;
    try {
      expect(
        await c2.emit('room:start', {
          roomId: room.roomId,
          quizId: mcq1.id,
          modeId: 'party',
        }),
      ).toMatchObject({ ok: false, error: { code: 'NOT_HOST' } });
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
        mode: { slug: 'party' },
      });
      expect(startedEv.rules.party.enabled).toBe(true);
      expect(startedEv.players.map((p: any) => p.userId).sort()).toEqual(
        [p2.id, p3.id].sort(),
      );

      const order = (
        await t.prisma.match.findUniqueOrThrow({ where: { id: matchId } })
      ).itemOrder as string[];
      const itemAt = (idx: number) =>
        mcq1.doc.items.find((i) => i.id === order[idx])!;
      const answer = (
        c: GameClient,
        idx: number,
        seq: number,
        payload: object,
      ) =>
        c.emit('match:answer', {
          matchId,
          itemIdx: idx,
          seq,
          answerId: randomUUID(),
          payload,
        });
      const N = order.length;
      expect(N).toBe(5);

      // Item 0: the referee cannot answer, picks are validated, silence picks the lowest value.
      const q0 = await waitPhase(
        c2,
        matchId,
        'QUESTION',
        (p) => p.itemIdx === 0,
      );
      await sleep(150);
      expect(
        await hc.emit('match:answer', {
          matchId,
          itemIdx: 0,
          seq: q0.phaseSeq,
          answerId: randomUUID(),
          payload: correctPayload(mcq1.doc, itemAt(0)),
        }),
      ).toEqual({ ok: true, status: 'not_player' });
      expect(
        await c2.emit('match:wager', { matchId, itemIdx: 0, points: 6 }),
      ).toEqual({ ok: true, accepted: false, wager: null });
      expect(
        await c2.emit('match:wager', { matchId, itemIdx: 0, points: 5 }),
      ).toEqual({
        ok: true,
        accepted: true,
        wager: 5,
        remaining: [1, 2, 3, 4],
      });
      expect(
        await c2.emit('match:vote', { matchId, difficulty: 'HARD' }),
      ).toEqual({ ok: true, accepted: false });
      expect(
        await hc.emit('match:override', {
          matchId,
          itemIdx: 0,
          userId: p3.id,
          isCorrect: true,
        }),
      ).toMatchObject({
        ok: false,
        error: { code: 'BAD_REQUEST', details: ['wrong phase'] },
      });
      expect(
        await answer(c2, 0, q0.phaseSeq, correctPayload(mcq1.doc, itemAt(0))),
      ).toMatchObject({ ok: true, status: 'accepted' });
      expect(
        await answer(c3, 0, q0.phaseSeq, wrongPayload(mcq1.doc, itemAt(0))),
      ).toMatchObject({ ok: true, status: 'accepted' });
      const reveal0 = await c2.waitFor(
        'match:reveal',
        (p) => p.matchId === matchId && p.itemIdx === 0,
      );
      expect(reveal0.perPlayer).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            userId: p2.id,
            isCorrect: true,
            points: 5,
            wager: 5,
          }),
          expect.objectContaining({
            userId: p3.id,
            isCorrect: false,
            points: 0,
            wager: 1,
          }),
        ]),
      );
      // Host-paced: nothing moves on its own inside the fast-phase window.
      await sleep(1200);
      const afterReveal = eventsOf(c2, 'match:phase', matchId).at(-1);
      expect(afterReveal.phase).toBe('REVEAL');

      expect(await c2.emit('match:next', { matchId })).toMatchObject({
        ok: false,
        error: { code: 'NOT_HOST' },
      });
      expect(
        await c2.emit('match:override', {
          matchId,
          itemIdx: 0,
          userId: p3.id,
          isCorrect: true,
        }),
      ).toMatchObject({ ok: false, error: { code: 'NOT_HOST' } });
      expect(
        await hc.emit('match:override', {
          matchId,
          itemIdx: 0,
          userId: p3.id,
          isCorrect: true,
        }),
      ).toEqual({ ok: true, points: 1, score: 1 });
      for (const c of [c2, c3]) {
        const corrected = await c.waitFor(
          'match:answer_corrected',
          (p) => p.matchId === matchId,
        );
        expect(corrected).toMatchObject({
          itemIdx: 0,
          userId: p3.id,
          isCorrect: true,
          points: 1,
          score: 1,
          byUserId: host.id,
        });
      }
      const row0 = await t.prisma.answer.findFirstOrThrow({
        where: { matchId, userId: p3.id, itemIdx: 0 },
      });
      expect(row0).toMatchObject({ isCorrect: true, points: 1 });
      expect(await hc.emit('match:next', { matchId })).toEqual({
        ok: true,
        phase: 'ROUND_INTRO',
      });

      // Items 1..4: p2 spends the values from the top, p3 never picks.
      let remaining = [1, 2, 3, 4];
      for (let idx = 1; idx < N; idx++) {
        const q = await waitPhase(
          c2,
          matchId,
          'QUESTION',
          (p) => p.itemIdx === idx,
        );
        await sleep(150);
        if (idx === 1)
          expect(
            await c2.emit('match:wager', { matchId, itemIdx: idx, points: 5 }),
          ).toEqual({ ok: true, accepted: false, wager: null });
        const pick = Math.max(...remaining);
        remaining = remaining.filter((v) => v !== pick);
        expect(
          await c2.emit('match:wager', { matchId, itemIdx: idx, points: pick }),
        ).toEqual({ ok: true, accepted: true, wager: pick, remaining });
        await answer(
          c2,
          idx,
          q.phaseSeq,
          correctPayload(mcq1.doc, itemAt(idx)),
        );
        await answer(c3, idx, q.phaseSeq, wrongPayload(mcq1.doc, itemAt(idx)));
        const reveal = await c2.waitFor(
          'match:reveal',
          (p) => p.matchId === matchId && p.itemIdx === idx,
        );
        expect(
          reveal.perPlayer.find((x: any) => x.userId === p2.id).points,
        ).toBe(pick);
        // A miss costs nothing; the value is spent all the same.
        expect(
          reveal.perPlayer.find((x: any) => x.userId === p3.id),
        ).toMatchObject({ points: 0, wager: idx + 1 });
        const next = await hc.emit('match:next', { matchId });
        expect(next.ok).toBe(true);
        expect(next.phase).toBe(idx === N - 1 ? 'FINALE_VOTE' : 'ROUND_INTRO');
      }

      // Finale vote: the referee cannot vote; the snapshot carries picks and votes.
      await waitPhase(c2, matchId, 'FINALE_VOTE');
      const opening = await c2.waitFor(
        'match:finale_vote',
        (p) => p.matchId === matchId,
      );
      expect(opening).toMatchObject({
        tally: { EASY: 0, MEDIUM: 0, HARD: 0 },
        voted: 0,
        total: 2,
      });
      expect(
        await hc.emit('match:vote', { matchId, difficulty: 'EASY' }),
      ).toEqual({ ok: true, accepted: false });
      expect(
        await c2.emit('match:vote', { matchId, difficulty: 'HARD' }),
      ).toEqual({ ok: true, accepted: true });
      const snap = await c2.emit('match:resync', { matchId });
      expect(snap.snapshot).toMatchObject({
        phase: 'FINALE_VOTE',
        hostUserId: host.id,
        picksUsed: [5, 4, 3, 2, 1],
        myVote: 'HARD',
        finale: {
          tally: { EASY: 0, MEDIUM: 0, HARD: 1 },
          voted: 1,
          total: 2,
          difficulty: null,
        },
      });
      const rest = await client(t, p3).get(`/matches/${matchId}`);
      expect(rest.body).toMatchObject({
        picksUsed: [1, 2, 3, 4, 5],
        myVote: null,
      });
      expect(
        await c3.emit('match:vote', { matchId, difficulty: 'EASY' }),
      ).toEqual({ ok: true, accepted: true });
      await waitPhase(c2, matchId, 'FINALE_WAGER');
      const finale = await c3.waitFor(
        'match:finale',
        (p) => p.matchId === matchId,
      );
      expect(['EASY', 'MEDIUM', 'HARD']).toContain(finale.difficulty);
      expect(finale.tally).toEqual({ EASY: 1, MEDIUM: 0, HARD: 1 });

      // Finale bets: only 0, 10 and 20.
      const wagerPhase = eventsOf(c2, 'match:phase', matchId).at(-1);
      expect(
        await c2.emit('match:wager', {
          matchId,
          itemIdx: wagerPhase.itemIdx,
          points: 16,
        }),
      ).toEqual({ ok: true, accepted: false, wager: null });
      expect(
        await c2.emit('match:wager', {
          matchId,
          itemIdx: wagerPhase.itemIdx,
          points: 15,
        }),
      ).toEqual({ ok: true, accepted: false, wager: null });
      expect(
        await c2.emit('match:wager', {
          matchId,
          itemIdx: wagerPhase.itemIdx,
          points: 10,
        }),
      ).toEqual({ ok: true, accepted: true, wager: 10 });
      expect(
        await c3.emit('match:wager', { matchId, itemIdx: N, points: 6 }),
      ).toEqual({ ok: true, accepted: false, wager: null });
      expect(
        await c3.emit('match:wager', { matchId, itemIdx: N, points: 0 }),
      ).toEqual({ ok: true, accepted: true, wager: 0 });

      const fq = await waitPhase(
        c2,
        matchId,
        'QUESTION',
        (p) => p.itemIdx === N,
      );
      const finaleItem = await c2.waitFor(
        'match:item',
        (p) => p.matchId === matchId && p.itemIdx === N,
      );
      expect(finaleItem).toMatchObject({
        finale: true,
        difficulty: finale.difficulty,
      });
      expect(finaleItem.item.input.correctOptionId).toBeUndefined();
      expect(order).not.toContain(finaleItem.item.id);
      const ctx = await t.app.get(MatchState).context(matchId);
      expect(
        Object.values(ctx!.finale!.candidates).map((c) => c.quizId),
      ).toEqual(expect.arrayContaining([neighbourId]));
      const fdoc = ctx!.finale!.doc as QuizDocument;
      const fitem = fdoc.items[0];
      expect(fitem.id).toBe(finaleItem.item.id);
      await sleep(150);
      expect(
        await answer(c2, N, fq.phaseSeq, correctPayload(fdoc, fitem)),
      ).toMatchObject({ ok: true, status: 'accepted' });
      expect(
        await answer(c3, N, fq.phaseSeq, wrongPayload(fdoc, fitem)),
      ).toMatchObject({ ok: true, status: 'accepted' });
      const finaleReveal = await c2.waitFor(
        'match:reveal',
        (p) => p.matchId === matchId && p.itemIdx === N,
      );
      expect(
        finaleReveal.perPlayer.find((x: any) => x.userId === p2.id),
      ).toMatchObject({ isCorrect: true, points: 10, wager: 10 });
      expect(
        finaleReveal.perPlayer.find((x: any) => x.userId === p3.id),
      ).toMatchObject({ isCorrect: false, points: 0, wager: 0 });
      expect(await hc.emit('match:next', { matchId })).toEqual({
        ok: true,
        phase: 'PODIUM',
      });
      const podium = await c3.waitFor(
        'match:podium',
        (p) => p.matchId === matchId,
      );
      expect(podium.standings).toEqual([
        expect.objectContaining({ userId: p2.id, rank: 1, score: 25 }),
        expect.objectContaining({ userId: p3.id, rank: 2, score: 1 }),
      ]);
      expect(Object.keys(podium.xp).sort()).toEqual([p2.id, p3.id].sort());

      const players = await t.prisma.matchPlayer.findMany({
        where: { matchId },
      });
      expect(players.map((p) => p.userId).sort()).toEqual(
        [p2.id, p3.id].sort(),
      );
      expect(players.find((p) => p.userId === p2.id)).toMatchObject({
        finalScore: 25,
        finalRank: 1,
      });
      expect(players.find((p) => p.userId === p3.id)).toMatchObject({
        finalScore: 1,
        finalRank: 2,
      });
      const finaleRows = await t.prisma.answer.findMany({
        where: { matchId, itemIdx: N },
      });
      expect(finaleRows).toHaveLength(2);
      expect(
        (await t.prisma.match.findUniqueOrThrow({ where: { id: matchId } }))
          .status,
      ).toBe('FINISHED');
      await waitPhase(hc, matchId, 'ENDED');
    } finally {
      closeAll(hc, c2, c3);
    }
  }, 120_000);

  it('phases advance on their own when the host stays silent, and no finale means podium after the last reveal', async () => {
    const quiz = await fixtureQuiz(t, 'pictureclick-4');
    const [host, p2] = await Promise.all([signUp(t), signUp(t)]);
    const mode = await client(t, host).post('/modes', {
      name: `Party ${randomUUID().slice(0, 8)}`,
      rules: {
        timer: { kind: 'perItem', seconds: 3 },
        party: { enabled: true, reviewSeconds: 10, finale: { enabled: false } },
      },
      applicableFormats: ['PICTURE_CLICK'],
      publish: true,
    });
    expect(mode.status).toBe(201);
    const room = await openRoom(t, host, [p2]);
    const [hc, c2] = room.clients;
    try {
      const started = await hc.emit('room:start', {
        roomId: room.roomId,
        quizId: quiz.id,
        modeId: mode.body.id,
      });
      expect(started.ok).toBe(true);
      const matchId = started.matchId as string;
      const startedEv = await c2.waitFor(
        'match:started',
        (p) => p.matchId === matchId,
      );
      expect(startedEv.finale).toBe(false);
      const order = (
        await t.prisma.match.findUniqueOrThrow({ where: { id: matchId } })
      ).itemOrder as string[];
      const t0 = Date.now();
      for (let idx = 0; idx < order.length; idx++) {
        const q = await waitPhase(
          c2,
          matchId,
          'QUESTION',
          (p) => p.itemIdx === idx,
          30_000,
        );
        const item = quiz.doc.items.find((i) => i.id === order[idx])!;
        await c2.emit('match:answer', {
          matchId,
          itemIdx: idx,
          seq: q.phaseSeq,
          answerId: randomUUID(),
          payload: correctPayload(quiz.doc, item),
        });
        const reveal = await waitPhase(
          c2,
          matchId,
          'REVEAL',
          (p) => p.itemIdx === idx,
        );
        expect(reveal.endsAt - reveal.startedAt).toBe(10_000);
      }
      const podium = await waitPhase(c2, matchId, 'PODIUM', () => true, 20_000);
      expect(podium.itemIdx).toBe(order.length - 1);
      expect(Date.now() - t0).toBeGreaterThan(order.length * 10_000);
      const phases = eventsOf(c2, 'match:phase', matchId).map((p) => p.phase);
      expect(phases).not.toContain('FINALE_VOTE');
      expect(eventsOf(c2, 'match:item', matchId).every((i) => !i.finale)).toBe(
        true,
      );
    } finally {
      closeAll(hc, c2);
    }
  }, 90_000);
});
