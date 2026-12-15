import { randomUUID } from 'crypto';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, setFlags, signUp } from '../kit/actors';
import { fixtureQuiz, loadFixture, perfectAnswers } from '../kit/gamification';
import { expectCategoryRef } from '../kit/content';

export const COVERS = [
  'POST /playlists',
  'GET /playlists',
  'GET /playlists/mine',
  'GET /playlists/{id}',
  'PATCH /playlists/{id}',
  'DELETE /playlists/{id}',
];

type Json = Record<string, any>;

describe('playlists (e2e)', () => {
  let t: TestApp;
  let owner: Actor;
  let other: Actor;
  let ids: string[];
  let draftId: string;

  beforeAll(async () => {
    t = await createTestApp();
    owner = await signUp(t);
    other = await signUp(t);
    ids = [];
    for (const f of ['mcq-1', 'classic-1', 'map-1'])
      ids.push((await fixtureQuiz(t.prisma, f)).id);
    const draft = await t.prisma.quiz.create({
      data: {
        authorId: owner.id,
        title: 'draft',
        format: 'MULTIPLE_CHOICE',
        status: 'DRAFT',
      },
    });
    draftId = draft.id;
    // The owner finishes mcq-1, so the playlist shows it as played.
    const q = await fixtureQuiz(t.prisma, 'mcq-1');
    const play = await client(t, owner).post(`/quizzes/${q.id}/plays`, {
      version: q.publishedVersion,
      modeId: 'classic',
      durationMs: 12000,
      answers: perfectAnswers(loadFixture('mcq-1').doc),
    });
    expect(play.status).toBe(201);
  });
  afterAll(() => t.close());
  // The owner makes more than 10 requests a second across hooks and tests.
  beforeEach(() => resetThrottles(t));

  const create = (who: Actor, body: Json) =>
    client(t, who).post('/playlists', body);
  const created = async (who: Actor, body: Json): Promise<string> => {
    await resetThrottles(t);
    const res = await create(who, body);
    expect(res.status).toBe(201);
    return res.body.id as string;
  };

  describe('POST /playlists', () => {
    it('playlist create with items', async () => {
      const res = await create(owner, { title: 'جولة سريعة', quizIds: ids });
      expect(res.status).toBe(201);
      const pl = res.body;
      expect(pl.itemsCount).toBe(3);
      expect(pl.progress).toEqual({ played: 1, total: 3 });
      expect(pl).toEqual(
        expect.objectContaining({
          id: expect.any(String),
          title: 'جولة سريعة',
          description: null,
          isPublic: true,
          author: expect.objectContaining({ id: owner.id }),
          createdAt: expect.any(String),
        }),
      );
      expect(pl.items.map((i: Json) => [i.order, i.quiz.id, i.played])).toEqual(
        [
          [0, ids[0], true],
          [1, ids[1], false],
          [2, ids[2], false],
        ],
      );
      expect(Object.keys(pl.items[0].quiz).sort()).toEqual(
        [
          'author',
          'category',
          'categoryId',
          'coverMediaId',
          'difficulty',
          'drawCount',
          'format',
          'id',
          'isPremium',
          'itemCount',
          'lang',
          'plays',
          'ratingCount',
          'ratingSum',
          'status',
          'title',
        ].sort(),
      );
      for (const i of pl.items) expectCategoryRef(i.quiz);
      const fixture = await fixtureQuiz(t.prisma, 'mcq-1');
      expect(fixture.categoryId).not.toBeNull();
      expect(pl.items[0].quiz.categoryId).toBe(fixture.categoryId);
    });

    it('drops non-public, unknown and duplicate quizzes', async () => {
      const res = await create(owner, {
        title: 'Filtered',
        quizIds: [ids[1], draftId, randomUUID(), ids[1], ids[0]],
      });
      expect(res.status).toBe(201);
      expect(res.body.items.map((i: Json) => i.quiz.id)).toEqual([
        ids[1],
        ids[0],
      ]);
      expect(res.body.itemsCount).toBe(2);
    });

    it('401 without a token', async () => {
      const res = await client(t).post('/playlists', { title: 'x' + 'y' });
      expect(res.status).toBe(401);
    });

    it.each([
      [{ title: 'ok title', extra: true }],
      [{ title: 'a' }],
      [{ title: 'x'.repeat(81) }],
      [{ title: 'ok title', quizIds: ['not-a-uuid'] }],
      [{ title: 'ok title', isPublic: 'yes' }],
      [{ title: 'ok title', description: 'd'.repeat(501) }],
      [{ quizIds: [] }],
    ])('400 VALIDATION for %j', async (body) => {
      const res = await create(owner, body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });
  });

  describe('PATCH /playlists/{id}', () => {
    let id: string;
    beforeAll(async () => {
      id = await created(owner, { title: 'Reorder me', quizIds: ids });
    });

    it('playlist reorder', async () => {
      const res = await client(t, owner).patch(`/playlists/${id}`, {
        quizIds: [ids[2], ids[0]],
      });
      expect(res.status).toBe(200);
      expect(res.body.items[0].quiz.id).toBe(ids[2]);
      expect(res.body.items.map((i: Json) => i.order)).toEqual([0, 1]);
      expect(res.body.itemsCount).toBe(2);
    });

    it('updates fields without touching items', async () => {
      const res = await client(t, owner).patch(`/playlists/${id}`, {
        title: 'Renamed',
        description: 'about',
        isPublic: false,
      });
      expect(res.status).toBe(200);
      expect(res.body).toEqual(
        expect.objectContaining({
          title: 'Renamed',
          description: 'about',
          isPublic: false,
          itemsCount: 2,
        }),
      );
      const cleared = await client(t, owner).patch(`/playlists/${id}`, {
        description: null,
        isPublic: true,
      });
      expect(cleared.body.description).toBeNull();
    });

    it('401 without a token, 403 for another user, 404 for an unknown id', async () => {
      expect(
        (await client(t).patch(`/playlists/${id}`, { title: 'Nope' })).status,
      ).toBe(401);
      const forbidden = await client(t, other).patch(`/playlists/${id}`, {
        title: 'Mine now',
      });
      expect(forbidden.status).toBe(403);
      expect(forbidden.body.code).toBe('NOT_PLAYLIST_AUTHOR');
      const missing = await client(t, owner).patch(
        `/playlists/${randomUUID()}`,
        { title: 'Ghost' },
      );
      expect(missing.status).toBe(404);
      expect(missing.body.code).toBe('PLAYLIST_NOT_FOUND');
    });

    it('400 for an unknown field', async () => {
      const res = await client(t, owner).patch(`/playlists/${id}`, {
        authorId: other.id,
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });
  });

  describe('GET /playlists/{id}', () => {
    let pub: string;
    let priv: string;
    beforeAll(async () => {
      pub = await created(owner, { title: 'Public', quizIds: ids });
      priv = await created(owner, {
        title: 'Private',
        quizIds: ids,
        isPublic: false,
      });
    });

    it('anonymous readers see a public playlist with nothing played', async () => {
      const res = await client(t).get(`/playlists/${pub}`);
      expect(res.status).toBe(200);
      expect(res.body.progress).toEqual({ played: 0, total: 3 });
      expect(res.body.items.every((i: Json) => i.played === false)).toBe(true);
      for (const i of res.body.items) expectCategoryRef(i.quiz);
    });

    it('signed-in readers see their own progress', async () => {
      const mine = await client(t, owner).get(`/playlists/${pub}`);
      expect(mine.body.progress.played).toBe(1);
      const theirs = await client(t, other).get(`/playlists/${pub}`);
      expect(theirs.body.progress.played).toBe(0);
    });

    it('a private playlist is 404 to everyone but its author', async () => {
      expect((await client(t).get(`/playlists/${priv}`)).status).toBe(404);
      const res = await client(t, other).get(`/playlists/${priv}`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('PLAYLIST_NOT_FOUND');
      expect((await client(t, owner).get(`/playlists/${priv}`)).status).toBe(
        200,
      );
    });

    it('404 for an unknown id', async () => {
      const res = await client(t).get(`/playlists/${randomUUID()}`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('PLAYLIST_NOT_FOUND');
    });
  });

  describe('GET /playlists and /playlists/mine', () => {
    let author: Actor;
    let listed: string;
    let priv: string;
    let empty: string;

    beforeAll(async () => {
      author = await signUp(t);
      listed = await created(author, { title: 'Listed', quizIds: ids });
      priv = await created(author, {
        title: 'Hidden',
        quizIds: ids,
        isPublic: false,
      });
      empty = await created(author, { title: 'Empty' });
    });

    it('public playlists list', async () => {
      const res = await client(t).get('/playlists');
      expect(res.status).toBe(200);
      expect(res.body.items.some((p: Json) => p.id === listed)).toBe(true);
      expect(res.body.items.length).toBeLessThanOrEqual(20);
      expect(res.body).toHaveProperty('nextCursor');
    });

    it('filters by author and leaves out private and empty playlists', async () => {
      const res = await client(t).get(`/playlists?authorId=${author.id}`);
      expect(res.status).toBe(200);
      expect(res.body.items.map((p: Json) => p.id)).toEqual([listed]);
      expect(res.body.items[0]).toEqual({
        id: listed,
        title: 'Listed',
        description: null,
        itemsCount: 3,
        updatedAt: expect.any(String),
        author: { id: author.id, name: author.name, username: null },
      });
      expect(res.body.nextCursor).toBeNull();
    });

    it('pages with a cursor', async () => {
      const prolific = await signUp(t);
      const base = Date.now();
      await t.prisma.playlist.createMany({
        data: Array.from({ length: 23 }, (_, i) => ({
          authorId: prolific.id,
          title: `P${i}`,
          itemsCount: 1,
          updatedAt: new Date(base - i * 1000),
        })),
      });
      const c = client(t);
      const first = await c.get(`/playlists?authorId=${prolific.id}`);
      expect(first.body.items).toHaveLength(20);
      expect(first.body.items[0].title).toBe('P0');
      expect(first.body.nextCursor).toBe(first.body.items[19].id);
      const second = await c.get(
        `/playlists?authorId=${prolific.id}&cursor=${first.body.nextCursor}`,
      );
      expect(second.body.items.map((p: Json) => p.title)).toEqual([
        'P20',
        'P21',
        'P22',
      ]);
      expect(second.body.nextCursor).toBeNull();
    });

    it('mine includes private and empty playlists, newest first', async () => {
      const res = await client(t, author).get('/playlists/mine');
      expect(res.status).toBe(200);
      expect(res.body.map((p: Json) => p.id)).toEqual([empty, priv, listed]);
      expect(res.body[1]).toEqual({
        id: priv,
        title: 'Hidden',
        description: null,
        isPublic: false,
        itemsCount: 3,
        updatedAt: expect.any(String),
      });
    });

    it('mine is 401 without a token', async () => {
      expect((await client(t).get('/playlists/mine')).status).toBe(401);
    });
  });

  describe('DELETE /playlists/{id}', () => {
    let id: string;
    beforeAll(async () => {
      id = await created(owner, { title: 'Doomed', quizIds: ids });
    });

    it('401 without a token, 403 for another user, 404 for an unknown id', async () => {
      expect((await client(t).delete(`/playlists/${id}`)).status).toBe(401);
      const forbidden = await client(t, other).delete(`/playlists/${id}`);
      expect(forbidden.status).toBe(403);
      expect(forbidden.body.code).toBe('NOT_PLAYLIST_AUTHOR');
      const missing = await client(t, owner).delete(
        `/playlists/${randomUUID()}`,
      );
      expect(missing.status).toBe(404);
    });

    it('the author deletes it, items included', async () => {
      const res = await client(t, owner).delete(`/playlists/${id}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ removed: true });
      expect((await client(t, owner).get(`/playlists/${id}`)).status).toBe(404);
      expect(
        await t.prisma.playlistItem.count({ where: { playlistId: id } }),
      ).toBe(0);
    });
  });
  describe('flag playlists off', () => {
    let restore: () => Promise<void>;
    beforeAll(async () => {
      restore = await setFlags(t, await asAdmin(t), { playlists: false });
    });
    afterAll(() => restore());

    it.each([
      ['get', '/playlists'],
      ['get', '/playlists/mine'],
      ['post', '/playlists'],
    ] as const)('%s %s is 403 FEATURE_UNAVAILABLE', async (method, path) => {
      const res = await client(t, owner)[method](path);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FEATURE_UNAVAILABLE');
    });

    it('admins keep access for preview', async () => {
      const res = await client(t, await asAdmin(t)).get('/playlists');
      expect(res.status).toBe(200);
    });
  });
});
