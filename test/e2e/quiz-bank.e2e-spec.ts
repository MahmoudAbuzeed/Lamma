import { JwtService } from '@nestjs/jwt';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, guest, signUp } from '../kit/actors';
import {
  bankDoc,
  fixtureQuiz,
  removeBank,
  republishBank,
  seedBank,
  SeededBank,
} from '../kit/content';
import { expectCoded } from '../kit/quiz-studio';
import { BANK_MAX_VIEWS } from '../../src/quiz/bank-draw';

export const COVERS = ['GET /me/bank-progress'];

type Json = Record<string, any>;

describe('question banks (e2e)', () => {
  let t: TestApp;
  /** 40 questions, 10 a round: 12 rounds under the view limit. */
  let bank: SeededBank;
  const extra: SeededBank[] = [];

  const read = (quiz: SeededBank, who?: { accessToken?: string }) =>
    client(t, who ?? {}).get(`/quizzes/${quiz.id}`);
  const idsOf = (res: { body: Json }): string[] =>
    (res.body.doc.items as Json[]).map((i) => i.id);
  /** The right option of a seeded bank question ends in `a`, a wrong one in `b`. */
  const answers = (itemIds: string[], right = true) =>
    itemIds.map((itemId) => ({
      itemId,
      payload: { optionId: `${itemId}${right ? 'a' : 'b'}` },
      latencyMs: 1200,
    }));
  const play = (
    quiz: SeededBank,
    who: Actor,
    itemIds: string[],
    over: Json = {},
  ) =>
    client(t, who).post(`/quizzes/${quiz.id}/plays`, {
      version: quiz.version,
      modeId: 'classic',
      durationMs: 20_000,
      answers: answers(itemIds),
      ...over,
    });
  const progress = async (who: Actor, quiz: SeededBank) => {
    const res = await client(t, who).get('/me/bank-progress');
    expect(res.status).toBe(200);
    return (res.body.items as Json[]).find((p) => p.quizId === quiz.id);
  };

  beforeAll(async () => {
    t = await createTestApp();
    bank = await seedBank(t.prisma, { items: 40, drawCount: 10 });
  });
  afterAll(async () => {
    for (const b of [bank, ...extra]) await removeBank(t.prisma, b);
    await t.close();
  });
  beforeEach(() => resetThrottles(t));

  describe('GET /quizzes/{id}', () => {
    it('deals a player one round with its keys only, and the same round until it is played', async () => {
      const player = await signUp(t);
      const first = await read(bank, player);
      expect(first.status).toBe(200);
      expect(first.headers['cache-control']).toBe('private, no-store');
      expect(first.body).toMatchObject({
        id: bank.id,
        itemCount: 40,
        drawCount: 10,
        bank: {
          drawId: expect.any(String),
          drawCount: 10,
          total: 40,
          seen: 0,
          roundsLeft: 12,
          finished: false,
        },
      });
      const ids = idsOf(first);
      expect(new Set(ids).size).toBe(10);
      expect(Object.keys(first.body.answerKeys.items).sort()).toEqual(
        [...ids].sort(),
      );
      for (const item of first.body.doc.items as Json[]) {
        expect(item.input.correctOptionId).toBeUndefined();
        expect(item.explanation).toBeUndefined();
      }
      // Four easy, four medium, two hard, in that order.
      expect((first.body.doc.items as Json[]).map((i) => i.difficulty)).toEqual(
        [
          ...Array<string>(4).fill('EASY'),
          ...Array<string>(4).fill('MEDIUM'),
          ...Array<string>(2).fill('HARD'),
        ],
      );

      const again = await read(bank, player);
      expect(idsOf(again)).toEqual(ids);
      expect(again.body.bank).toEqual(first.body.bank);
    });

    it('deals a premium pack in rounds too, and never repeats a question before the pool is through', async () => {
      const pack = await seedBank(t.prisma, { items: 40, drawCount: 10 });
      extra.push(pack);
      await t.prisma.quiz.update({
        where: { id: pack.id },
        data: { isPremium: true },
      });
      const player = await signUp(t);
      const granted = await client(t, await asAdmin(t)).post(
        `/admin/billing/users/${player.id}/grant-days`,
        { days: 3, reason: 'e2e' },
      );
      expect(granted.status).toBe(201);
      const dealt = new Set<string>();
      for (let round = 1; round <= 4; round++) {
        const ids = idsOf(await read(pack, player));
        expect(ids).toHaveLength(10);
        ids.forEach((id) => dealt.add(id));
        expect(dealt.size).toBe(round * 10);
        const played = await play(pack, player, ids);
        expect(played.status).toBe(201);
        expect(played.body.total).toBe(10);
      }

      const lists = await Promise.all(
        ['true', 'false'].map((premium) =>
          client(t, player).get(
            `/quizzes?tag=topic&premium=${premium}&sort=new&limit=50`,
          ),
        ),
      );
      const [premium, plain] = lists.map((r) =>
        (r.body.items as Json[]).map((q) => q.id),
      );
      expect(premium).toContain(pack.id);
      expect(plain).not.toContain(pack.id);
    });

    it('deals the level the player picked, new questions first, then the nearest level', async () => {
      // 12 of its 60 questions are hard: one whole round and two more.
      const topic = await seedBank(t.prisma, { items: 60, drawCount: 10 });
      extra.push(topic);
      const player = await signUp(t);
      const at = (difficulty: string) =>
        client(t, player).get(`/quizzes/${topic.id}?difficulty=${difficulty}`);
      const levels = (res: { body: Json }) =>
        (res.body.doc.items as Json[]).map((i) => i.difficulty as string);

      const mixed = await read(topic, player);
      const hard = await at('HARD');
      expect(hard.status).toBe(200);
      expect(new Set(levels(hard))).toEqual(new Set(['HARD']));
      expect(hard.body.bank).toMatchObject({ seen: 0, roundsLeft: 18 });
      expect(hard.body.bank.drawId).not.toBe(mixed.body.bank.drawId);
      expect(idsOf(await read(topic, player))).toEqual(idsOf(hard));

      const played = await play(topic, player, idsOf(hard), {
        difficulty: 'HARD',
      });
      expect(played.status).toBe(201);
      expect(played.body).toMatchObject({ total: 10, correct: 10 });
      expect(played.body.rank).not.toBeNull();

      const more = await at('HARD');
      expect(idsOf(more).filter((id) => idsOf(hard).includes(id))).toEqual([]);
      expect(levels(more)).toContain('HARD');
      expect(levels(more)).toContain('MEDIUM');
      expect(levels(more)).not.toContain('EASY');

      expect((await at('RANDOM')).status).toBe(400);
      const anon = await client(t).get(`/quizzes/${topic.id}?difficulty=EASY`);
      expect(new Set(levels(anon))).toEqual(new Set(['EASY']));
    });

    it('deals each player their own round, and a reader without a token one that is not kept', async () => {
      const [a, b] = await Promise.all([signUp(t), signUp(t)]);
      const [ra, rb, anon] = await Promise.all([
        read(bank, a),
        read(bank, b),
        read(bank),
      ]);
      expect(ra.body.bank.drawId).not.toBe(rb.body.bank.drawId);
      expect(anon.status).toBe(200);
      expect(idsOf(anon)).toHaveLength(10);
      expect(anon.body.bank).toMatchObject({ drawId: null, seen: 0 });
    });

    it('sends the pictures of the round only, with their credit', async () => {
      // Every hard question shows a picture: two of a mixed round of ten.
      const pictured = await seedBank(t.prisma, {
        items: 40,
        drawCount: 10,
        pictures: 'HARD',
      });
      extra.push(pictured);
      expect(pictured.doc.media).toHaveLength(8);
      const res = await read(pictured, await signUp(t));
      expect(res.status).toBe(200);
      const shown = (res.body.doc.items as Json[])
        .filter((i) => i.prompt.kind === 'image')
        .map((i) => i.prompt.mediaId as string)
        .sort();
      expect(shown).toHaveLength(2);
      expect((res.body.doc.media as Json[]).map((m) => m.id).sort()).toEqual(
        shown,
      );
      expect((res.body.preload as Json[]).map((p) => p.id).sort()).toEqual(
        shown,
      );
      for (const entry of res.body.preload as Json[])
        expect(entry).toMatchObject({
          status: 'READY',
          url: expect.any(String),
          attribution: 'E2E Author, CC BY-SA 4.0, Wikimedia Commons',
        });
    });

    it('answers 401 to an expired token on a bank, so the app refreshes; an ordinary quiz stays open', async () => {
      const player = await signUp(t);
      const expired = await t.app
        .get(JwtService, { strict: false })
        .signAsync(
          { sub: player.id, email: player.email, typ: 'access' },
          { expiresIn: -60 },
        );
      expectCoded(
        await read(bank, { accessToken: expired }),
        401,
        'UNAUTHORIZED',
      );
      const ordinary = await fixtureQuiz(t, 'mcq-1');
      const res = await client(t, { accessToken: expired }).get(
        `/quizzes/${ordinary.id}`,
      );
      expect(res.status).toBe(200);
      expect(res.body.bank).toBeNull();
      expect(res.body.drawCount).toBeNull();
    });
  });

  describe('GET /quizzes?tag=topic', () => {
    it('lists the bank as a topic, with its round and its pool size', async () => {
      const res = await client(t).get('/quizzes?tag=topic&lang=ar-EG&limit=50');
      expect(res.status).toBe(200);
      const card = (res.body.items as Json[]).find((q) => q.id === bank.id);
      expect(card).toMatchObject({ itemCount: 40, drawCount: 10 });
      for (const q of res.body.items as Json[])
        expect(q.drawCount).toEqual(expect.any(Number));
    });

    it('bank=false leaves the banks out of a tag, bank=true keeps only them', async () => {
      const ids = async (query: string) => {
        const res = await client(t).get(
          `/quizzes?tag=e2e-bank&limit=50${query}`,
        );
        expect(res.status).toBe(200);
        return (res.body.items as Json[]).map((q) => q.id);
      };
      expect(await ids('')).toContain(bank.id);
      expect(await ids('&bank=true')).toContain(bank.id);
      expect(await ids('&bank=false')).not.toContain(bank.id);
    });
  });

  describe('POST /quizzes/{id}/plays', () => {
    it('scores the round, counts it as seen, ranks it, and the next round has other questions', async () => {
      const player = await signUp(t);
      const ids = idsOf(await read(bank, player));
      const res = await play(bank, player, ids);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        correct: 10,
        total: 10,
        rank: expect.any(Number),
        bank: {
          drawCount: 10,
          total: 40,
          seen: 10,
          roundsLeft: 11,
          finished: false,
        },
      });
      expect((res.body.perItem as Json[]).map((p) => p.itemId).sort()).toEqual(
        [...ids].sort(),
      );
      expect(await progress(player, bank)).toEqual({
        quizId: bank.id,
        rounds: 1,
        total: 40,
        seen: 10,
        roundsLeft: 11,
        finished: false,
      });

      const next = await read(bank, player);
      const nextIds = idsOf(next);
      expect(nextIds).toHaveLength(10);
      expect(nextIds.filter((id) => ids.includes(id))).toEqual([]);
      expect(next.body.bank).toMatchObject({ seen: 10, roundsLeft: 11 });
      expect(next.body.bank.drawId).toEqual(expect.any(String));
    });

    it('counts what was left unanswered in the round as wrong, never the pool', async () => {
      const player = await signUp(t);
      const ids = idsOf(await read(bank, player));
      const res = await play(bank, player, ids.slice(0, 3), {
        finished: false,
        gaveUp: true,
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ correct: 3, total: 10, rank: null });
      expect(res.body.perItem).toHaveLength(10);
      // A round given up on still uses its ten questions.
      expect(res.body.bank).toMatchObject({ seen: 10, roundsLeft: 11 });
    });

    it('scores a play sent twice again without ranking or counting it twice', async () => {
      const player = await signUp(t);
      const ids = idsOf(await read(bank, player));
      const first = await play(bank, player, ids);
      expect(first.body.rank).toEqual(expect.any(Number));
      const again = await play(bank, player, ids);
      expect(again.status).toBe(201);
      expect(again.body).toMatchObject({ correct: 10, total: 10, rank: null });
      expect(await progress(player, bank)).toMatchObject({
        rounds: 1,
        seen: 10,
      });
      await expect(
        t.prisma.quizPlay.count({
          where: { quizId: bank.id, userId: player.id },
        }),
      ).resolves.toBe(2);
    });

    it('keeps a play of questions it never dealt as a whole round, unranked; more than a round is refused', async () => {
      const player = await signUp(t);
      const res = await play(bank, player, ['b0', 'b1', 'b2']);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ correct: 3, total: 10, rank: null });
      expect((res.body.perItem as Json[]).map((p) => p.itemId)).toEqual([
        'b0',
        'b1',
        'b2',
      ]);
      expect(await progress(player, bank)).toMatchObject({
        rounds: 1,
        seen: 3,
      });

      const eleven = bank.doc.items.slice(0, 11).map((i) => i.id);
      expectCoded(await play(bank, player, eleven), 400, 'BANK_ROUND_MISMATCH');
      expectCoded(await play(bank, player, ['nope']), 400, 'UNKNOWN_ITEM');
    });

    it('lets a guest play rounds; a guest never ranks', async () => {
      const visitor = await guest(t);
      const ids = idsOf(await read(bank, visitor));
      const res = await play(bank, visitor, ids);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ total: 10, rank: null });
      expect(res.body.bank).toMatchObject({ seen: 10 });
    });
  });

  describe('the view limit', () => {
    it('deals every question three times at most, then the topic is finished', async () => {
      // 6 questions, 5 a round: three full rounds and a last one of 3.
      const small = await seedBank(t.prisma, { items: 6, drawCount: 5 });
      extra.push(small);
      const player = await signUp(t);
      const views = new Map<string, number>();
      const sizes: number[] = [];
      for (let round = 0; round < 10; round++) {
        const res = await read(small, player);
        expect(res.status).toBe(200);
        if (res.body.bank.finished) break;
        const ids = idsOf(res);
        sizes.push(ids.length);
        for (const id of ids) views.set(id, (views.get(id) ?? 0) + 1);
        const played = await play(small, player, ids);
        expect(played.status).toBe(201);
        expect(played.body.total).toBe(ids.length);
      }
      expect(sizes).toEqual([5, 5, 5, 3]);
      expect([...views.values()]).toEqual(Array(6).fill(BANK_MAX_VIEWS));

      const done = await read(small, player);
      expect(done.status).toBe(200);
      expect(done.body).toMatchObject({
        id: small.id,
        doc: null,
        answerKeys: null,
        preload: [],
        bank: {
          drawId: null,
          drawCount: 5,
          total: 6,
          seen: 6,
          roundsLeft: 0,
          finished: true,
        },
      });
      expect(await progress(player, small)).toMatchObject({
        rounds: 4,
        seen: 6,
        roundsLeft: 0,
        finished: true,
      });
      // Another player still has the whole topic ahead.
      const other = await signUp(t);
      expect((await read(small, other)).body.bank).toMatchObject({
        seen: 0,
        roundsLeft: 4,
        finished: false,
      });
    });
  });

  describe('a new version of the pool', () => {
    it('scores the round a player holds against its own version, and deals the next from the new pool', async () => {
      let topic = await seedBank(t.prisma, { items: 40, drawCount: 10 });
      extra.push(topic);
      const old = topic;
      const [holds, rereads] = await Promise.all([signUp(t), signUp(t)]);
      const heldIds = idsOf(await read(topic, holds));
      const rereadIds = idsOf(await read(topic, rereads));

      topic = await republishBank(t.prisma, topic, bankDoc(50));

      // Played straight after the republish: still the round they hold.
      const first = await play(old, holds, heldIds);
      expect(first.status).toBe(201);
      expect(first.body).toMatchObject({
        total: 10,
        rank: expect.any(Number),
      });
      const after = await read(topic, holds);
      expect(after.body.publishedVersion).toBe(2);
      expect(after.body.bank).toMatchObject({ total: 50, seen: 10 });
      expect(idsOf(after).filter((id) => heldIds.includes(id))).toEqual([]);

      // Read again first: the old round becomes the previous one.
      const fresh = await read(topic, rereads);
      expect(fresh.body.bank).toMatchObject({ total: 50, seen: 0 });
      const late = await play(old, rereads, rereadIds);
      expect(late.status).toBe(201);
      expect(late.body).toMatchObject({ total: 10, rank: null });
      const still = await read(topic, rereads);
      expect(still.body.bank.drawId).toBe(fresh.body.bank.drawId);
      expect(idsOf(still)).toEqual(idsOf(fresh));
    });
  });

  describe('GET /me/bank-progress', () => {
    it('requires a token and starts empty', async () => {
      expectCoded(
        await client(t).get('/me/bank-progress'),
        401,
        'UNAUTHORIZED',
      );
      const player = await signUp(t);
      const res = await client(t, player).get('/me/bank-progress');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ items: [] });
    });
  });
});
