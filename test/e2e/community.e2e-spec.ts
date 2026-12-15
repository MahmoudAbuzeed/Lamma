import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, guest, signUp } from '../kit/actors';
import { expectCategoryRef, expectCode, publishQuiz } from '../kit/content';

export const COVERS = [
  'GET /quizzes/{id}/comments',
  'POST /quizzes/{id}/comments',
  'DELETE /comments/{id}',
  'PUT /quizzes/{id}/rating',
  'POST /quizzes/{id}/favorite',
  'DELETE /quizzes/{id}/favorite',
  'GET /me/favorites',
  'POST /reports',
];

const UNKNOWN = '00000000-0000-4000-8000-000000000000';

describe('community (e2e)', () => {
  let t: TestApp;
  let author: Actor;
  let fan: Actor;
  let stranger: Actor;
  let admin: Actor;
  let quizId: string;
  let draftId: string;

  beforeAll(async () => {
    t = await createTestApp();
    [author, fan, stranger, admin] = await Promise.all([
      signUp(t),
      signUp(t),
      signUp(t),
      asAdmin(t),
    ]);
    quizId = (await publishQuiz(t, author)).id;
    const draft = await client(t, author).post('/studio/quizzes', {
      title: 'Unpublished draft',
      format: 'CLASSIC',
    });
    draftId = draft.body.id;
  });
  afterAll(() => t.close());
  beforeEach(() => resetThrottles(t));

  describe('the end-to-end flow', () => {
    it('comments, replies, deletes, rates, favorites and the card counters follow', async () => {
      const c1 = await client(t, fan).post(`/quizzes/${quizId}/comments`, {
        body: 'كويز حلو',
      });
      expect(c1.status).toBe(201);
      expect(c1.body).toMatchObject({
        body: 'كويز حلو',
        parentId: null,
        user: { id: fan.id },
      });
      expect(Object.keys(c1.body).sort()).toEqual(
        ['body', 'createdAt', 'id', 'parentId', 'user'].sort(),
      );
      const c2 = await client(t, author).post(`/quizzes/${quizId}/comments`, {
        body: 'شكراً',
        parentId: c1.body.id,
      });
      expect(c2.status).toBe(201);

      const list = await client(t).get(`/quizzes/${quizId}/comments`);
      expect(list.status).toBe(200);
      expect(list.body.items).toHaveLength(2);
      expect(list.body.items[1].parentId).toBe(c1.body.id);
      expect(list.body.nextCursor).toBeNull();

      const del = await client(t, author).delete(`/comments/${c2.body.id}`);
      expect(del.status).toBe(200);
      expect(del.body).toEqual({ deleted: true });
      const after = await client(t).get(`/quizzes/${quizId}/comments`);
      expect(after.body.items).toHaveLength(1);

      const r1 = await client(t, fan).put(`/quizzes/${quizId}/rating`, {
        stars: 4,
      });
      const r2 = await client(t, fan).put(`/quizzes/${quizId}/rating`, {
        stars: 5,
      });
      expect(r1.status).toBe(200);
      expect(r1.body).toEqual({ stars: 4, average: 4, count: 1 });
      expect(r2.body).toEqual({ stars: 5, average: 5, count: 1 });

      expectCode(
        await client(t, author).put(`/quizzes/${quizId}/rating`, { stars: 5 }),
        403,
        'CANNOT_RATE_OWN_QUIZ',
      );

      const fav = await client(t, fan).post(`/quizzes/${quizId}/favorite`);
      expect(fav.status).toBe(201);
      expect(fav.body).toEqual({ favorited: true });
      const favs = await client(t, fan).get('/me/favorites');
      expect(favs.status).toBe(200);
      expect(favs.body.items.some((f: any) => f.quiz.id === quizId)).toBe(true);
      const unfav = await client(t, fan).delete(`/quizzes/${quizId}/favorite`);
      expect(unfav.status).toBe(200);
      expect(unfav.body).toEqual({ favorited: false });
      const favsAfter = await client(t, fan).get('/me/favorites');
      expect(favsAfter.body.items.some((f: any) => f.quiz.id === quizId)).toBe(
        false,
      );

      const card = await client(t, author).get(`/quizzes/${quizId}`);
      expect(card.status).toBe(200);
      expect(card.body).toMatchObject({
        commentsCount: 1,
        ratingCount: 1,
        favoritesCount: 0,
      });
    });
  });

  describe('GET /quizzes/{id}/comments', () => {
    it('404 for an unknown or unpublished quiz', async () => {
      expectCode(
        await client(t).get(`/quizzes/${UNKNOWN}/comments`),
        404,
        'QUIZ_NOT_FOUND',
      );
      expectCode(
        await client(t, author).get(`/quizzes/${draftId}/comments`),
        404,
        'QUIZ_NOT_FOUND',
      );
    });

    it('pages with a cursor', async () => {
      const q = (await publishQuiz(t, author)).id;
      const writers = await Promise.all([signUp(t), signUp(t), signUp(t)]);
      for (const w of writers)
        await client(t, w).post(`/quizzes/${q}/comments`, { body: w.email });
      const all = await client(t).get(`/quizzes/${q}/comments`);
      expect(all.body.items.map((c: any) => c.body)).toEqual(
        writers.map((w) => w.email),
      );
      const rest = await client(t).get(
        `/quizzes/${q}/comments?cursor=${all.body.items[0].id}`,
      );
      expect(rest.body.items.map((c: any) => c.body)).toEqual(
        writers.slice(1).map((w) => w.email),
      );
    });
  });

  describe('POST /quizzes/{id}/comments', () => {
    it('401 without a token', async () => {
      expect(
        (await client(t).post(`/quizzes/${quizId}/comments`, { body: 'x' }))
          .status,
      ).toBe(401);
    });

    it('guests cannot comment', async () => {
      const g = await guest(t);
      expectCode(
        await client(t, g).post(`/quizzes/${quizId}/comments`, { body: 'hi' }),
        403,
        'GUEST_RESTRICTED',
      );
    });

    it.each([
      [{}],
      [{ body: '' }],
      [{ body: '   ' }],
      [{ body: ' \n\t ' }],
      [{ body: 'x'.repeat(1001) }],
      [{ body: 'ok', parentId: 'not-a-uuid' }],
      [{ body: 'ok', extra: true }],
    ])('400 VALIDATION for %j', async (body) => {
      const w = await signUp(t);
      expectCode(
        await client(t, w).post(`/quizzes/${quizId}/comments`, body),
        400,
        'VALIDATION',
      );
    });

    it('404 for an unknown quiz, an unpublished quiz or an unknown parent', async () => {
      const w = await signUp(t);
      const c = client(t, w);
      expectCode(
        await c.post(`/quizzes/${UNKNOWN}/comments`, { body: 'x' }),
        404,
        'QUIZ_NOT_FOUND',
      );
      expectCode(
        await c.post(`/quizzes/${draftId}/comments`, { body: 'x' }),
        404,
        'QUIZ_NOT_FOUND',
      );
      await resetThrottles(t);
      expectCode(
        await c.post(`/quizzes/${quizId}/comments`, {
          body: 'x',
          parentId: UNKNOWN,
        }),
        404,
        'COMMENT_NOT_FOUND',
      );
    });

    it('a third comment within 10 s is throttled', async () => {
      const w = await signUp(t);
      const c = client(t, w);
      expect(
        (await c.post(`/quizzes/${quizId}/comments`, { body: '1' })).status,
      ).toBe(201);
      expect(
        (await c.post(`/quizzes/${quizId}/comments`, { body: '2' })).status,
      ).toBe(201);
      expectCode(
        await c.post(`/quizzes/${quizId}/comments`, { body: '3' }),
        429,
        'RATE_LIMITED',
      );
    });
  });

  describe('DELETE /comments/{id}', () => {
    const write = async () => {
      const w = await signUp(t);
      const res = await client(t, w).post(`/quizzes/${quizId}/comments`, {
        body: 'to delete',
      });
      return { writer: w, id: res.body.id as string };
    };

    it('401 without a token and 404 for an unknown id', async () => {
      expect((await client(t).delete(`/comments/${UNKNOWN}`)).status).toBe(401);
      expectCode(
        await client(t, fan).delete(`/comments/${UNKNOWN}`),
        404,
        'COMMENT_NOT_FOUND',
      );
    });

    it('a stranger cannot delete; the writer can, once', async () => {
      const { writer, id } = await write();
      expectCode(
        await client(t, stranger).delete(`/comments/${id}`),
        403,
        'NOT_COMMENT_AUTHOR',
      );
      expect((await client(t, writer).delete(`/comments/${id}`)).status).toBe(
        200,
      );
      expectCode(
        await client(t, writer).delete(`/comments/${id}`),
        404,
        'COMMENT_NOT_FOUND',
      );
    });

    it('the quiz author and an admin may delete anyone’s comment', async () => {
      const a = await write();
      expect((await client(t, author).delete(`/comments/${a.id}`)).status).toBe(
        200,
      );
      const b = await write();
      expect((await client(t, admin).delete(`/comments/${b.id}`)).status).toBe(
        200,
      );
      const list = await client(t).get(`/quizzes/${quizId}/comments`);
      expect(
        list.body.items.some((c: any) => c.id === a.id || c.id === b.id),
      ).toBe(false);
    });
  });

  describe('PUT /quizzes/{id}/rating', () => {
    it('401 without a token', async () => {
      expect(
        (await client(t).put(`/quizzes/${quizId}/rating`, { stars: 3 })).status,
      ).toBe(401);
    });

    it.each([
      [{}],
      [{ stars: 0 }],
      [{ stars: 6 }],
      [{ stars: 2.5 }],
      [{ stars: 3, x: 1 }],
    ])('400 VALIDATION for %j', async (body) => {
      expectCode(
        await client(t, stranger).put(`/quizzes/${quizId}/rating`, body),
        400,
        'VALIDATION',
      );
    });

    it('concurrent first ratings all succeed and the totals match the rows', async () => {
      const [owner, u, v] = await Promise.all([
        signUp(t),
        signUp(t),
        signUp(t),
      ]);
      const q = (await publishQuiz(t, owner)).id;
      const res = await Promise.all([
        ...Array.from({ length: 4 }, () =>
          client(t, u).put(`/quizzes/${q}/rating`, { stars: 4 }),
        ),
        ...Array.from({ length: 4 }, () =>
          client(t, v).put(`/quizzes/${q}/rating`, { stars: 2 }),
        ),
      ]);
      expect(res.map((r) => r.status)).toEqual(Array(8).fill(200));
      expect(await t.prisma.rating.count({ where: { quizId: q } })).toBe(2);
      const row = await t.prisma.quiz.findUniqueOrThrow({ where: { id: q } });
      expect(row.ratingCount).toBe(2);
      expect(row.ratingSum).toBe(6);
    });

    it('404 for an unknown or unpublished quiz', async () => {
      expectCode(
        await client(t, stranger).put(`/quizzes/${UNKNOWN}/rating`, {
          stars: 3,
        }),
        404,
        'QUIZ_NOT_FOUND',
      );
      expectCode(
        await client(t, stranger).put(`/quizzes/${draftId}/rating`, {
          stars: 3,
        }),
        404,
        'QUIZ_NOT_FOUND',
      );
    });

    it('averages across raters', async () => {
      const q = (await publishQuiz(t, author)).id;
      const [a, b] = await Promise.all([signUp(t), signUp(t)]);
      await client(t, a).put(`/quizzes/${q}/rating`, { stars: 2 });
      const res = await client(t, b).put(`/quizzes/${q}/rating`, { stars: 5 });
      expect(res.body).toEqual({ stars: 5, average: 3.5, count: 2 });
    });
  });

  describe('favorites', () => {
    it('401 without a token', async () => {
      expect((await client(t).post(`/quizzes/${quizId}/favorite`)).status).toBe(
        401,
      );
      expect(
        (await client(t).delete(`/quizzes/${quizId}/favorite`)).status,
      ).toBe(401);
      expect((await client(t).get('/me/favorites')).status).toBe(401);
    });

    it('GET /me/favorites?q= filters by quiz title', async () => {
      const u = await signUp(t);
      const c = client(t, u);
      // A creator of its own: `author` uses up a month's five first publishes elsewhere in this file.
      const writer = await signUp(t);
      const film = (
        await publishQuiz(t, writer, { title: 'Egyptian film stars' })
      ).id;
      const geo = (
        await publishQuiz(t, writer, { title: 'Capitals of Africa' })
      ).id;
      await c.post(`/quizzes/${film}/favorite`);
      await c.post(`/quizzes/${geo}/favorite`);
      const hit = await c.get('/me/favorites?q=FILM');
      expect(hit.status).toBe(200);
      expect(hit.body.items.map((f: any) => f.quiz.id)).toEqual([film]);
      expect((await c.get('/me/favorites?q=zzz-nothing')).body).toEqual({
        items: [],
        nextCursor: null,
      });
      expect((await c.get('/me/favorites?q=')).body.items).toHaveLength(2);
    });

    it('favorite is idempotent and counts once; unfavorite is idempotent', async () => {
      const q = (await publishQuiz(t, author)).id;
      const u = await signUp(t);
      const c = client(t, u);
      await c.post(`/quizzes/${q}/favorite`);
      await c.post(`/quizzes/${q}/favorite`);
      expect((await c.get(`/quizzes/${q}`)).body.favoritesCount).toBe(1);
      const mine = await c.get('/me/favorites');
      expect(mine.body.items.filter((f: any) => f.quiz.id === q)).toHaveLength(
        1,
      );
      expect(mine.body.items[0].quiz).toMatchObject({
        id: q,
        format: 'CLASSIC',
        author: { id: author.id },
      });
      expect(Object.keys(mine.body.items[0].quiz).sort()).toEqual(
        [
          'author',
          'category',
          'categoryId',
          'coverMediaId',
          'drawCount',
          'format',
          'id',
          'isPremium',
          'itemCount',
          'lang',
          'plays',
          'ratingCount',
          'ratingSum',
          'title',
        ].sort(),
      );
      expectCategoryRef(mine.body.items[0].quiz);
      expect(mine.body.items[0].quiz.category.slug).toBe('geography');
      expect(mine.body.nextCursor).toBeNull();
      expect((await c.delete(`/quizzes/${q}/favorite`)).body).toEqual({
        favorited: false,
      });
      expect((await c.delete(`/quizzes/${q}/favorite`)).body).toEqual({
        favorited: false,
      });
      expect((await c.get(`/quizzes/${q}`)).body.favoritesCount).toBe(0);
    });

    it('concurrent favorites succeed and count once; concurrent unfavorites count down once', async () => {
      const [owner, u] = await Promise.all([signUp(t), signUp(t)]);
      const q = (await publishQuiz(t, owner)).id;
      const c = client(t, u);
      const favs = await Promise.all(
        Array.from({ length: 5 }, () => c.post(`/quizzes/${q}/favorite`)),
      );
      expect(favs.map((r) => r.status)).toEqual(Array(5).fill(201));
      favs.forEach((r) => expect(r.body).toEqual({ favorited: true }));
      expect(await t.prisma.favorite.count({ where: { quizId: q } })).toBe(1);
      const row = await t.prisma.quiz.findUniqueOrThrow({ where: { id: q } });
      expect(row.favoritesCount).toBe(1);

      await resetThrottles(t);
      const unfavs = await Promise.all(
        Array.from({ length: 5 }, () => c.delete(`/quizzes/${q}/favorite`)),
      );
      expect(unfavs.map((r) => r.status)).toEqual(Array(5).fill(200));
      unfavs.forEach((r) => expect(r.body).toEqual({ favorited: false }));
      const after = await t.prisma.quiz.findUniqueOrThrow({ where: { id: q } });
      expect(after.favoritesCount).toBe(0);
    });

    it('404 for an unknown or unpublished quiz', async () => {
      expectCode(
        await client(t, fan).post(`/quizzes/${UNKNOWN}/favorite`),
        404,
        'QUIZ_NOT_FOUND',
      );
      expectCode(
        await client(t, author).post(`/quizzes/${draftId}/favorite`),
        404,
        'QUIZ_NOT_FOUND',
      );
    });

    it('a quiz that leaves the public shelf leaves my favorites', async () => {
      const q = (await publishQuiz(t, author)).id;
      const u = await signUp(t);
      await client(t, u).post(`/quizzes/${q}/favorite`);
      await t.prisma.quiz.update({
        where: { id: q },
        data: { status: 'UNLISTED' },
      });
      const mine = await client(t, u).get('/me/favorites');
      expect(mine.body.items.some((f: any) => f.quiz.id === q)).toBe(false);
    });
  });

  describe('POST /reports', () => {
    it('reports once and dedupes while the report is open', async () => {
      const u = await signUp(t);
      const rep = await client(t, u).post('/reports', {
        targetType: 'QUIZ',
        targetId: quizId,
        reason: 'wrong_answer',
        details: 'test',
      });
      expect(rep.status).toBe(201);
      expect(rep.body).toEqual({ id: expect.any(String), duplicate: false });
      const dup = await client(t, u).post('/reports', {
        targetType: 'QUIZ',
        targetId: quizId,
        reason: 'wrong_answer',
      });
      expect(dup.body).toEqual({ id: rep.body.id, duplicate: true });
      const row = await t.prisma.report.findUnique({
        where: { id: rep.body.id },
      });
      expect(row).toMatchObject({
        reporterId: u.id,
        targetType: 'QUIZ',
        targetId: quizId,
        reason: 'wrong_answer',
        details: 'test',
        status: 'OPEN',
      });
    });

    it('another reporter opens a separate report', async () => {
      const [a, b] = await Promise.all([signUp(t), signUp(t)]);
      const body = { targetType: 'USER', targetId: author.id, reason: 'spam' };
      const r1 = await client(t, a).post('/reports', body);
      const r2 = await client(t, b).post('/reports', body);
      expect(r1.body.duplicate).toBe(false);
      expect(r2.body.duplicate).toBe(false);
      expect(r1.body.id).not.toBe(r2.body.id);
    });

    it('401 without a token', async () => {
      expect(
        (
          await client(t).post('/reports', {
            targetType: 'QUIZ',
            targetId: quizId,
            reason: 'spam',
          })
        ).status,
      ).toBe(401);
    });

    it.each([
      [{ targetType: 'PLANET', targetId: 'x', reason: 'spam' }],
      [{ targetType: 'QUIZ', targetId: 'x', reason: 'boring' }],
      [{ targetType: 'QUIZ', targetId: 'x'.repeat(65), reason: 'spam' }],
      [{ targetType: 'QUIZ', reason: 'spam' }],
      [{ targetType: 'QUIZ', targetId: 'x', reason: 'spam', extra: 1 }],
    ])('400 VALIDATION for %j', async (body) => {
      expectCode(
        await client(t, stranger).post('/reports', body),
        400,
        'VALIDATION',
      );
    });
  });
});
