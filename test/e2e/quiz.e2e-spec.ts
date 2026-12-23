import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, client, guest, signUp } from '../kit/actors';
import {
  correctPayload,
  expectCoded,
  Fixture,
  fixtureDoc,
  fixtureQuizIds,
  leaksOf,
  loadFixtures,
  quizDocumentErrors,
  wrongPayload,
} from '../kit/quiz-studio';
import { approveQuiz, expectCategoryRef } from '../kit/content';
import {
  computeAnswerKeys,
  sanitizeDocument,
  type QuizDocument,
} from '../../src/quiz/quiz-document';
import { scorePlay, type PlayScoreItem } from '../../src/scoring/scoring';
import { mergeRules, type ModeRules } from '../../src/mode/mode-rules';
import { applyDifficulty } from '../../src/mode/difficulty';
import { MIN_ANSWER_MS, PUBLIC_STATUSES } from '../../src/quiz/quiz.service';

export const COVERS = [
  'GET /quizzes',
  'GET /quizzes/{id}',
  'GET /quizzes/{id}/bingo-card',
  'GET /quizzes/{id}/leaderboard',
  'POST /quizzes/{id}/check',
  'POST /quizzes/{id}/plays',
  'POST /quizzes/{id}/disputes',
  'GET /me/plays',
];

type Json = Record<string, any>;
const UNKNOWN_UUID = '00000000-0000-4000-8000-000000000000';
const FIXTURES = loadFixtures();

/** The shared scorer applied to what the client expects, as the reference client does. */
function localScore(
  fx: Fixture,
  answers: Array<{ itemId: string; isCorrect: boolean; latencyMs: number }>,
  rules: ModeRules,
) {
  const byId = new Map(fx.doc.items.map((i) => [i.id, i]));
  const scored: PlayScoreItem[] = [];
  let wrongs = 0;
  let stopped = false;
  const seen = new Set<string>();
  for (const a of answers) {
    if (stopped) break;
    seen.add(a.itemId);
    const item = byId.get(a.itemId)!;
    if (!a.isCorrect) {
      wrongs += 1;
      if (
        (rules.minefield.enabled && wrongs >= rules.minefield.lives) ||
        rules.suddenDeath
      )
        stopped = true;
    }
    scored.push({
      itemId: a.itemId,
      isCorrect: a.isCorrect,
      latencyMs: a.latencyMs,
      difficulty: item.difficulty ?? fx.difficulty,
      extra: item.extra,
    });
  }
  for (const item of fx.doc.items)
    if (!seen.has(item.id) && !item.extra)
      scored.push({
        itemId: item.id,
        isCorrect: false,
        latencyMs: 0,
        difficulty: item.difficulty ?? fx.difficulty,
        extra: false,
      });
  return scorePlay(
    scored,
    rules,
    rules.timer.kind === 'perItem' ? rules.timer.seconds * 1000 : undefined,
  );
}

describe('quiz (e2e)', () => {
  let t: TestApp;
  let player: Actor;
  let ids: Map<string, string>;
  let modes: Json[];
  const mode = (slug: string) => modes.find((m) => m.slug === slug)!;
  const qid = (fx: string) => ids.get(fx)!;

  async function play(
    who: Actor,
    quizId: string,
    body: Record<string, unknown>,
  ) {
    await resetThrottles(t);
    return client(t, who).post(`/quizzes/${quizId}/plays`, body);
  }

  beforeAll(async () => {
    t = await createTestApp();
    player = await signUp(t);
    ids = await fixtureQuizIds(t);
    modes = (await client(t).get('/modes')).body;
  });
  afterAll(() => t.close());
  beforeEach(() => resetThrottles(t));

  it('the test database holds all 50 golden fixtures', () => {
    expect(FIXTURES.size).toBe(50);
    expect(ids.size).toBe(50);
  });

  describe('GET /quizzes', () => {
    it('pages through every public quiz anonymously, fixtures included', async () => {
      const seen: Json[] = [];
      let cursor: string | null = null;
      do {
        const res = await client(t).get(
          `/quizzes?limit=50${cursor ? `&cursor=${cursor}` : ''}`,
        );
        expect(res.status).toBe(200);
        seen.push(...res.body.items);
        cursor = res.body.nextCursor;
      } while (cursor);
      const fixtures = seen.filter((q) =>
        (q.tags as string[]).some((x) => x.startsWith('fixture:')),
      );
      expect(fixtures).toHaveLength(50);
      for (const q of seen) {
        expect(PUBLIC_STATUSES).toContain(q.status);
        expect(q).toEqual(
          expect.objectContaining({
            id: expect.any(String),
            title: expect.any(String),
            format: expect.any(String),
            publishedVersion: expect.any(Number),
            itemCount: expect.any(Number),
            author: expect.objectContaining({ id: expect.any(String) }),
          }),
        );
        expect(q.doc).toBeUndefined();
        expectCategoryRef(q);
      }
      // Every fixture is filed under a seeded category, which has an emoji icon.
      for (const q of fixtures) expect(typeof q.category.icon).toBe('string');
    });

    it('cursor pages do not overlap', async () => {
      const a = await client(t).get('/quizzes?limit=5');
      expect(a.body.items).toHaveLength(5);
      expect(a.body.nextCursor).toBe(a.body.items[4].id);
      const b = await client(t).get(
        `/quizzes?limit=5&cursor=${a.body.nextCursor}`,
      );
      const first = new Set(a.body.items.map((q: Json) => q.id));
      expect(b.body.items.some((q: Json) => first.has(q.id))).toBe(false);
    });

    it('filters by format, featured sort, author and language', async () => {
      const grid = await client(t).get('/quizzes?format=GRID&limit=50');
      expect(grid.body.items.length).toBeGreaterThanOrEqual(5);
      expect(grid.body.items.every((q: Json) => q.format === 'GRID')).toBe(
        true,
      );
      const featured = await client(t).get('/quizzes?sort=featured&limit=50');
      expect(featured.body.items.length).toBeGreaterThan(0);
      expect(
        featured.body.items.every((q: Json) => q.status === 'FEATURED'),
      ).toBe(true);
      const authorId = grid.body.items[0].author.id;
      const byAuthor = await client(t).get(
        `/quizzes?authorId=${authorId}&limit=50`,
      );
      expect(
        byAuthor.body.items.every((q: Json) => q.author.id === authorId),
      ).toBe(true);
      const en = await client(t).get('/quizzes?lang=en&limit=50');
      expect(en.body.items.every((q: Json) => q.lang === 'en')).toBe(true);
      for (const sort of ['popular', 'rating', 'new'])
        expect((await client(t).get(`/quizzes?sort=${sort}`)).status).toBe(200);
    });

    it('rejects bad and unknown query parameters', async () => {
      for (const q of ['limit=0', 'limit=51', 'sort=bogus', 'format=NOPE'])
        expectCoded(await client(t).get(`/quizzes?${q}`), 400, 'VALIDATION');
      expectCoded(await client(t).get('/quizzes?nope=1'), 400, 'VALIDATION');
    });
  });

  describe('GET /quizzes/{id}', () => {
    it.each([...FIXTURES.keys()])(
      '%s is delivered sanitized with matching answer keys',
      async (fxId) => {
        const fx = FIXTURES.get(fxId)!;
        const res = await client(t, player).get(`/quizzes/${qid(fxId)}`);
        expect(res.status).toBe(200);
        expect(leaksOf(res.body.doc as QuizDocument)).toEqual([]);
        expect(res.body.doc.items.map((i: Json) => i.id)).toEqual(
          fx.doc.items.map((i) => i.id),
        );
        expect(
          computeAnswerKeys(fx.doc, res.body.answerKeys.salt).items,
        ).toEqual(res.body.answerKeys.items);
        expect(Array.isArray(res.body.modes)).toBe(true);
        expect(
          res.body.modes.every((m: Json) =>
            (m.applicableFormats as string[]).includes(fx.format),
          ),
        ).toBe(true);
        expect(Array.isArray(res.body.myBest)).toBe(true);
        expect(Array.isArray(res.body.preload)).toBe(true);
        expectCategoryRef(res.body);
        expect(res.body.category.slug).toBe(fx.category);
        expect(res.body.preload.map((m: Json) => m.id)).toEqual(
          (res.body.doc.media ?? []).map((m: Json) => m.id),
        );
        expect(res.body.doc.media).toEqual(sanitizeDocument(fx.doc).media);
      },
    );

    it('PICTURE_BOX pictures are not listed in item order', async () => {
      const boxes = [...FIXTURES.values()].filter(
        (fx) => fx.format === 'PICTURE_BOX',
      );
      expect(boxes.length).toBeGreaterThan(0);
      let shuffled = 0;
      for (const fx of boxes) {
        const res = await client(t).get(`/quizzes/${qid(fx.id)}`);
        const served = (res.body.doc.media as Json[]).map((m) => m.id);
        expect([...served].sort()).toEqual(
          fx.doc.media!.map((m) => m.id).sort(),
        );
        if (served.join() !== fx.doc.items.map((i) => i.mediaId).join())
          shuffled += 1;
      }
      expect(shuffled).toBeGreaterThan(0);
    });

    it('is public: no token needed', async () => {
      const res = await client(t).get(`/quizzes/${qid('mcq-1')}`);
      expect(res.status).toBe(200);
      expect(res.body.myBest).toEqual([]);
      expect(quizDocumentErrors(fixtureDoc('mcq-1'))).toEqual([]);
    });

    it('404 for an unknown id and for someone else’s unpublished draft', async () => {
      expectCoded(
        await client(t).get(`/quizzes/${UNKNOWN_UUID}`),
        404,
        'QUIZ_NOT_FOUND',
      );
      const author = await signUp(t);
      const draft = await client(t, author).post('/studio/quizzes', {
        title: 'Private draft',
        format: 'CLASSIC',
      });
      expectCoded(
        await client(t, player).get(`/quizzes/${draft.body.id}`),
        404,
        'QUIZ_NOT_FOUND',
      );
      const own = await client(t, author).get(`/quizzes/${draft.body.id}`);
      expect(own.status).toBe(200);
      expect(own.body).toMatchObject({ doc: null, answerKeys: null });
    });
  });

  describe('POST /quizzes/{id}/check', () => {
    const check = (who: Actor | object, fx: string, body: object) =>
      client(t, who).post(`/quizzes/${qid(fx)}/check`, body);

    it('checks a typed answer and reveals it', async () => {
      const doc = fixtureDoc('classic-1');
      const res = await check(player, 'classic-1', {
        version: 1,
        itemId: doc.items[0].id,
        payload: { text: doc.items[0].answer!.canonical },
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        isCorrect: true,
        closeness: 1,
        reveal: { text: doc.items[0].answer!.canonical },
      });
      expect(res.body).toHaveProperty('explanation');
      const wrong = await check(player, 'classic-1', {
        version: 1,
        itemId: doc.items[0].id,
        payload: { text: 'nope' },
      });
      expect(wrong.body).toMatchObject({ isCorrect: false, closeness: 0 });
    });

    it.each(
      [...FIXTURES.values()]
        .filter((fx) => fx.doc.items.some((i) => i.input.kind === 'slider'))
        .map((fx) => fx.id),
    )('%s: a slider near miss scores partial closeness', async (fxId) => {
      const item = fixtureDoc(fxId).items.find(
        (i) => i.input.kind === 'slider',
      )!;
      const res = await check(player, fxId, {
        version: 1,
        itemId: item.id,
        payload: {
          value:
            (item.input.correctValue ?? 0) +
            (item.input.tolerance?.abs ?? 1) * 2,
        },
      });
      expect(res.body.closeness).toBeGreaterThan(0);
      expect(res.body.closeness).toBeLessThan(1);
    });

    it.each(
      [...FIXTURES.values()]
        .filter((fx) => fx.doc.items.some((i) => i.input.kind === 'point_map'))
        .map((fx) => fx.id),
    )('%s: a map pin 2° off scores partial closeness', async (fxId) => {
      const item = fixtureDoc(fxId).items.find(
        (i) => i.input.kind === 'point_map',
      )!;
      const res = await check(player, fxId, {
        version: 1,
        itemId: item.id,
        payload: {
          lat: item.input.correctPoint!.lat + 2,
          lng: item.input.correctPoint!.lng,
        },
      });
      expect(res.body.closeness).toBeGreaterThan(0);
      expect(res.body.closeness).toBeLessThan(1);
    });

    it('requires a token', async () => {
      expectCoded(
        await check({}, 'classic-1', {
          version: 1,
          itemId: 'i1',
          payload: {},
        }),
        401,
        'UNAUTHORIZED',
      );
    });

    it('validates the body', async () => {
      expectCoded(
        await check(player, 'classic-1', {
          version: 1,
          itemId: 'i1',
          payload: {},
          nope: 1,
        }),
        400,
        'VALIDATION',
      );
      expectCoded(
        await check(player, 'classic-1', { version: 0, itemId: 'i1' }),
        400,
        'VALIDATION',
      );
    });

    it('404s for unknown quiz, version and item, and for an unpublished version', async () => {
      expectCoded(
        await client(t, player).post(`/quizzes/${UNKNOWN_UUID}/check`, {
          version: 1,
          itemId: 'i1',
          payload: {},
        }),
        404,
        'QUIZ_NOT_FOUND',
      );
      expectCoded(
        await check(player, 'classic-1', {
          version: 99,
          itemId: 'i1',
          payload: {},
        }),
        404,
        'QUIZ_VERSION_NOT_FOUND',
      );
      expectCoded(
        await check(player, 'classic-1', {
          version: 1,
          itemId: 'zz',
          payload: {},
        }),
        404,
        'ITEM_NOT_FOUND',
      );
      // Version 2 is the admin's unpublished draft of the fixture.
      expectCoded(
        await check(player, 'classic-1', {
          version: 2,
          itemId: 'i1',
          payload: {},
        }),
        404,
        'QUIZ_VERSION_NOT_FOUND',
      );
    });
  });

  describe('POST /quizzes/{id}/plays over the golden fixtures', () => {
    const parityModes = [
      'classic',
      'minefield',
      'speed-run',
      'sudden-death',
      'wager-party',
      'forced-order',
      'random-order',
      'live-5',
      'trivia-bingo',
      'buzzer',
    ];

    it.each([...FIXTURES.keys()])(
      '%s: perfect, all-wrong and reference-client parity plays',
      async (fxId) => {
        const fx = FIXTURES.get(fxId)!;
        const quizId = qid(fxId);
        const classic = mode('classic');
        const rules = mergeRules(classic.rules);
        const regular = fx.doc.items.filter((i) => !i.extra).length;

        const perfectAnswers = fx.doc.items.map((item, i) => ({
          itemId: item.id,
          payload: correctPayload(item, fx.doc),
          latencyMs: 800 + i * 100,
        }));
        const perfect = await play(player, quizId, {
          version: 1,
          modeId: classic.id,
          answers: perfectAnswers,
          durationMs: 20_000,
        });
        expect(perfect.status).toBe(201);
        expect(perfect.body.correct).toBe(regular);
        expect(perfect.body.total).toBe(regular);
        expect(perfect.body.perItem.every((p: Json) => p.isCorrect)).toBe(true);
        const local = localScore(
          fx,
          perfectAnswers.map((a) => ({ ...a, isCorrect: true })),
          rules,
        );
        expect(perfect.body.score).toBe(local.score);
        expect(perfect.body.maxScore).toBe(local.maxScore);
        expect(perfect.body.bestStreak).toBe(fx.doc.items.length);
        expect(perfect.body.xpAwarded).toBe(
          Math.min(200, Math.round(local.score / 50)),
        );
        expect(perfect.body.rank).toBeGreaterThanOrEqual(1);
        expect(typeof perfect.body.playId).toBe('string');
        for (const p of perfect.body.perItem) {
          expect(p.reveal).toBeDefined();
          expect(p.points).toBeGreaterThan(0);
          const item = fx.doc.items.find((i) => i.id === p.itemId)!;
          expect(p.explanation).toBe(item.explanation ?? null);
          // PICTURE_BOX: the box's picture is handed over with the reveal.
          if (item.mediaId) expect(p.reveal.mediaId).toBe(item.mediaId);
        }

        const allWrong = await play(player, quizId, {
          version: 1,
          modeId: classic.id,
          answers: fx.doc.items.map((item) => ({
            itemId: item.id,
            payload: wrongPayload(item, fx.doc),
            latencyMs: 900,
          })),
          durationMs: 15_000,
        });
        expect(allWrong.status).toBe(201);
        expect(allWrong.body.correct).toBe(0);
        expect(allWrong.body.score).toBe(0);
        expect(allWrong.body.xpAwarded).toBe(0);
        expect(allWrong.body.perItem.some((p: Json) => p.isCorrect)).toBe(
          false,
        );

        const playable = parityModes
          .map((s) => mode(s))
          .filter(
            (m) => !!m && (m.applicableFormats as string[]).includes(fx.format),
          )
          .filter((m) => !mergeRules(m.rules).bingo.enabled)
          .slice(0, 3);
        expect(playable.length).toBeGreaterThan(0);
        for (const m of playable) {
          const r = mergeRules(m.rules);
          const answers = fx.doc.items.map((item, i) => {
            const wrong = fx.doc.items.length > 1 && i === 1;
            return {
              itemId: item.id,
              payload: wrong
                ? wrongPayload(item, fx.doc)
                : correctPayload(item, fx.doc),
              latencyMs: 500 + ((i * 731) % 3000),
              ...(r.wager.enabled && { wager: 300 }),
            };
          });
          const res = await play(player, quizId, {
            version: 1,
            modeId: m.id,
            answers,
            durationMs: 20_000,
            finished: true,
          });
          expect(res.status).toBe(201);
          const serverFlags = (res.body.perItem as Json[]).map(
            (p) => `${p.itemId}:${p.isCorrect ? 1 : 0}`,
          );
          if (r.wager.enabled) {
            expect(serverFlags).toHaveLength(fx.doc.items.length);
            continue;
          }
          const expected = localScore(
            fx,
            answers.map((a, i) => ({
              itemId: a.itemId,
              isCorrect: !(fx.doc.items.length > 1 && i === 1),
              latencyMs: a.latencyMs,
            })),
            r,
          );
          expect(serverFlags).toEqual(
            expected.perItem.map((p) => `${p.itemId}:${p.isCorrect ? 1 : 0}`),
          );
          expect({
            score: res.body.score,
            maxScore: res.body.maxScore,
            correct: res.body.correct,
          }).toEqual({
            score: expected.score,
            maxScore: expected.maxScore,
            correct: expected.correct,
          });
        }
      },
    );
  });

  describe('POST /quizzes/{id}/plays rules', () => {
    const body = (over: Record<string, unknown> = {}) => {
      const doc = fixtureDoc('classic-1');
      return {
        version: 1,
        modeId: 'classic',
        answers: doc.items.map((i) => ({
          itemId: i.id,
          payload: correctPayload(i, doc),
          latencyMs: 1000,
        })),
        durationMs: 10_000,
        ...over,
      };
    };

    it('requires a token', async () => {
      expectCoded(
        await client(t).post(`/quizzes/${qid('classic-1')}/plays`, body()),
        401,
        'UNAUTHORIZED',
      );
    });

    it('validates the body', async () => {
      expectCoded(
        await play(player, qid('classic-1'), body({ nope: 1 })),
        400,
        'VALIDATION',
      );
      const b = body();
      b.answers[0] = { ...b.answers[0], latencyMs: 3_600_001 };
      expectCoded(await play(player, qid('classic-1'), b), 400, 'VALIDATION');
      expectCoded(
        await play(player, qid('classic-1'), body({ durationMs: -1 })),
        400,
        'VALIDATION',
      );
      expectCoded(
        await play(player, qid('classic-1'), body({ context: 'LIVE' })),
        400,
        'VALIDATION',
      );
    });

    it('rejects duplicate and unknown items', async () => {
      const b = body();
      expectCoded(
        await play(
          player,
          qid('classic-1'),
          body({ answers: [b.answers[0], b.answers[0]] }),
        ),
        400,
        'DUPLICATE_ANSWER',
      );
      expectCoded(
        await play(
          player,
          qid('classic-1'),
          body({ answers: [{ ...b.answers[0], itemId: 'zz' }] }),
        ),
        400,
        'UNKNOWN_ITEM',
      );
    });

    it('rejects modes that are unknown or do not apply', async () => {
      expectCoded(
        await play(player, qid('classic-1'), body({ modeId: 'nope' })),
        404,
        'MODE_NOT_FOUND',
      );
      expectCoded(
        await play(player, qid('classic-1'), body({ modeId: 'live-5' })),
        400,
        'MODE_NOT_APPLICABLE',
      );
      expectCoded(
        await play(player, qid('classic-1'), body({ modeId: 'party' })),
        400,
        'MODE_LIVE_ONLY',
      );
    });

    it('404s for an unknown quiz, an unknown version and someone else’s draft version', async () => {
      expectCoded(
        await play(player, UNKNOWN_UUID, body()),
        404,
        'QUIZ_NOT_FOUND',
      );
      expectCoded(
        await play(player, qid('classic-1'), body({ version: 99 })),
        404,
        'QUIZ_VERSION_NOT_FOUND',
      );
      expectCoded(
        await play(player, qid('classic-1'), body({ version: 2 })),
        404,
        'QUIZ_VERSION_NOT_FOUND',
      );
    });

    it('a guest play scores but never ranks', async () => {
      const g = await guest(t);
      const res = await play(g, qid('classic-1'), body());
      expect(res.status).toBe(201);
      expect(res.body.correct).toBe(6);
      expect(res.body.rank).toBeNull();
      const lb = await t.prisma.leaderboardEntry.findMany({
        where: { userId: g.id },
      });
      expect(lb).toEqual([]);
    });

    it('plays at the chosen level: HARD scores more, is stored, RANDOM is refused', async () => {
      const fx = FIXTURES.get('classic-1')!;
      const medium = await play(player, qid('classic-1'), body());
      const hard = await play(
        player,
        qid('classic-1'),
        body({ difficulty: 'HARD' }),
      );
      expect(hard.status).toBe(201);
      const rules = applyDifficulty(mergeRules(mode('classic').rules), 'HARD');
      const local = localScore(
        fx,
        body().answers.map((a) => ({ ...a, isCorrect: true })),
        rules,
      );
      expect(hard.body.score).toBe(local.score);
      expect(hard.body.maxScore).toBe(local.maxScore);
      expect(hard.body.score).toBeGreaterThan(medium.body.score);
      const rows = await t.prisma.quizPlay.findMany({
        where: { id: { in: [medium.body.playId, hard.body.playId] } },
        select: { id: true, difficulty: true },
      });
      expect(rows.find((r) => r.id === medium.body.playId)?.difficulty).toBe(
        'MEDIUM',
      );
      expect(rows.find((r) => r.id === hard.body.playId)?.difficulty).toBe(
        'HARD',
      );
      const mine = await client(t, player).get('/me/plays');
      expect(mine.body.items[0]).toMatchObject({
        id: hard.body.playId,
        difficulty: 'HARD',
      });
      expectCoded(
        await play(player, qid('classic-1'), body({ difficulty: 'RANDOM' })),
        400,
        'VALIDATION',
      );
    });

    it('EASY minefield survives two misses; HARD stops at the first', async () => {
      const doc = fixtureDoc('classic-1');
      const answers = body().answers;
      answers[0] = { ...answers[0], payload: wrongPayload(doc.items[0], doc) };
      answers[1] = { ...answers[1], payload: wrongPayload(doc.items[1], doc) };
      const easy = await play(
        player,
        qid('classic-1'),
        body({ modeId: 'minefield', answers, difficulty: 'EASY' }),
      );
      expect(easy.status).toBe(201);
      expect(easy.body.correct).toBeGreaterThan(0);
      const hard = await play(
        player,
        qid('classic-1'),
        body({ modeId: 'minefield', answers, difficulty: 'HARD' }),
      );
      expect(hard.body.correct).toBe(0);
    });

    it('a gave-up play does not rank; minefield stops at the first miss', async () => {
      const gaveUp = await play(
        player,
        qid('classic-3'),
        body({ ...minimal('classic-3'), gaveUp: true, finished: false }),
      );
      expect(gaveUp.body.rank).toBeNull();
      const doc = fixtureDoc('classic-1');
      const answers = body().answers;
      answers[0] = { ...answers[0], payload: wrongPayload(doc.items[0], doc) };
      const mine = await play(
        player,
        qid('classic-1'),
        body({ modeId: 'minefield', answers }),
      );
      expect(mine.body.correct).toBe(0);
      expect(mine.body.perItem.every((p: Json) => !p.isCorrect)).toBe(true);
    });

    it('a claimed zero latency earns the floor speed, not an instant answer', async () => {
      const fx = FIXTURES.get('mcq-1')!;
      const speed = mode('speed-run');
      const rules = mergeRules(speed.rules);
      const answers = fx.doc.items.map((item) => ({
        itemId: item.id,
        payload: correctPayload(item, fx.doc),
        latencyMs: 0,
      }));
      const res = await play(player, qid('mcq-1'), {
        version: 1,
        modeId: speed.id,
        answers,
        durationMs: 0,
      });
      expect(res.status).toBe(201);
      const asSent = localScore(
        fx,
        answers.map((a) => ({ ...a, isCorrect: true })),
        rules,
      );
      const floored = localScore(
        fx,
        answers.map((a) => ({
          ...a,
          isCorrect: true,
          latencyMs: MIN_ANSWER_MS,
        })),
        rules,
      );
      expect(res.body.score).toBe(floored.score);
      expect(res.body.score).toBeLessThan(asSent.score);
      const row = await t.prisma.quizPlay.findUniqueOrThrow({
        where: { id: res.body.playId },
      });
      expect(row.durationMs).toBe(fx.doc.items.length * MIN_ANSWER_MS);
    });

    it('a play cannot claim a duration shorter than its answers', async () => {
      const res = await play(player, qid('classic-1'), {
        ...body(),
        answers: body().answers.map((a) => ({ ...a, latencyMs: 3000 })),
        durationMs: 1,
      });
      const mine = await client(t, player).get('/me/plays');
      const row = mine.body.items.find((p: Json) => p.id === res.body.playId);
      expect(row.durationMs).toBe(6 * 3000);
    });

    it('is rate limited per route: ten plays per ten seconds', async () => {
      const farmer = await signUp(t);
      await resetThrottles(t);
      const c = client(t, farmer);
      for (let i = 0; i < 10; i++) {
        const res = await c.post(`/quizzes/${qid('classic-1')}/plays`, body());
        expect(res.status).toBe(201);
      }
      // Past the global one-second window, so only the route limit applies.
      await new Promise((r) => setTimeout(r, 1100));
      expectCoded(
        await c.post(`/quizzes/${qid('classic-1')}/plays`, body()),
        429,
        'RATE_LIMITED',
      );
      expect((await c.get('/me/plays')).status).toBe(200);
      await resetThrottles(t);
    });

    function minimal(fx: string) {
      const doc = fixtureDoc(fx);
      return {
        answers: doc.items.slice(0, 1).map((i) => ({
          itemId: i.id,
          payload: correctPayload(i, doc),
          latencyMs: 1000,
        })),
      };
    }
  });

  describe('GET /quizzes/{id}/bingo-card', () => {
    const bingoQuiz = () => qid('clickable-5');

    it('deals a card and the play rebuilds it from the seed', async () => {
      const fx = FIXTURES.get('clickable-5')!;
      const card = await client(t, player).get(
        `/quizzes/${bingoQuiz()}/bingo-card?modeId=trivia-bingo`,
      );
      expect(card.status).toBe(200);
      expect(card.body).toEqual({
        cardSeed: expect.any(String),
        size: 5,
        cells: expect.any(Array),
        lineBonus: expect.any(Number),
      });
      expect(card.body.cells).toHaveLength(25);
      const poolIds = new Set(fx.doc.pool!.map((o) => o.id));
      expect(card.body.cells.every((c: Json) => poolIds.has(c.id))).toBe(true);

      const res = await play(player, bingoQuiz(), {
        version: 1,
        modeId: 'trivia-bingo',
        cardSeed: card.body.cardSeed,
        durationMs: 30_000,
        answers: fx.doc.items.map((i) => ({
          itemId: i.id,
          payload: correctPayload(i, fx.doc),
          latencyMs: 1500,
        })),
      });
      expect(res.status).toBe(201);
      expect(res.body.bingo.cells).toEqual(
        card.body.cells.map((c: Json) => c.id),
      );
      expect(res.body.bingo.lines).toBeGreaterThanOrEqual(1);
      expect(res.body.bingo.bonus).toBeGreaterThanOrEqual(card.body.lineBonus);
      expect(res.body.correct).toBe(res.body.bingo.bingoAtItem);
      expect(res.body.total).toBe(25);
    });

    it('the line bonus follows the level', async () => {
      const medium = await client(t, player).get(
        `/quizzes/${bingoQuiz()}/bingo-card?modeId=trivia-bingo`,
      );
      const hard = await client(t, player).get(
        `/quizzes/${bingoQuiz()}/bingo-card?modeId=trivia-bingo&difficulty=HARD`,
      );
      expect(hard.status).toBe(200);
      expect(hard.body.lineBonus).toBeGreaterThan(medium.body.lineBonus);
    });

    it('a bingo play without a seed is refused', async () => {
      expectCoded(
        await play(player, bingoQuiz(), {
          version: 1,
          modeId: 'trivia-bingo',
          answers: [],
          durationMs: 0,
        }),
        400,
        'BINGO_CARD_REQUIRED',
      );
    });

    it('needs a bingo mode, a known quiz, a token and valid query', async () => {
      expectCoded(
        await client(t, player).get(
          `/quizzes/${bingoQuiz()}/bingo-card?modeId=classic`,
        ),
        400,
        'MODE_NOT_BINGO',
      );
      expectCoded(
        await client(t, player).get(
          `/quizzes/${bingoQuiz()}/bingo-card?modeId=nope`,
        ),
        404,
        'MODE_NOT_FOUND',
      );
      expectCoded(
        await client(t, player).get(
          `/quizzes/${UNKNOWN_UUID}/bingo-card?modeId=trivia-bingo`,
        ),
        404,
        'QUIZ_NOT_PUBLISHED',
      );
      expectCoded(
        await client(t, player).get(
          `/quizzes/${bingoQuiz()}/bingo-card?modeId=trivia-bingo&version=2`,
        ),
        404,
        'QUIZ_VERSION_NOT_FOUND',
      );
      expectCoded(
        await client(t).get(
          `/quizzes/${bingoQuiz()}/bingo-card?modeId=trivia-bingo`,
        ),
        401,
        'UNAUTHORIZED',
      );
      expectCoded(
        await client(t, player).get(`/quizzes/${bingoQuiz()}/bingo-card`),
        400,
        'VALIDATION',
      );
      expectCoded(
        await client(t, player).get(
          `/quizzes/${bingoQuiz()}/bingo-card?modeId=trivia-bingo&nope=1`,
        ),
        400,
        'VALIDATION',
      );
    });
  });

  describe('GET /quizzes/{id}/leaderboard', () => {
    it('ranks the player after the fixture plays and shows their own rank', async () => {
      const res = await client(t, player).get(
        `/quizzes/${qid('classic-1')}/leaderboard`,
      );
      expect(res.status).toBe(200);
      expect(res.body.modeId).toBe(mode('classic').id);
      const mine = (res.body.entries as Json[]).find(
        (e) => e.userId === player.id,
      );
      expect(mine).toEqual(
        expect.objectContaining({
          rank: expect.any(Number),
          bestScore: expect.any(Number),
          name: player.name,
        }),
      );
      expect(res.body.me).toEqual({
        rank: mine!.rank,
        bestScore: mine!.bestScore,
        bestTimeMs: mine!.bestTimeMs,
      });
      const ranks = (res.body.entries as Json[]).map((e) => e.rank);
      expect(ranks).toEqual(ranks.map((_, i) => i + 1));
    });

    it('works anonymously, by mode and by country', async () => {
      const anon = await client(t).get(
        `/quizzes/${qid('classic-1')}/leaderboard?limit=5`,
      );
      expect(anon.status).toBe(200);
      expect(anon.body.me).toBeNull();
      const minefield = await client(t, player).get(
        `/quizzes/${qid('classic-1')}/leaderboard?modeId=minefield`,
      );
      // Off the list of modes, and still a mode with its scores.
      const { body: mode } = await client(t).get('/modes/minefield');
      expect(mode.slug).toBe('minefield');
      expect(minefield.body.modeId).toBe(mode.id);
      const country = await client(t, player).get(
        `/quizzes/${qid('classic-1')}/leaderboard?scope=country`,
      );
      expect(country.status).toBe(200);
    });

    it('404s for unknown or non-public quizzes; validates the query', async () => {
      expectCoded(
        await client(t).get(`/quizzes/${UNKNOWN_UUID}/leaderboard`),
        404,
        'QUIZ_NOT_FOUND',
      );
      const author = await signUp(t);
      const draft = await client(t, author).post('/studio/quizzes', {
        title: 'Not public',
        format: 'CLASSIC',
      });
      expectCoded(
        await client(t, author).get(`/quizzes/${draft.body.id}/leaderboard`),
        404,
        'QUIZ_NOT_FOUND',
      );
      for (const q of ['scope=world', 'limit=101', 'nope=1'])
        expectCoded(
          await client(t).get(`/quizzes/${qid('classic-1')}/leaderboard?${q}`),
          400,
          'VALIDATION',
        );
    });
  });

  describe('GET /me/plays', () => {
    it('lists my plays newest first with cursor paging', async () => {
      const first = await client(t, player).get('/me/plays');
      expect(first.status).toBe(200);
      expect(first.body.items).toHaveLength(20);
      expect(first.body.nextCursor).toBe(first.body.items[19].id);
      const p = first.body.items[0];
      expect(p).toEqual(
        expect.objectContaining({
          id: expect.any(String),
          score: expect.any(Number),
          maxScore: expect.any(Number),
          correct: expect.any(Number),
          total: expect.any(Number),
          durationMs: expect.any(Number),
          finished: expect.any(Boolean),
          context: 'SOLO',
          modeId: expect.any(String),
          quiz: expect.objectContaining({
            id: expect.any(String),
            title: expect.any(String),
            format: expect.any(String),
          }),
        }),
      );
      for (const x of first.body.items) {
        expect(Object.keys(x.quiz).sort()).toEqual(
          [
            'category',
            'categoryId',
            'coverMediaId',
            'format',
            'id',
            'isPremium',
            'lang',
            'title',
          ].sort(),
        );
        expectCategoryRef(x.quiz);
      }
      const times = first.body.items.map((x: Json) => Date.parse(x.createdAt));
      expect([...times].sort((a, b) => b - a)).toEqual(times);
      const second = await client(t, player).get(
        `/me/plays?cursor=${first.body.nextCursor}`,
      );
      const firstIds = new Set(first.body.items.map((x: Json) => x.id));
      expect(second.body.items.length).toBeGreaterThan(0);
      expect(second.body.items.some((x: Json) => firstIds.has(x.id))).toBe(
        false,
      );
    });

    it('q filters by quiz title, case-insensitively', async () => {
      const first = await client(t, player).get('/me/plays');
      const title: string = first.body.items[0].quiz.title;
      const needle = title.slice(0, Math.min(6, title.length));
      const hit = await client(t, player).get(
        `/me/plays?q=${encodeURIComponent(needle)}`,
      );
      expect(hit.status).toBe(200);
      expect(hit.body.items.length).toBeGreaterThan(0);
      for (const p of hit.body.items)
        expect(p.quiz.title.toLowerCase()).toContain(needle.toLowerCase());
      const upper = needle.toUpperCase();
      if (upper.length === needle.length) {
        const same = await client(t, player).get(
          `/me/plays?q=${encodeURIComponent(upper)}`,
        );
        expect(same.body.items.map((x: Json) => x.id)).toEqual(
          hit.body.items.map((x: Json) => x.id),
        );
      }
      const miss = await client(t, player).get('/me/plays?q=no-such-quiz-zz');
      expect(miss.body).toEqual({ items: [], nextCursor: null });
      const blank = await client(t, player).get('/me/plays?q=%20%20');
      expect(blank.body.items).toHaveLength(20);
    });

    it('is private to the caller and needs a token', async () => {
      const fresh = await signUp(t);
      const res = await client(t, fresh).get('/me/plays');
      expect(res.body).toEqual({ items: [], nextCursor: null });
      expectCoded(await client(t).get('/me/plays'), 401, 'UNAUTHORIZED');
    });
  });

  describe('POST /quizzes/{id}/disputes', () => {
    let author: Actor;
    let disputer: Actor;
    let quizId: string;
    let doc: QuizDocument;

    const dispute = async (body: object, who: Actor | object = disputer) => {
      await resetThrottles(t);
      return client(t, who).post(`/quizzes/${quizId}/disputes`, body);
    };

    beforeAll(async () => {
      author = await signUp(t);
      disputer = await signUp(t);
      doc = fixtureDoc('classic-1');
      doc.items[0].answer = { canonical: 'القاهرة', aliases: ['Cairo'] };
      const mcq = fixtureDoc('classic-3').items.find(
        (i) => i.input.kind === 'mcq',
      )!;
      doc.items.push({ ...mcq, id: 'mcq1' });
      doc.settings.allowedInputs = ['typed', 'mcq'];
      const draft = await client(t, author).post('/studio/quizzes', {
        title: 'Referee quiz',
        format: 'CLASSIC',
        lang: 'ar-EG',
        doc,
      });
      expect(draft.status).toBe(201);
      quizId = draft.body.id;
      const pub = await client(t, author).post(
        `/studio/quizzes/${quizId}/publish`,
      );
      expect(pub.status).toBe(201);
      await approveQuiz(t, quizId);
    });

    afterEach(() => t.ai.respondWith(null));

    it('a near miss is accepted by fuzzy matching and stored as an alias for everyone', async () => {
      const near = await dispute({ itemId: 'i1', typed: 'Cairoo' });
      expect(near.status).toBe(201);
      expect(near.body).toEqual({
        accepted: true,
        source: 'fuzzy',
        alias: 'Cairoo',
        reason: expect.any(String),
      });
      const now = await client(t, player).post(`/quizzes/${quizId}/check`, {
        version: 1,
        itemId: 'i1',
        payload: { text: 'cairoo' },
      });
      expect(now.body.isCorrect).toBe(true);
      const draft = await client(t, author).get(`/studio/quizzes/${quizId}`);
      expect(draft.body.doc.items[0].answer.aliases).toContain('Cairoo');
    });

    it('an answer the matcher already accepts is reported as such', async () => {
      const res = await dispute({ itemId: 'i1', typed: 'القاهره' });
      expect(res.body).toMatchObject({ accepted: true, source: 'match' });
    });

    it('a different answer is rejected by the rules without the AI', async () => {
      const res = await dispute({ itemId: 'i1', typed: 'Paris' });
      expect(res.body).toMatchObject({
        accepted: false,
        source: 'rules',
        alias: null,
      });
    });

    it('the AI referee decides when it is available', async () => {
      t.ai.respondWith(() => ({ accepted: false, reason: 'different city' }));
      expect(
        (await dispute({ itemId: 'i1', typed: 'Alexandria' })).body,
      ).toEqual({
        accepted: false,
        source: 'ai',
        alias: null,
        reason: 'different city',
      });
      t.ai.respondWith(() => ({
        accepted: true,
        reason: 'transliteration',
        alias: 'El Qahera',
      }));
      expect(
        (await dispute({ itemId: 'i1', typed: 'el qahera' })).body,
      ).toEqual({
        accepted: true,
        source: 'ai',
        alias: 'El Qahera',
        reason: 'transliteration',
      });
      t.ai.respondWith(null);
      const check = await client(t, player).post(`/quizzes/${quizId}/check`, {
        version: 1,
        itemId: 'i1',
        payload: { text: 'El Qahera' },
      });
      expect(check.body.isCorrect).toBe(true);
    });

    it('404 for an unknown item or quiz; 400 for a non-typed item', async () => {
      expectCoded(
        await dispute({ itemId: 'nope', typed: 'x' }),
        404,
        'ITEM_NOT_FOUND',
      );
      expectCoded(
        await dispute({ itemId: 'mcq1', typed: 'x' }),
        400,
        'NOT_TYPED',
      );
      await resetThrottles(t);
      expectCoded(
        await client(t, disputer).post(`/quizzes/${UNKNOWN_UUID}/disputes`, {
          itemId: 'i1',
          typed: 'x',
        }),
        404,
        'QUIZ_NOT_FOUND',
      );
      expectCoded(
        await dispute({ itemId: 'i1', typed: 'x', version: 2 }),
        404,
        'QUIZ_VERSION_NOT_FOUND',
      );
    });

    it('validates the body and needs a token', async () => {
      expectCoded(
        await dispute({ itemId: 'i1', typed: 'x', nope: 1 }),
        400,
        'VALIDATION',
      );
      expectCoded(
        await dispute({ itemId: 'i1', typed: '' }),
        400,
        'VALIDATION',
      );
      expectCoded(
        await dispute({ itemId: 'i1', typed: 'x' }, {}),
        401,
        'UNAUTHORIZED',
      );
    });

    it('is capped at twenty a day per user', async () => {
      const day = new Date().toISOString().slice(0, 10);
      const capped = await signUp(t);
      await t.redis.client.set(`dispute:${capped.id}:${day}`, '20');
      expectCoded(
        await dispute({ itemId: 'i1', typed: 'Paris' }, capped),
        403,
        'DISPUTE_LIMIT',
      );
    });
  });
});
