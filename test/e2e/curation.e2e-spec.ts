import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, signUp } from '../kit/actors';
import { expectCode, publishQuiz, taxonomy, Taxonomy } from '../kit/content';

export const COVERS = [
  'GET /curation/me',
  'GET /curation/queue',
  'POST /curation/quizzes/{id}/pick',
  'DELETE /curation/quizzes/{id}/pick/{type}',
  'POST /curation/apply',
  'POST /admin/curation/quizzes/{id}/status',
  'POST /admin/curation/curators',
  'DELETE /admin/curation/curators/{subcategoryId}',
  'POST /admin/curation/editors',
  'DELETE /admin/curation/editors/{userId}/{categoryId}',
  'GET /admin/curation/applications',
  'GET /admin/curation/reports',
  'POST /admin/curation/reports/{id}/resolve',
];

const UNKNOWN = '00000000-0000-4000-8000-000000000000';

describe('curation (e2e)', () => {
  let t: TestApp;
  let admin: Actor;
  let author: Actor;
  let outsider: Actor;
  let tax: Taxonomy;
  let geo: Record<string, any>;
  let arab: Record<string, any>;

  beforeAll(async () => {
    t = await createTestApp();
    [admin, author, outsider] = await Promise.all([
      asAdmin(t),
      signUp(t),
      signUp(t),
    ]);
    tax = await taxonomy(t);
    geo = tax.category('geography');
    arab = tax.subcategory('arab-world');
  });
  afterAll(async () => {
    await client(t, admin).delete(`/admin/curation/curators/${arab.id}`);
    await t.close();
  });
  beforeEach(() => resetThrottles(t));

  /** Each quiz gets a fresh author: new creators may publish five quizzes a month. */
  const quizBy = async (opts: { subcategory?: string } = {}) =>
    publishQuiz(t, await signUp(t), opts);

  const report = (who: Actor, body: Record<string, unknown>) =>
    client(t, who).post('/reports', { reason: 'wrong_answer', ...body });

  describe('the end-to-end flow', () => {
    it('an admin sees an open report and dismisses it', async () => {
      const quiz = await quizBy();
      const reporter = await signUp(t);
      const rep = await report(reporter, {
        targetType: 'QUIZ',
        targetId: quiz.id,
        details: 'test',
      });
      const dup = await report(reporter, {
        targetType: 'QUIZ',
        targetId: quiz.id,
      });
      expect(rep.body.duplicate).toBe(false);
      expect(dup.body.duplicate).toBe(true);

      const open = await client(t, admin).get(
        '/admin/curation/reports?status=OPEN',
      );
      expect(open.status).toBe(200);
      const row = open.body.items.find((r: any) => r.id === rep.body.id);
      expect(row).toMatchObject({
        targetType: 'QUIZ',
        targetId: quiz.id,
        status: 'OPEN',
        reporter: { id: reporter.id },
      });
      expect(open.body).toMatchObject({ page: 0, pageSize: 50 });
      expect(open.body.total).toBeGreaterThanOrEqual(1);

      const resolved = await client(t, admin).post(
        `/admin/curation/reports/${rep.body.id}/resolve`,
        { action: 'dismiss', note: 'fine' },
      );
      expect(resolved.status).toBe(201);
      expect(resolved.body).toMatchObject({
        id: rep.body.id,
        status: 'DISMISSED',
        resolvedById: admin.id,
      });
      expect(resolved.body.resolvedAt).toBeTruthy();
      const dismissed = await client(t, admin).get(
        '/admin/curation/reports?status=DISMISSED',
      );
      expect(dismissed.body.items.some((r: any) => r.id === rep.body.id)).toBe(
        true,
      );
      const stillOpen = await client(t, admin).get('/admin/curation/reports');
      expect(stillOpen.body.items.some((r: any) => r.id === rep.body.id)).toBe(
        false,
      );
      expect((await client(t).get(`/quizzes/${quiz.id}`)).status).toBe(200);
    });

    it('a curator picks, an admin features and unfeatures, an application is recorded, and an unlist hides the quiz', async () => {
      const quiz = await quizBy();
      expect(quiz.status).toBe('LAB');
      const curator = await signUp(t);

      const assigned = await client(t, admin).post('/admin/curation/curators', {
        userId: curator.id,
        subcategoryId: arab.id,
      });
      expect(assigned.status).toBe(201);
      expect(assigned.body).toMatchObject({
        userId: curator.id,
        subcategoryId: arab.id,
      });

      const roles = await client(t, curator).get('/curation/me');
      expect(roles.status).toBe(200);
      expect(
        roles.body.curatorOf.some((c: any) => c.subcategoryId === arab.id),
      ).toBe(true);
      expect(roles.body.trustLevel).toBeGreaterThanOrEqual(2);

      const queue = await client(t, curator).get('/curation/queue');
      expect(queue.status).toBe(200);
      expect(queue.body.items.some((q: any) => q.id === quiz.id)).toBe(true);

      const pick = await client(t, curator).post(
        `/curation/quizzes/${quiz.id}/pick`,
        { type: 'CURATOR', note: 'nice' },
      );
      expect(pick.status).toBe(201);
      expect(pick.body.status).toBe('CURATOR_PICK');
      expect(pick.body.pick).toMatchObject({
        quizId: quiz.id,
        type: 'CURATOR',
        byUserId: curator.id,
        note: 'nice',
      });

      expectCode(
        await client(t, curator).post(`/curation/quizzes/${quiz.id}/pick`, {
          type: 'FEATURED',
        }),
        403,
        'NOT_CURATOR',
      );
      const featured = await client(t, admin).post(
        `/curation/quizzes/${quiz.id}/pick`,
        { type: 'FEATURED' },
      );
      expect(featured.body.status).toBe('FEATURED');
      const unpick = await client(t, admin).delete(
        `/curation/quizzes/${quiz.id}/pick/FEATURED`,
      );
      expect(unpick.status).toBe(200);
      expect(unpick.body).toEqual({ status: 'CURATOR_PICK' });

      const applicant = await signUp(t);
      const applied = await client(t, applicant).post('/curation/apply', {
        subcategoryId: geo.subcategories[0].id,
        note: 'I know this well',
      });
      expect(applied.status).toBe(201);
      expect(applied.body.received).toBe(true);
      const apps = await client(t, admin).get('/admin/curation/applications');
      expect(apps.status).toBe(200);
      expect(apps.body.items.length).toBeGreaterThanOrEqual(1);
      expect(
        apps.body.items.find((a: any) => a.userId === applicant.id),
      ).toMatchObject({
        resourceId: geo.subcategories[0].id,
        metadata: { note: 'I know this well' },
        user: { email: applicant.email },
      });

      const moderated = await client(t, admin).post(
        `/admin/curation/quizzes/${quiz.id}/status`,
        { status: 'UNLISTED', reason: 'smoke' },
      );
      expect(moderated.status).toBe(201);
      expect(moderated.body).toEqual({ status: 'UNLISTED' });
      expectCode(await client(t).get(`/quizzes/${quiz.id}`), 404);
    });
  });

  describe('GET /curation/me', () => {
    it('401 without a token; a plain user has no roles', async () => {
      expect((await client(t).get('/curation/me')).status).toBe(401);
      const res = await client(t, outsider).get('/curation/me');
      expect(res.body).toEqual({
        isAdmin: false,
        trustLevel: 0,
        curatorOf: [],
        editorOf: [],
      });
      const a = await client(t, admin).get('/curation/me');
      expect(a.body.isAdmin).toBe(true);
    });
  });

  describe('GET /curation/queue', () => {
    it('401 without a token and 403 without a role', async () => {
      expect((await client(t).get('/curation/queue')).status).toBe(401);
      expectCode(
        await client(t, outsider).get('/curation/queue'),
        403,
        'NOT_CURATOR',
      );
    });

    it('an admin sees LAB quizzes everywhere and can filter by subcategory', async () => {
      const quiz = await quizBy({ subcategory: 'egypt' });
      const egypt = tax.subcategory('egypt');
      const res = await client(t, admin).get(
        `/curation/queue?subcategoryId=${egypt.id}`,
      );
      expect(res.status).toBe(200);
      expect(res.body.items.some((q: any) => q.id === quiz.id)).toBe(true);
      expect(
        res.body.items.every((q: any) =>
          ['LAB', 'CURATOR_PICK'].includes(q.status),
        ),
      ).toBe(true);
      expect(res.body.items[0]).toEqual(
        expect.objectContaining({
          author: expect.objectContaining({ id: expect.any(String) }),
          subcategory: expect.objectContaining({ slug: 'egypt' }),
        }),
      );
      const other = await client(t, admin).get(
        `/curation/queue?subcategoryId=${arab.id}`,
      );
      expect(other.body.items.some((q: any) => q.id === quiz.id)).toBe(false);
    });
  });

  describe('POST /curation/quizzes/{id}/pick', () => {
    it('401, 400, 403 and 404', async () => {
      const quiz = await quizBy();
      const path = `/curation/quizzes/${quiz.id}/pick`;
      expect((await client(t).post(path, { type: 'CURATOR' })).status).toBe(
        401,
      );
      expectCode(
        await client(t, admin).post(path, { type: 'BEST' }),
        400,
        'VALIDATION',
      );
      expectCode(
        await client(t, admin).post(path, { type: 'CURATOR', extra: 1 }),
        400,
        'VALIDATION',
      );
      expectCode(
        await client(t, outsider).post(path, { type: 'CURATOR' }),
        403,
        'NOT_CURATOR',
      );
      expectCode(
        await client(t, admin).post(`/curation/quizzes/${UNKNOWN}/pick`, {
          type: 'CURATOR',
        }),
        404,
        'QUIZ_NOT_FOUND',
      );
    });

    it('a draft cannot be picked', async () => {
      const draft = await client(t, author).post('/studio/quizzes', {
        title: 'Not yet',
        format: 'CLASSIC',
      });
      expectCode(
        await client(t, admin).post(`/curation/quizzes/${draft.body.id}/pick`, {
          type: 'CURATOR',
        }),
        400,
        'QUIZ_NOT_PICKABLE',
      );
    });
  });

  describe('DELETE /curation/quizzes/{id}/pick/{type}', () => {
    it('401, 403, 404, and 400 for an unknown pick type', async () => {
      const quiz = await quizBy();
      await client(t, admin).post(`/curation/quizzes/${quiz.id}/pick`, {
        type: 'EDITOR',
      });
      const path = `/curation/quizzes/${quiz.id}/pick/EDITOR`;
      expect((await client(t).delete(path)).status).toBe(401);
      expectCode(await client(t, outsider).delete(path), 403, 'NOT_CURATOR');
      expectCode(
        await client(t, admin).delete(
          `/curation/quizzes/${UNKNOWN}/pick/EDITOR`,
        ),
        404,
        'QUIZ_NOT_FOUND',
      );
      expectCode(
        await client(t, admin).delete(`/curation/quizzes/${quiz.id}/pick/BEST`),
        400,
        'VALIDATION',
      );
      const res = await client(t, admin).delete(path);
      expect(res.body).toEqual({ status: 'LAB' });
    });
  });

  describe('POST /curation/apply', () => {
    it('401, 400 and 404', async () => {
      const body = { subcategoryId: arab.id, note: 'me' };
      expect((await client(t).post('/curation/apply', body)).status).toBe(401);
      const u = await signUp(t);
      expectCode(
        await client(t, u).post('/curation/apply', {
          subcategoryId: 'arab',
          note: 'x',
        }),
        400,
        'VALIDATION',
      );
      expectCode(
        await client(t, u).post('/curation/apply', { subcategoryId: arab.id }),
        400,
        'VALIDATION',
      );
      expectCode(
        await client(t, u).post('/curation/apply', { ...body, extra: 1 }),
        400,
        'VALIDATION',
      );
      expectCode(
        await client(t, u).post('/curation/apply', {
          subcategoryId: UNKNOWN,
          note: 'x',
        }),
        404,
        'SUBCATEGORY_NOT_FOUND',
      );
    });

    it('says whether the seat is open, and allows five a day', async () => {
      const u = await signUp(t);
      const c = client(t, u);
      const taken = tax.subcategory('arab-world');
      await client(t, admin).post('/admin/curation/curators', {
        userId: (await signUp(t)).id,
        subcategoryId: taken.id,
      });
      const free = tax.subcategory('gulf');
      await client(t, admin).delete(`/admin/curation/curators/${free.id}`);
      const a = await c.post('/curation/apply', {
        subcategoryId: taken.id,
        note: 'x',
      });
      expect(a.body).toEqual({ received: true, open: false });
      const b = await c.post('/curation/apply', {
        subcategoryId: free.id,
        note: 'x',
      });
      expect(b.body).toEqual({ received: true, open: true });
      for (let i = 0; i < 3; i++)
        expect(
          (
            await c.post('/curation/apply', {
              subcategoryId: free.id,
              note: 'x',
            })
          ).status,
        ).toBe(201);
      expectCode(
        await c.post('/curation/apply', { subcategoryId: free.id, note: 'x' }),
        429,
        'RATE_LIMITED',
      );
    });
  });

  describe('admin routes', () => {
    const routes: Array<[string, string, Record<string, unknown>]> = [
      ['post', `/admin/curation/quizzes/${UNKNOWN}/status`, { status: 'LAB' }],
      [
        'post',
        '/admin/curation/curators',
        { userId: UNKNOWN, subcategoryId: UNKNOWN },
      ],
      ['delete', `/admin/curation/curators/${UNKNOWN}`, {}],
      [
        'post',
        '/admin/curation/editors',
        { userId: UNKNOWN, categoryId: UNKNOWN },
      ],
      ['delete', `/admin/curation/editors/${UNKNOWN}/${UNKNOWN}`, {}],
      ['get', '/admin/curation/applications', {}],
      ['get', '/admin/curation/reports', {}],
      [
        'post',
        `/admin/curation/reports/${UNKNOWN}/resolve`,
        { action: 'dismiss' },
      ],
    ];

    it('GET /admin/curation/reports: 400 VALIDATION for an unknown status', async () => {
      const res = await client(t, admin).get(
        '/admin/curation/reports?status=BOGUS',
      );
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });

    it.each(routes)(
      '%s %s: 401 anonymous, 403 for a non-admin',
      async (m, path, body) => {
        const anon = client(t) as any;
        const user = client(t, outsider) as any;
        expect((await anon[m](path, body)).status).toBe(401);
        expectCode(await user[m](path, body), 403, 'ADMIN_REQUIRED');
      },
    );
  });

  describe('POST /admin/curation/quizzes/{id}/status', () => {
    it('moves a quiz between LAB, UNLISTED and REMOVED', async () => {
      const quiz = await quizBy();
      const path = `/admin/curation/quizzes/${quiz.id}/status`;
      expect(
        (await client(t, admin).post(path, { status: 'UNLISTED' })).body,
      ).toEqual({ status: 'UNLISTED' });
      expect((await client(t).get(`/quizzes/${quiz.id}`)).status).toBe(404);
      expect(
        (await client(t, admin).post(path, { status: 'LAB' })).body,
      ).toEqual({ status: 'LAB' });
      expect((await client(t).get(`/quizzes/${quiz.id}`)).status).toBe(200);
      await client(t, admin).post(path, { status: 'REMOVED' });
      const row = await t.prisma.quiz.findUnique({ where: { id: quiz.id } });
      expect(row?.status).toBe('REMOVED');
      expect(row?.removedAt).toBeTruthy();
      expectCode(
        await client(t, admin).post(path, { status: 'LAB' }),
        404,
        'QUIZ_NOT_FOUND',
      );
    });

    it('declines a quiz waiting for review back to its author, never a curated one', async () => {
      const quiz = await publishQuiz(t, author, { inReview: true });
      expect(quiz.status).toBe('REVIEW');
      const path = `/admin/curation/quizzes/${quiz.id}/status`;
      expect(
        (
          await client(t, admin).post(path, {
            status: 'PRIVATE',
            reason: 'Two answers are wrong',
          })
        ).body,
      ).toEqual({ status: 'PRIVATE' });
      expect((await client(t).get(`/quizzes/${quiz.id}`)).status).toBe(404);
      expect(
        (await client(t, author).get(`/quizzes/${quiz.id}`)).body.status,
      ).toBe('PRIVATE');

      const picked = await quizBy();
      await t.prisma.quiz.update({
        where: { id: picked.id },
        data: { status: 'FEATURED' },
      });
      expectCode(
        await client(t, admin).post(
          `/admin/curation/quizzes/${picked.id}/status`,
          { status: 'PRIVATE' },
        ),
        400,
        'QUIZ_CURATED',
      );
    });

    it('400 for a status admins cannot set and for unknown fields; 404 for an unknown quiz', async () => {
      const quiz = await quizBy();
      const path = `/admin/curation/quizzes/${quiz.id}/status`;
      expectCode(
        await client(t, admin).post(path, { status: 'FEATURED' }),
        400,
        'VALIDATION',
      );
      expectCode(
        await client(t, admin).post(path, { status: 'LAB', extra: 1 }),
        400,
        'VALIDATION',
      );
      expectCode(
        await client(t, admin).post(
          `/admin/curation/quizzes/${UNKNOWN}/status`,
          { status: 'LAB' },
        ),
        404,
        'QUIZ_NOT_FOUND',
      );
    });
  });

  describe('curator assignments', () => {
    it('removing a curator takes the role away', async () => {
      const sub = tax.subcategory('gulf');
      const curator = await signUp(t);
      await client(t, admin).post('/admin/curation/curators', {
        userId: curator.id,
        subcategoryId: sub.id,
      });
      expect((await client(t, curator).get('/curation/queue')).status).toBe(
        200,
      );
      const del = await client(t, admin).delete(
        `/admin/curation/curators/${sub.id}`,
      );
      expect(del.status).toBe(200);
      expect(del.body).toEqual({ removed: true });
      const me = await client(t, curator).get('/curation/me');
      expect(me.body.curatorOf).toEqual([]);
      expect(me.body.trustLevel).toBe(2);
      expectCode(
        await client(t, curator).get('/curation/queue'),
        403,
        'NOT_CURATOR',
      );
    });

    it('a new curator replaces the old one', async () => {
      const sub = tax.subcategory('gulf');
      const [a, b] = await Promise.all([signUp(t), signUp(t)]);
      await client(t, admin).post('/admin/curation/curators', {
        userId: a.id,
        subcategoryId: sub.id,
      });
      await client(t, admin).post('/admin/curation/curators', {
        userId: b.id,
        subcategoryId: sub.id,
      });
      expect((await client(t, a).get('/curation/me')).body.curatorOf).toEqual(
        [],
      );
      expect(
        (await client(t, b).get('/curation/me')).body.curatorOf[0]
          .subcategoryId,
      ).toBe(sub.id);
      await client(t, admin).delete(`/admin/curation/curators/${sub.id}`);
    });

    it('400 for bad ids and unknown fields; 404 for an unknown user or subcategory', async () => {
      const c = client(t, admin);
      expectCode(
        await c.post('/admin/curation/curators', {
          userId: 'me',
          subcategoryId: arab.id,
        }),
        400,
        'VALIDATION',
      );
      expectCode(
        await c.post('/admin/curation/curators', {
          userId: outsider.id,
          subcategoryId: arab.id,
          extra: 1,
        }),
        400,
        'VALIDATION',
      );
      expectCode(
        await c.post('/admin/curation/curators', {
          userId: UNKNOWN,
          subcategoryId: tax.subcategory('gulf').id,
        }),
        404,
        'USER_NOT_FOUND',
      );
      expectCode(
        await c.post('/admin/curation/curators', {
          userId: outsider.id,
          subcategoryId: UNKNOWN,
        }),
        404,
        'SUBCATEGORY_NOT_FOUND',
      );
    });
  });

  describe('editor assignments', () => {
    it('an editor picks and features in their category until removed', async () => {
      const editor = await signUp(t);
      const quiz = await quizBy();
      const assigned = await client(t, admin).post('/admin/curation/editors', {
        userId: editor.id,
        categoryId: geo.id,
      });
      expect(assigned.status).toBe(201);
      expect(assigned.body).toMatchObject({
        userId: editor.id,
        categoryId: geo.id,
      });
      const me = await client(t, editor).get('/curation/me');
      expect(me.body.trustLevel).toBe(3);
      expect(me.body.editorOf).toEqual([
        expect.objectContaining({
          categoryId: geo.id,
          category: expect.objectContaining({ slug: 'geography' }),
        }),
      ]);
      const queue = await client(t, editor).get('/curation/queue');
      expect(queue.body.items.some((q: any) => q.id === quiz.id)).toBe(true);

      const pick = await client(t, editor).post(
        `/curation/quizzes/${quiz.id}/pick`,
        { type: 'EDITOR' },
      );
      expect(pick.body.status).toBe('EDITOR_PICK');
      const feat = await client(t, editor).post(
        `/curation/quizzes/${quiz.id}/pick`,
        { type: 'FEATURED' },
      );
      expect(feat.body.status).toBe('FEATURED');
      expectCode(
        await client(t, editor).post(`/curation/quizzes/${quiz.id}/pick`, {
          type: 'CURATOR',
        }),
        403,
        'NOT_CURATOR',
      );

      const del = await client(t, admin).delete(
        `/admin/curation/editors/${editor.id}/${geo.id}`,
      );
      expect(del.status).toBe(200);
      expect(del.body).toEqual({ removed: true });
      expect(
        (await client(t, editor).get('/curation/me')).body.editorOf,
      ).toEqual([]);
      expectCode(
        await client(t, editor).delete(
          `/curation/quizzes/${quiz.id}/pick/FEATURED`,
        ),
        403,
        'NOT_CURATOR',
      );
    });

    it('an editor of another category cannot pick here', async () => {
      const editor = await signUp(t);
      const quiz = await quizBy();
      await client(t, admin).post('/admin/curation/editors', {
        userId: editor.id,
        categoryId: tax.category('sports').id,
      });
      expectCode(
        await client(t, editor).post(`/curation/quizzes/${quiz.id}/pick`, {
          type: 'EDITOR',
        }),
        403,
        'NOT_CURATOR',
      );
    });

    it('400 for bad ids; 404 for an unknown user or category', async () => {
      const c = client(t, admin);
      expectCode(
        await c.post('/admin/curation/editors', {
          userId: outsider.id,
          categoryId: 'geo',
        }),
        400,
        'VALIDATION',
      );
      expectCode(
        await c.post('/admin/curation/editors', {
          userId: UNKNOWN,
          categoryId: geo.id,
        }),
        404,
        'USER_NOT_FOUND',
      );
      expectCode(
        await c.post('/admin/curation/editors', {
          userId: outsider.id,
          categoryId: UNKNOWN,
        }),
        404,
        'CATEGORY_NOT_FOUND',
      );
    });
  });

  describe('POST /admin/curation/reports/{id}/resolve', () => {
    const open = async (body: Record<string, unknown>) => {
      const reporter = await signUp(t);
      const res = await report(reporter, body);
      return res.body.id as string;
    };
    const resolve = (id: string, body: Record<string, unknown>) =>
      client(t, admin).post(`/admin/curation/reports/${id}/resolve`, body);

    it('unlist and remove act on the reported quiz', async () => {
      const q1 = await quizBy();
      const r1 = await open({ targetType: 'QUIZ', targetId: q1.id });
      const a = await resolve(r1, { action: 'unlist' });
      expect(a.body.status).toBe('ACTIONED');
      expect(
        (await t.prisma.quiz.findUnique({ where: { id: q1.id } }))?.status,
      ).toBe('UNLISTED');

      const q2 = await quizBy();
      const r2 = await open({ targetType: 'QUIZ', targetId: q2.id });
      await resolve(r2, { action: 'remove' });
      expect(
        (await t.prisma.quiz.findUnique({ where: { id: q2.id } }))?.status,
      ).toBe('REMOVED');
      const actioned = await client(t, admin).get(
        '/admin/curation/reports?status=ACTIONED',
      );
      const ids = actioned.body.items.map((r: any) => r.id);
      expect(ids).toEqual(expect.arrayContaining([r1, r2]));
    });

    it('delete_comment hides the reported comment', async () => {
      const quiz = await quizBy();
      const writer = await signUp(t);
      const comment = await client(t, writer).post(
        `/quizzes/${quiz.id}/comments`,
        { body: 'rude' },
      );
      const id = await open({
        targetType: 'COMMENT',
        targetId: comment.body.id,
        reason: 'offensive',
      });
      await resolve(id, { action: 'delete_comment' });
      const list = await client(t).get(`/quizzes/${quiz.id}/comments`);
      expect(list.body.items.some((c: any) => c.id === comment.body.id)).toBe(
        false,
      );
    });

    it('ban_user bans the reported user', async () => {
      const victim = await signUp(t);
      const id = await open({
        targetType: 'USER',
        targetId: victim.id,
        reason: 'harassment',
      });
      const res = await resolve(id, { action: 'ban_user', note: 'bye' });
      expect(res.body.status).toBe('ACTIONED');
      const user = await t.prisma.user.findUnique({ where: { id: victim.id } });
      expect(user).toMatchObject({ isBanned: true, banReason: 'bye' });
    });

    it('400 for an unknown action or field and 404 for an unknown report', async () => {
      const id = await open({ targetType: 'USER', targetId: outsider.id });
      expectCode(await resolve(id, { action: 'shrug' }), 400, 'VALIDATION');
      expectCode(
        await resolve(id, { action: 'dismiss', extra: 1 }),
        400,
        'VALIDATION',
      );
      expectCode(
        await resolve(UNKNOWN, { action: 'dismiss' }),
        404,
        'REPORT_NOT_FOUND',
      );
    });
  });

  describe('GET /admin/curation/reports paging', () => {
    it('walks every report once, even reports that share a timestamp', async () => {
      const reporter = await signUp(t);
      // Seven reports a second, so ties straddle the page boundary.
      const at = Date.parse('2020-01-01T00:00:00Z');
      await t.prisma.report.createMany({
        data: Array.from({ length: 120 }, (_, i) => ({
          targetType: 'USER' as const,
          targetId: `tie-${i}`,
          reporterId: reporter.id,
          reason: 'spam',
          status: 'ACTIONED' as const,
          createdAt: new Date(at + Math.floor(i / 7) * 1000),
        })),
      });
      try {
        const seen: string[] = [];
        let total = Infinity;
        for (let page = 0; page * 50 < total; page++) {
          const res = await client(t, admin).get(
            `/admin/curation/reports?status=ACTIONED&page=${page}`,
          );
          expect(res.status).toBe(200);
          total = res.body.total;
          seen.push(
            ...res.body.items
              .filter((r: any) => r.reporterId === reporter.id)
              .map((r: any) => r.id),
          );
        }
        expect(seen).toHaveLength(120);
        expect(new Set(seen).size).toBe(120);
      } finally {
        await t.prisma.report.deleteMany({
          where: { reporterId: reporter.id },
        });
      }
    });
  });
});
