import { randomBytes } from 'crypto';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, guest, setFlags, signUp } from '../kit/actors';
import { expectCategoryRef, expectCode, taxonomy, until } from '../kit/content';
import type { GenerateOptions } from '../../src/ai/ai.service';
import { THEME_SYSTEM, VERIFY_SYSTEM } from '../../src/pack/pack.prompts';
import { DRAFT_SYSTEM } from '../../src/studio/ai-draft.prompts';

export const COVERS = [
  'POST /packs/ai',
  'GET /packs/ai/mine',
  'GET /packs/ai/{id}',
  'POST /packs/ai/{id}/feedback',
  'GET /admin/ai-packs',
  'POST /admin/ai-packs/{id}/retract',
];

const UNKNOWN = '00000000-0000-4000-8000-000000000000';

const PACK_KEYS = [
  'id',
  'status',
  'generator',
  'lang',
  'title',
  'description',
  'theme',
  'difficulty',
  'items',
  'progress',
  'reaction',
  'degradedReason',
  'failReason',
  'expiresAt',
  'createdAt',
];

const PACK_QUIZ_KEYS = [
  'id',
  'title',
  'description',
  'lang',
  'format',
  'categoryId',
  'subcategoryId',
  'tags',
  'difficulty',
  'status',
  'publishedVersion',
  'isPremium',
  'itemCount',
  'drawCount',
  'estimatedSeconds',
  'coverMediaId',
  'isAiGenerated',
  'plays',
  'avgScorePct',
  'ratingSum',
  'ratingCount',
  'author',
  'category',
];

function expectPack(p: Record<string, any>) {
  expect(Object.keys(p).sort()).toEqual([...PACK_KEYS].sort());
  expect(p.progress.total).toBe(p.items.length);
  for (const i of p.items) {
    expect(Object.keys(i).sort()).toEqual(
      ['order', 'played', 'playedAt', 'quiz', 'reaction', 'source'].sort(),
    );
    expect(Object.keys(i.quiz).sort()).toEqual([...PACK_QUIZ_KEYS].sort());
    expectCategoryRef(i.quiz);
  }
}

/**
 * Stands in for the model across the three pack prompts: picks the candidate
 * with the least content (so a quiz must be generated), writes a valid
 * eight-item MCQ quiz with prompts unique to this run, and passes verification.
 */
function packModel(opts: GenerateOptions): object {
  if (opts.system === THEME_SYSTEM) {
    const candidates = [
      ...opts.user.matchAll(/id=(\S+) \|.*quizzes=(\d+)/g),
    ].map((m) => ({ id: m[1], n: Number(m[2]) }));
    candidates.sort((a, b) => a.n - b.n);
    return {
      candidateId: candidates[0].id,
      title: 'باقة الاختبار',
      description: 'وصف قصير',
    };
  }
  if (opts.system === DRAFT_SYSTEM) {
    const run = randomBytes(4).toString('hex');
    return {
      version: 1,
      format: 'MULTIPLE_CHOICE',
      settings: { defaultInput: 'mcq', allowedInputs: ['mcq'] },
      items: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
        id: `i${n}`,
        prompt: { kind: 'text', text: `سؤال ${n} رقم ${run}؟` },
        input: {
          kind: 'mcq',
          options: [1, 2, 3, 4].map((o) => ({
            id: `i${n}o${o}`,
            text: `خيار ${n}-${o}`,
          })),
          correctOptionId: `i${n}o1`,
        },
        explanation: `شرح ${n}`,
      })),
    };
  }
  if (opts.system === VERIFY_SYSTEM) return { verdict: 'pass', issues: [] };
  return { likely: 'unsure', severity: 'low', note: 'test' };
}

describe('packs (e2e)', () => {
  let t: TestApp;
  let admin: Actor;
  let restoreFlags: () => Promise<void>;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await asAdmin(t);
    restoreFlags = await setFlags(t, admin, { ai_packs: true });
  });
  afterAll(async () => {
    t.ai.respondWith(null);
    await restoreFlags();
    await t.close();
  });
  beforeEach(async () => {
    await resetThrottles(t);
    t.ai.respondWith(null);
  });

  const request = async (who: Actor, body: object = { lang: 'ar-EG' }) => {
    await resetThrottles(t);
    return client(t, who).post('/packs/ai', body);
  };
  const read = (who: Actor, id: string) =>
    client(t, who).get(`/packs/ai/${id}`);
  const settled = async (who: Actor, id: string) =>
    (
      await until(
        () => read(who, id),
        (r) => r.body?.status !== 'PENDING',
        20_000,
        250,
      )
    ).body;

  /** Plays one pack item through the normal play flow with the PACK context. */
  async function playItem(who: Actor, packId: string, quizId: string) {
    const c = client(t, who);
    const quiz = await c.get(`/quizzes/${quizId}`);
    expect(quiz.status).toBe(200);
    const mode =
      quiz.body.modes.find((m: any) => m.slug === 'classic') ??
      quiz.body.modes.find((m: any) => !m.rules?.bingo?.enabled) ??
      quiz.body.modes[0];
    return c.post(`/quizzes/${quizId}/plays`, {
      version: quiz.body.publishedVersion,
      modeId: mode.id,
      durationMs: 5000,
      finished: true,
      context: 'PACK',
      packId,
      answers: [],
    });
  }

  describe('the end-to-end flow, AI build', () => {
    let owner: Actor;
    let stranger: Actor;
    let pack: Record<string, any>;
    let generated: Record<string, any>;
    let modelCalls: string[] = [];

    let sports: string;

    beforeAll(async () => {
      [owner, stranger] = await Promise.all([signUp(t), signUp(t)]);
      sports = (await taxonomy(t)).category('sports').id;
      // A shelf quiz left by an interrupted run would fill the pack and skip generation.
      await t.prisma.quiz.updateMany({
        where: { author: { username: 'lamma_ai' }, status: 'UNLISTED' },
        data: { status: 'REMOVED', removedAt: new Date() },
      });
    });

    it('is refused while the flag is off', async () => {
      const restore = await setFlags(t, admin, { ai_packs: false });
      try {
        expectCode(await request(stranger, {}), 403, 'AI_PACKS_OFF');
      } finally {
        await restore();
      }
    });

    it('queues an AI pack, builds it in the worker and labels the generated quiz', async () => {
      t.ai.respondWith(packModel);
      const before = t.ai.calls.length;
      // Sports has fewer than four Arabic quizzes, so the worker must write one.
      const created = await request(owner, {
        lang: 'ar-EG',
        categoryId: sports,
      });
      expect(created.status).toBe(201);
      expectPack(created.body);
      expect(created.body).toMatchObject({
        status: 'PENDING',
        generator: 'AI',
        items: [],
        degradedReason: null,
      });

      pack = await settled(owner, created.body.id);
      expectPack(pack);
      expect(pack.status).toBe('READY');
      expect(pack.degradedReason).toBeNull();
      expect(pack.items.length).toBeGreaterThanOrEqual(2);
      modelCalls = t.ai.calls.slice(before).map((c) => c.system);
      // The theme prompt runs only when there is more than one candidate.
      const themed = modelCalls[0] === THEME_SYSTEM;
      expect(modelCalls).toEqual([
        ...(themed ? [THEME_SYSTEM] : []),
        DRAFT_SYSTEM,
        VERIFY_SYSTEM,
      ]);
      expect(pack.title).toBe(
        themed ? 'باقة الاختبار' : pack.theme.subcategory.nameAr,
      );
      if (themed) expect(pack.description).toBe('وصف قصير');
      expect(pack.theme.subcategory.id).toBeTruthy();
      expect(pack.theme.category.id).toBe(sports);
      expect(
        pack.items.every(
          (i: any) =>
            i.played === false && i.quiz?.id && i.quiz?.title && i.quiz?.author,
        ),
      ).toBe(true);
      expect(
        pack.items.every(
          (i: any) =>
            i.source === 'CATALOGUE' ||
            (i.quiz.isAiGenerated === true &&
              i.quiz.author.username === 'lamma_ai'),
        ),
      ).toBe(true);
      expect(pack.items.map((i: any) => i.order)).toEqual(
        pack.items.map((_: any, n: number) => n),
      );
      generated = pack.items.find((i: any) => i.source === 'GENERATED');
      expect(generated).toBeDefined();
      expect(pack.items[0]).toBe(generated);
      expect(generated.quiz).toMatchObject({
        status: 'UNLISTED',
        format: expect.stringMatching(/^(MULTIPLE_CHOICE|CLASSIC)$/),
        tags: ['ai-pack'],
        itemCount: 8,
        categoryId: sports,
        category: { id: sports, slug: 'sports' },
      });
    });

    it('keeps the pack and its generated quiz private to the owner', async () => {
      expectCode(await read(stranger, pack.id), 404, 'PACK_NOT_FOUND');
      expectCode(
        await client(t, stranger).get(`/quizzes/${generated.quiz.id}`),
        404,
      );
      expect(
        (await client(t, owner).get(`/quizzes/${generated.quiz.id}`)).status,
      ).toBe(200);
      const search = await client(t).get(
        `/search?q=${encodeURIComponent(generated.quiz.title.slice(0, 12))}&lang=ar-EG`,
      );
      expect(
        search.body.items.some((q: any) => q.id === generated.quiz.id),
      ).toBe(false);
    });

    it('a pack play is scored and marks the item played', async () => {
      const item = pack.items[0];
      const play = await playItem(owner, pack.id, item.quiz.id);
      expect(play.status).toBe(201);
      expect(typeof play.body.score).toBe('number');
      expect(play.body.playId).toBeTruthy();
      const after = (await read(owner, pack.id)).body;
      expect(after.items[0].played).toBe(true);
      expect(after.items[0].playedAt).toBeTruthy();
      expect(after.progress).toEqual({ played: 1, total: pack.items.length });
    });

    it('records quiz and pack feedback; a report opens only for an AI-written quiz', async () => {
      const item = pack.items[0];
      const fb = await client(t, owner).post(`/packs/ai/${pack.id}/feedback`, {
        reaction: 'down',
        quizId: item.quiz.id,
        reason: 'wrong_answer',
      });
      expect(fb.status).toBe(201);
      expect(fb.body).toEqual({
        ok: true,
        reported: item.source !== 'CATALOGUE',
      });
      const reports = await t.prisma.report.findMany({
        where: { targetId: item.quiz.id, reporterId: owner.id },
      });
      expect(reports).toHaveLength(1);
      expect(reports[0]).toMatchObject({
        targetType: 'QUIZ',
        reason: 'wrong_answer',
        details: `AI pack ${pack.id}`,
      });

      const catalogue = pack.items.find((i: any) => i.source !== 'GENERATED');
      const fb2 = await client(t, owner).post(`/packs/ai/${pack.id}/feedback`, {
        reaction: 'down',
        quizId: catalogue.quiz.id,
        reason: 'wrong_answer',
      });
      expect(fb2.body).toEqual({ ok: true, reported: false });

      const fbPack = await client(t, owner).post(
        `/packs/ai/${pack.id}/feedback`,
        { reaction: 'up' },
      );
      expect(fbPack.body).toEqual({ ok: true, reported: false });
      const after = (await read(owner, pack.id)).body;
      expect(after.reaction).toBe('up');
      expect(after.items[0].reaction).toBe('down');

      expectCode(
        await client(t, stranger).post(`/packs/ai/${pack.id}/feedback`, {
          reaction: 'up',
        }),
        404,
        'PACK_NOT_FOUND',
      );
    });

    it('mine lists the pack', async () => {
      const mine = await client(t, owner).get('/packs/ai/mine');
      expect(mine.status).toBe(200);
      expect(mine.body.items.some((p: any) => p.id === pack.id)).toBe(true);
      expect('nextCursor' in mine.body).toBe(true);
      mine.body.items.forEach(expectPack);
    });

    it('a second request within 10 s is throttled', async () => {
      t.ai.respondWith(packModel);
      const c = client(t, owner);
      await resetThrottles(t);
      const first = await c.post('/packs/ai', { lang: 'ar-EG' });
      expect(first.status).toBe(201);
      expect(first.body.degradedReason).toBe('quota');
      expectCode(await c.post('/packs/ai', {}), 429, 'RATE_LIMITED');
    });

    it('the admin list shows the pack with its user, usage and generated quiz', async () => {
      const list = await client(t, admin).get('/admin/ai-packs?status=READY');
      expect(list.status).toBe(200);
      expect(list.body.items.every((p: any) => p.status === 'READY')).toBe(
        true,
      );
      const row = list.body.items.find((p: any) => p.id === pack.id);
      expect(row).toBeDefined();
      expect(row.user).toMatchObject({ id: owner.id, name: owner.name });
      expect(row.usage.calls).toBe(modelCalls.length);
      expect(row.generatedQuiz).toMatchObject({
        id: generated.quiz.id,
        reviewNotes: expect.objectContaining({ verdict: 'pass' }),
      });
    });

    it('retract expires the pack and removes the AI-written quiz', async () => {
      const res = await client(t, admin).post(
        `/admin/ai-packs/${pack.id}/retract`,
      );
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ ok: true });
      const after = (await read(owner, pack.id)).body;
      expect(after.status).toBe('EXPIRED');
      expect(
        after.items.some((i: any) => i.quiz.id === generated.quiz.id),
      ).toBe(false);
      expectCode(
        await client(t, owner).get(`/quizzes/${generated.quiz.id}`),
        404,
      );
      const audit = await t.prisma.auditLog.findFirst({
        where: { action: 'ai.pack_retracted', resourceId: pack.id },
      });
      expect(audit?.userId).toBe(admin.id);
    });
  });

  describe('POST /packs/ai', () => {
    it('without an AI provider builds a READY rules pack right away', async () => {
      const u = await signUp(t);
      const res = await request(u);
      expect(res.status).toBe(201);
      expectPack(res.body);
      expect(res.body).toMatchObject({
        status: 'READY',
        generator: 'RULES',
        degradedReason: 'ai_unavailable',
        lang: 'ar-EG',
      });
      expect(res.body.items.length).toBeGreaterThanOrEqual(2);
      expect(res.body.items.every((i: any) => i.source !== 'GENERATED')).toBe(
        true,
      );
      expect(res.body.title).toBe(res.body.theme.subcategory.nameAr);
    });

    it('a guest always gets a rules pack', async () => {
      t.ai.respondWith(packModel);
      const g = await guest(t);
      const res = await request(g, { lang: 'en' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        generator: 'RULES',
        degradedReason: 'guest',
      });
      expect(['READY', 'FAILED']).toContain(res.body.status);
    });

    it('a category constrains the theme', async () => {
      const geo = (await taxonomy(t)).category('geography');
      const u = await signUp(t);
      const res = await request(u, { lang: 'ar-EG', categoryId: geo.id });
      expect(res.body.status).toBe('READY');
      expect(res.body.theme.category.id).toBe(geo.id);
    });

    it('400 for an unknown category', async () => {
      const u = await signUp(t);
      expectCode(
        await request(u, { categoryId: UNKNOWN }),
        400,
        'CATEGORY_NOT_FOUND',
      );
    });

    it('409 while another pack is still being built', async () => {
      const u = await signUp(t);
      await t.prisma.aiPack.create({
        data: {
          userId: u.id,
          lang: 'ar-EG',
          status: 'PENDING',
          generator: 'AI',
          title: 'x',
          seed: 'seed',
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      });
      expectCode(await request(u), 409, 'AI_PACK_PENDING');
    });

    it.each([
      [{ lang: 'xx' }],
      [{ categoryId: 'geography' }],
      [{ theme: 'space' }],
    ])('400 VALIDATION for %j', async (body) => {
      expectCode(await request(await signUp(t), body), 400, 'VALIDATION');
    });

    it('401 without a token', async () => {
      expect((await client(t).post('/packs/ai', {})).status).toBe(401);
    });
  });

  describe('reads and feedback', () => {
    let owner: Actor;
    let pack: Record<string, any>;

    beforeAll(async () => {
      owner = await signUp(t);
      pack = (await request(owner)).body;
    });

    it('GET /packs/ai/{id}: 401 and 404', async () => {
      expect((await client(t).get(`/packs/ai/${pack.id}`)).status).toBe(401);
      expectCode(await read(owner, UNKNOWN), 404, 'PACK_NOT_FOUND');
      const res = await read(owner, pack.id);
      expect(res.status).toBe(200);
      expectPack(res.body);
    });

    it('GET /packs/ai/mine pages with a cursor', async () => {
      expect((await client(t).get('/packs/ai/mine')).status).toBe(401);
      const second = (await request(owner, { lang: 'en' })).body;
      const page1 = await client(t, owner).get('/packs/ai/mine?limit=1');
      expect(page1.body.items.map((p: any) => p.id)).toEqual([second.id]);
      expect(page1.body.nextCursor).toBe(second.id);
      const page2 = await client(t, owner).get(
        `/packs/ai/mine?limit=1&cursor=${page1.body.nextCursor}`,
      );
      expect(page2.body.items.map((p: any) => p.id)).toEqual([pack.id]);
      expect(page2.body.nextCursor).toBeNull();
    });

    it.each(['0', '51', 'many'])(
      'GET /packs/ai/mine rejects limit=%s',
      async (limit) => {
        expectCode(
          await client(t, owner).get(`/packs/ai/mine?limit=${limit}`),
          400,
          'VALIDATION',
        );
      },
    );

    it('POST /packs/ai/{id}/feedback: 401, 400 and 404', async () => {
      const path = `/packs/ai/${pack.id}/feedback`;
      expect((await client(t).post(path, { reaction: 'up' })).status).toBe(401);
      const c = client(t, owner);
      expectCode(await c.post(path, { reaction: 'meh' }), 400, 'VALIDATION');
      expectCode(
        await c.post(path, { reaction: 'up', quizId: 'q1' }),
        400,
        'VALIDATION',
      );
      expectCode(
        await c.post(path, { reaction: 'down', reason: 'ugly' }),
        400,
        'VALIDATION',
      );
      await resetThrottles(t);
      expectCode(
        await c.post(path, { reaction: 'up', extra: 1 }),
        400,
        'VALIDATION',
      );
      expectCode(
        await c.post(path, { reaction: 'up', quizId: UNKNOWN }),
        400,
        'QUIZ_NOT_IN_PACK',
      );
      expectCode(
        await c.post(`/packs/ai/${UNKNOWN}/feedback`, { reaction: 'up' }),
        404,
        'PACK_NOT_FOUND',
      );
    });

    it('a boring thumbs-down never opens a report', async () => {
      const item = pack.items[0];
      const res = await client(t, owner).post(`/packs/ai/${pack.id}/feedback`, {
        reaction: 'down',
        quizId: item.quiz.id,
        reason: 'boring',
      });
      expect(res.body).toEqual({ ok: true, reported: false });
    });
  });

  describe('admin', () => {
    it('401 anonymous and 403 for a non-admin', async () => {
      const u = await signUp(t);
      expect((await client(t).get('/admin/ai-packs')).status).toBe(401);
      expectCode(
        await client(t, u).get('/admin/ai-packs'),
        403,
        'ADMIN_REQUIRED',
      );
      expect(
        (await client(t).post(`/admin/ai-packs/${UNKNOWN}/retract`)).status,
      ).toBe(401);
      expectCode(
        await client(t, u).post(`/admin/ai-packs/${UNKNOWN}/retract`),
        403,
        'ADMIN_REQUIRED',
      );
    });

    it('lists all packs, newest first, by numbered pages', async () => {
      const u = await signUp(t);
      const p = (await request(u)).body;
      const list = await client(t, admin).get('/admin/ai-packs?pageSize=1');
      expect(list.status).toBe(200);
      expect(list.body).toMatchObject({ page: 0, pageSize: 1 });
      expect(list.body.items[0].id).toBe(p.id);
      expect(list.body.items[0].user.id).toBe(u.id);
      expect(list.body.items[0].generatedQuiz).toBeNull();
      const next = await client(t, admin).get(
        '/admin/ai-packs?pageSize=1&page=1',
      );
      expect(next.body.total).toBe(list.body.total);
      expect(next.body.items.some((x: any) => x.id === p.id)).toBe(false);
    });

    it('400 VALIDATION for an unknown status filter', async () => {
      const res = await client(t, admin).get('/admin/ai-packs?status=BOGUS');
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });

    it('retracting a rules pack expires it; an unknown pack is a 404', async () => {
      const u = await signUp(t);
      const p = (await request(u)).body;
      await client(t, admin).post(`/admin/ai-packs/${p.id}/retract`);
      expect((await read(u, p.id)).body.status).toBe('EXPIRED');
      const expired = await client(t, admin).get(
        '/admin/ai-packs?status=EXPIRED',
      );
      expect(expired.body.items.some((x: any) => x.id === p.id)).toBe(true);
      expectCode(
        await client(t, admin).post(`/admin/ai-packs/${UNKNOWN}/retract`),
        404,
        'PACK_NOT_FOUND',
      );
    });
  });
});
