import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, guest, setFlags, signUp } from '../kit/actors';
import {
  expectCode,
  publishQuiz,
  removeBank,
  seedBank,
  type SeededBank,
  until,
} from '../kit/content';
import { quiesce } from '../kit/live';
import { PushService } from '../../src/push/push.service';

export const COVERS = [
  'GET /dares',
  'POST /dares',
  'GET /dares/{code}',
  'GET /dares/{code}/round',
  'POST /dares/{code}/plays',
];

type Json = Record<string, any>;

describe('dares: beat my score (e2e)', () => {
  let t: TestApp;
  let admin: Actor;
  let bank: SeededBank;

  const idsOf = (body: Json) =>
    (body.doc.items as Json[]).map((i) => i.id as string);
  /** Answers the first `right` questions of `ids` right and the others wrong. */
  const answersOf = (ids: string[], right: number) =>
    ids.map((id, n) => {
      const item = bank.doc.items.find((i) => i.id === id)!;
      const input = item.input as Json;
      const wrong = (input.options as Json[]).find(
        (o) => o.id !== input.correctOptionId,
      )!;
      return {
        itemId: id,
        payload: { optionId: n < right ? input.correctOptionId : wrong.id },
        latencyMs: 4000,
      };
    });
  const play = async (
    who: Actor,
    ids: string[],
    right: number,
    more: Json = {},
  ) => {
    await resetThrottles(t);
    const res = await client(t, who).post(`/quizzes/${bank.id}/plays`, {
      version: bank.version,
      modeId: 'classic',
      durationMs: 40_000,
      answers: answersOf(ids, right),
      ...more,
    });
    expect(res.status).toBe(201);
    return res.body as Json;
  };
  /** A topic's round played by a new player, and the dare made of it. */
  const darer = async (right = 6) => {
    const who = await signUp(t);
    const open = await client(t, who).get(`/quizzes/${bank.id}`);
    const ids = idsOf(open.body);
    const result = await play(who, ids, right);
    expect(result.canDare).toBe(true);
    const made = await dare(who, { kind: 'quiz', playId: result.playId });
    expect(made.status).toBe(201);
    return { who, ids, result, code: made.body.code as string, made };
  };
  const dare = async (who: Actor, body: Json) => {
    await resetThrottles(t);
    return client(t, who).post('/dares', body);
  };
  const open = async (who: Actor, code: string) => {
    const res = await client(t, who).get(`/dares/${code}`);
    expect(res.status).toBe(200);
    return res.body as Json;
  };

  beforeAll(async () => {
    t = await createTestApp();
    [admin, bank] = await Promise.all([asAdmin(t), seedBank(t.prisma)]);
  });
  beforeEach(() => resetThrottles(t));
  afterAll(async () => {
    await quiesce(t);
    await removeBank(t.prisma, bank);
    await t.close();
  });

  it('sends a round behind a link, and the friend gets the very same questions', async () => {
    const push = jest.spyOn(t.app.get(PushService), 'send');
    const { who, ids, result, code, made } = await darer();
    expect(code).toMatch(/^[A-HJ-KM-NP-Z2-9]{8}$/);
    expect(made.body.link).toMatch(new RegExp(`/d/${code}$`));
    const hours = (Date.parse(made.body.expiresAt) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    // The same round again is the same dare.
    const again = await dare(who, { kind: 'quiz', playId: result.playId });
    expect(again.body).toEqual(made.body);

    const friend = await guest(t);
    const seen = await open(friend, code);
    expect(seen).toMatchObject({
      code,
      from: { id: who.id },
      mine: false,
      quiz: { id: bank.id },
      game: null,
      mode: { slug: 'classic' },
      score: result.score,
      correct: 6,
      total: 10,
      over: false,
      myAnswer: null,
      answers: [],
      serverNow: expect.any(Number),
    });
    // What is asked is not shown before it is played.
    expect(JSON.stringify(seen)).not.toContain(ids[0]);

    const round = await client(t, friend).get(`/dares/${code}/round`);
    expect(round.status).toBe(200);
    expect(idsOf(round.body)).toEqual(ids);
    expect(round.body).toMatchObject({
      id: bank.id,
      publishedVersion: bank.version,
      bank: null,
      locked: false,
    });

    const answer = await play(friend, ids, 8, { dare: code });
    expect(answer).toMatchObject({ correct: 8, total: 10 });
    const after = await open(friend, code);
    expect(after.myAnswer).toMatchObject({
      score: answer.score,
      correct: 8,
      outcome: 'beaten',
    });
    expect(after.answers).toHaveLength(1);
    expect(after.answers[0]).toMatchObject({
      user: { id: friend.id },
      score: answer.score,
      outcome: 'beaten',
    });
    // Only the first go counts, and the round is not handed out again.
    await play(friend, ids, 10, { dare: code });
    expect((await open(friend, code)).myAnswer.score).toBe(answer.score);
    expectCode(
      await client(t, friend).get(`/dares/${code}/round`),
      400,
      'DARE_ANSWERED',
    );

    await until(
      () =>
        Promise.resolve(
          push.mock.calls.some(
            ([to, m]) =>
              to === who.id &&
              m.kind === 'dare_beaten' &&
              (m.data as Json).code === code,
          ),
        ),
      (told) => told,
    );
    expect(
      push.mock.calls.filter(([, m]) => String(m.kind).startsWith('dare_')),
    ).toHaveLength(1);
    push.mockRestore();

    const mine = await client(t, who).get('/dares');
    expect((mine.body.items as Json[]).map((d) => d.code)).toEqual([code]);
    expect(mine.body.items[0]).toMatchObject({
      mine: true,
      answers: [{ user: { id: friend.id }, outcome: 'beaten' }],
    });
    const theirs = await client(t, friend).get('/dares');
    expect(theirs.body.items[0]).toMatchObject({
      mine: false,
      myAnswer: { outcome: 'beaten' },
    });
  });

  it("leaves the friend's own round of the topic alone, and counts what they saw", async () => {
    const { ids, code } = await darer();
    const friend = await signUp(t);
    const before = await client(t, friend).get(`/quizzes/${bank.id}`);
    const held = before.body.bank.drawId as string;
    const res = await play(friend, ids, 3, { dare: code });
    expect(res.bank.seen).toBeGreaterThan(0);
    const after = await client(t, friend).get(`/quizzes/${bank.id}`);
    expect(after.body.bank.drawId).toBe(held);
    // The answered round can be passed on.
    expect(res.canDare).toBe(true);
    const next = await dare(friend, { kind: 'quiz', playId: res.playId });
    expect(next.status).toBe(201);
    const third = await signUp(t);
    const round = await client(t, third).get(
      `/dares/${next.body.code as string}/round`,
    );
    expect(idsOf(round.body).sort()).toEqual([...ids].sort());
  });

  it('dares on a whole quiz too', async () => {
    const quizId = (await publishQuiz(t, await signUp(t))).id as string;
    const who = await signUp(t);
    const opened = await client(t, who).get(`/quizzes/${quizId}`);
    const items = opened.body.doc.items as Json[];
    const res = await client(t, who).post(`/quizzes/${quizId}/plays`, {
      version: opened.body.publishedVersion,
      modeId: 'classic',
      durationMs: 20_000,
      answers: [
        { itemId: items[0].id, payload: { text: 'القاهرة' }, latencyMs: 3000 },
      ],
    });
    expect(res.body).toMatchObject({ correct: 1, canDare: true });
    const made = await dare(who, { kind: 'quiz', playId: res.body.playId });
    expect(made.status).toBe(201);
    const friend = await signUp(t);
    const round = await client(t, friend).get(
      `/dares/${made.body.code as string}/round`,
    );
    expect(idsOf(round.body)).toEqual(items.map((i) => i.id));
  });

  it('is refused to its own player, once its day is over, and when it is not there', async () => {
    const { who, ids, code } = await darer();
    expectCode(
      await client(t, who).get(`/dares/${code}/round`),
      409,
      'DARE_OWN',
    );
    const friend = await signUp(t);
    for (const bad of ['ABCDEFGH', 'nope', code.toLowerCase()])
      expectCode(
        await client(t, friend).get(`/dares/${bad}`),
        404,
        'DARE_NOT_FOUND',
      );
    expect((await client(t, {}).get(`/dares/${code}`)).status).toBe(401);

    await t.prisma.scoreDare.update({
      where: { code },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    expect((await open(friend, code)).over).toBe(true);
    expectCode(
      await client(t, friend).get(`/dares/${code}/round`),
      410,
      'DARE_OVER',
    );
    // Opened in time and sent a minute late: it counts.
    await play(friend, ids, 2, { dare: code });
    expect((await open(friend, code)).myAnswer.outcome).toBe('kept');
    // Far too late: an ordinary play, never a lost one.
    await t.prisma.scoreDare.update({
      where: { code },
      data: { expiresAt: new Date(Date.now() - 7_200_000) },
    });
    const late = await signUp(t);
    await play(late, ids, 9, { dare: code });
    expect((await open(late, code)).myAnswer).toBeNull();
  });

  it('is not made of a round given up on, left, with no score, or of someone else', async () => {
    const who = await signUp(t);
    const no = async (right: number, more: Json) => {
      const res = await client(t, who).get(`/quizzes/${bank.id}`);
      const result = await play(who, idsOf(res.body), right, more);
      expect(result.canDare).toBe(false);
      expectCode(
        await dare(who, { kind: 'quiz', playId: result.playId }),
        400,
        'DARE_NOT_POSSIBLE',
      );
      return result.playId as string;
    };
    await no(5, { finished: false, gaveUp: true });
    await no(5, { leftApp: true });
    const playId = await no(0, {});
    const other = await signUp(t);
    expectCode(
      await dare(other, { kind: 'quiz', playId }),
      404,
      'DARE_NOT_FOUND',
    );
    expect((await dare(who, { kind: 'quiz', playId: 'x' })).status).toBe(400);
    expect((await dare(who, { kind: 'chess', playId })).status).toBe(400);
  });

  it('a premium pack is not dared on, and one that became premium closes', async () => {
    const { code } = await darer();
    const friend = await signUp(t);
    await t.prisma.quiz.update({
      where: { id: bank.id },
      data: { isPremium: true },
    });
    try {
      const seen = await open(friend, code);
      expect(seen).toMatchObject({ over: true, quiz: null });
      expectCode(
        await client(t, friend).get(`/dares/${code}/round`),
        410,
        'DARE_OVER',
      );
    } finally {
      await t.prisma.quiz.update({
        where: { id: bank.id },
        data: { isPremium: false },
      });
    }
    expect((await open(friend, code)).over).toBe(false);
  });

  it('players who blocked each other never meet through a dare', async () => {
    const { who, ids, code } = await darer();
    const [friend, other] = await Promise.all([signUp(t), signUp(t)]);
    await play(friend, ids, 4, { dare: code });
    await play(other, ids, 5, { dare: code });
    await t.prisma.friendship.create({
      data: {
        requesterId: other.id,
        addresseeId: friend.id,
        status: 'BLOCKED',
      },
    });
    const seen = await open(friend, code);
    expect((seen.answers as Json[]).map((a) => a.user.id)).toEqual([friend.id]);
    await t.prisma.friendship.create({
      data: { requesterId: who.id, addresseeId: other.id, status: 'BLOCKED' },
    });
    expectCode(
      await client(t, other).get(`/dares/${code}`),
      404,
      'DARE_NOT_FOUND',
    );
    expect((await client(t, other).get('/dares')).body.items).toEqual([]);
  });

  it('deals a game with no quiz again, card for card', async () => {
    const who = await signUp(t);
    const first = (await client(t, who).post('/boards/quick-eye/plays'))
      .body as Json;
    const shared = ([a, b]: string[][]) => a.find((s) => b.includes(s))!;
    const taps = (n: number) =>
      (first.deals as string[][][])
        .slice(0, n)
        .map((d, i) => ({ symbol: shared(d), at: 500 + i * 500 }));
    expectCode(
      await dare(who, { kind: 'board', playId: first.playId }),
      400,
      'DARE_NOT_POSSIBLE',
    );
    const done = await client(t, who).post(
      `/boards/plays/${first.playId as string}/finish`,
      { taps: taps(4) },
    );
    expect(done.body).toMatchObject({ score: 4, canDare: true });
    const made = await dare(who, { kind: 'board', playId: first.playId });
    expect(made.status).toBe(201);
    const code = made.body.code as string;

    const friend = await signUp(t);
    expect(await open(friend, code)).toMatchObject({
      quiz: null,
      game: 'quick-eye',
      mode: null,
      score: 4,
      over: false,
    });
    expectCode(
      await client(t, friend).get(`/dares/${code}/round`),
      404,
      'DARE_NOT_FOUND',
    );
    const second = await client(t, friend).post(`/dares/${code}/plays`);
    expect(second.status).toBe(201);
    expect(second.body.playId).not.toBe(first.playId);
    expect(second.body.deals).toEqual(first.deals);
    await resetThrottles(t);
    const answer = await client(t, friend).post(
      `/boards/plays/${second.body.playId as string}/finish`,
      { taps: taps(4) },
    );
    expect(answer.body).toMatchObject({ score: 4, canDare: true });
    expect((await open(friend, code)).myAnswer).toMatchObject({
      score: 4,
      outcome: 'tied',
    });
    expectCode(
      await client(t, friend).post(`/dares/${code}/plays`),
      400,
      'DARE_ANSWERED',
    );
    expectCode(
      await client(t, who).post(`/dares/${code}/plays`),
      409,
      'DARE_OWN',
    );
  });

  it('deals the same memory table, pictures and doodles again', async () => {
    const who = await signUp(t);
    for (const game of [
      'memory-pairs',
      'spot-the-difference',
      'draw-and-guess',
    ]) {
      await resetThrottles(t);
      const play = (await client(t, who).post(`/boards/${game}/plays`))
        .body as Json;
      const redis = t.redis.client;
      const key = `board-play:${play.playId as string}`;
      const stored = JSON.parse((await redis.get(key))!) as Json;
      stored.result = { score: 10, correct: 1, total: 8, ms: 900, xp: 0 };
      await redis.set(key, JSON.stringify(stored), 'EX', 600);
      const made = await dare(who, { kind: 'board', playId: play.playId });
      expect(made.status).toBe(201);
      const friend = await signUp(t);
      const again = await client(t, friend).post(
        `/dares/${made.body.code as string}/plays`,
      );
      expect(again.status).toBe(201);
      const dealt = JSON.parse(
        (await redis.get(`board-play:${again.body.playId as string}`))!,
      ) as Json;
      for (const part of ['photo', 'doodles'])
        expect(dealt[part]).toEqual(stored[part]);
      expect(dealt.table?.cards).toEqual(stored.table?.cards);
      if (dealt.table) expect(dealt.table.taken).toEqual({});
    }
  });

  it('is gone while its switch is off', async () => {
    const { ids, code, who } = await darer();
    const friend = await signUp(t);
    const restore = await setFlags(t, admin, { score_dares: false });
    try {
      expectCode(
        await client(t, friend).get(`/dares/${code}`),
        404,
        'DARE_NOT_FOUND',
      );
      expect((await client(t, who).get('/dares')).body.items).toEqual([]);
      expect((await play(friend, ids, 6)).canDare).toBe(false);
    } finally {
      await restore();
    }
  });

  it('has a page for whoever has no app yet', async () => {
    const { code } = await darer();
    const page = await t.http.get(`/d/${code}`).set('Accept-Language', 'en');
    expect(page.status).toBe(200);
    expect(page.text).toContain('dares you at');
    await t.prisma.scoreDare.update({
      where: { code },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const over = await t.http.get(`/d/${code}`).set('Accept-Language', 'en');
    expect(over.status).toBe(404);
    expect(over.text).toContain('This dare has run out');
  });
});
