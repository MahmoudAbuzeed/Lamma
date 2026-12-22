import { randomUUID } from 'crypto';
import sharp from 'sharp';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, signUp } from '../kit/actors';
import { classicDoc, expectCode, publishQuiz, until } from '../kit/content';

export const COVERS = [
  'GET /admin/quizzes',
  'POST /admin/quizzes',
  'GET /admin/quizzes/{id}',
  'GET /admin/quizzes/{id}/draft',
  'PUT /admin/quizzes/{id}/draft',
  'POST /admin/quizzes/{id}/publish',
  'GET /admin/quizzes/{id}/versions/{n}',
  'POST /admin/quizzes/{id}/versions/{n}/restore',
  'POST /admin/quizzes/{id}/picks',
  'DELETE /admin/quizzes/{id}/picks/{type}',
  'POST /admin/studio/imports/parse',
  'POST /admin/studio/imports/document',
  'POST /admin/studio/aliases',
  'POST /admin/studio/grid/slots',
  'POST /admin/studio/grid/clues',
  'POST /admin/media/presign',
  'POST /admin/media/{id}/complete',
  'GET /admin/media/{id}',
];

describe('admin quizzes and house packs (e2e)', () => {
  let t: TestApp;
  let admin: Actor;
  let player: Actor;
  let houseId: string;

  beforeAll(async () => {
    t = await createTestApp();
    await resetThrottles(t);
    admin = await asAdmin(t);
    player = await signUp(t, { name: 'Pack Author' });
    houseId = (
      await t.prisma.user.findUniqueOrThrow({ where: { username: 'lamma' } })
    ).id;
  });
  afterAll(() => t.close());

  const as = () => client(t, admin);

  it('keeps every admin quiz route for admins', async () => {
    const id = randomUUID();
    const routes: Array<[string, string, object?]> = [
      ['get', '/admin/quizzes'],
      ['post', '/admin/quizzes', { title: 'x', format: 'CLASSIC' }],
      ['get', `/admin/quizzes/${id}`],
      ['post', `/admin/quizzes/${id}/publish`, { status: 'LAB' }],
      ['post', '/admin/studio/imports/parse', { text: 'a,b' }],
      [
        'post',
        '/admin/media/presign',
        { kind: 'IMAGE', mime: 'image/png', bytes: 10 },
      ],
    ];
    for (const [method, path, body] of routes) {
      const anon = await (client(t) as any)[method](path, body);
      expect(anon.status).toBe(401);
      const plain = await (client(t, player) as any)[method](path, body);
      expectCode(plain, 403, 'ADMIN_REQUIRED');
    }
  });

  describe('a pack made by the admins', () => {
    let quizId: string;

    it('is authored by «لمّة» and starts as a draft', async () => {
      const res = await as().post('/admin/quizzes', {
        title: `admin pack ${randomUUID().slice(0, 6)}`,
        format: 'CLASSIC',
        lang: 'ar-EG',
        doc: classicDoc(4),
      });
      expect(res.status).toBe(201);
      quizId = res.body.id;
      expect(res.body).toMatchObject({
        status: 'DRAFT',
        readOnly: false,
        catalogSlug: null,
        problems: expect.any(Array),
        partyProblems: [],
      });
      const row = await t.prisma.quiz.findUniqueOrThrow({
        where: { id: quizId },
      });
      expect(row.authorId).toBe(houseId);
    });

    it('saves the draft and checks it as a party pack when tagged party', async () => {
      const res = await as().put(`/admin/quizzes/${quizId}/draft`, {
        description: 'من لمّة',
        tags: ['party'],
      });
      expect(res.status).toBe(200);
      expect(res.body.description).toBe('من لمّة');
      expect(res.body.partyProblems.join(' ')).toContain('paged');
      expect(
        await t.prisma.auditLog.count({
          where: {
            userId: admin.id,
            action: 'admin.quiz.save',
            resourceId: quizId,
          },
        }),
      ).toBe(1);
    });

    it('publishes straight to Featured, with no review', async () => {
      const res = await as().post(`/admin/quizzes/${quizId}/publish`, {
        status: 'FEATURED',
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: 'FEATURED',
        publishedVersion: 1,
      });
      const detail = await as().get(`/admin/quizzes/${quizId}`);
      expect(detail.body).toMatchObject({
        status: 'FEATURED',
        source: 'house',
        readOnly: false,
        picks: [expect.objectContaining({ type: 'FEATURED' })],
        doc: expect.objectContaining({ format: 'CLASSIC' }),
      });
      expect(detail.body.versions.map((v: any) => v.version)).toEqual([2, 1]);
    });

    it('never counts as a player’s pack', async () => {
      const community = await client(t).get(
        '/quizzes?source=community&limit=50',
      );
      expect(community.body.items.map((q: any) => q.id)).not.toContain(quizId);
      const house = await as().get('/admin/quizzes?source=house');
      expect(house.body.items.map((q: any) => q.id)).toContain(quizId);
    });

    it('takes a pick away and keeps it listed', async () => {
      const res = await as().delete(`/admin/quizzes/${quizId}/picks/FEATURED`);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('LAB');
      const again = await as().post(`/admin/quizzes/${quizId}/picks`, {
        type: 'CURATOR',
      });
      expect(again.status).toBe(200);
      expect(again.body.status).toBe('CURATOR_PICK');
      const twice = await as().post(`/admin/quizzes/${quizId}/picks`, {
        type: 'CURATOR',
      });
      expect(twice.body.status).toBe('CURATOR_PICK');
      expect(
        await t.prisma.pick.count({ where: { quizId, type: 'CURATOR' } }),
      ).toBe(1);
    });

    it('reads an old version and restores it into the draft', async () => {
      const v1 = await as().get(`/admin/quizzes/${quizId}/versions/1`);
      expect(v1.status).toBe(200);
      expect(v1.body.doc.items).toHaveLength(4);
      await as().put(`/admin/quizzes/${quizId}/draft`, { doc: classicDoc(2) });
      const restored = await as().post(
        `/admin/quizzes/${quizId}/versions/1/restore`,
      );
      expect(restored.status).toBe(200);
      expect(restored.body.doc.items).toHaveLength(4);
    });
  });

  describe('a player’s pack waiting for review', () => {
    it('can be fixed and approved from the editor, keeping its author', async () => {
      const pack = await publishQuiz(t, player, { inReview: true });
      const fixed = await as().put(`/admin/quizzes/${pack.id}/draft`, {
        title: `${pack.title} (fixed)`,
      });
      expect(fixed.status).toBe(200);
      const res = await as().post(`/admin/quizzes/${pack.id}/publish`, {
        status: 'LAB',
      });
      expect(res.body.status).toBe('LAB');
      const row = await t.prisma.quiz.findUniqueOrThrow({
        where: { id: pack.id },
      });
      expect(row).toMatchObject({ authorId: player.id, status: 'LAB' });
    });
  });

  describe('the launch catalogue', () => {
    it('is listed with its slug and refuses edits', async () => {
      // The test database seeds no catalogue; tag a «لمّة» quiz the way the seed does.
      const slug = `e2e-${randomUUID().slice(0, 8)}`;
      const made = await as().post('/admin/quizzes', {
        title: 'catalogue stand-in',
        format: 'CLASSIC',
        doc: classicDoc(3),
      });
      await t.prisma.quiz.update({
        where: { id: made.body.id },
        data: { tags: [`catalog:${slug}`] },
      });
      const list = await as().get('/admin/quizzes?source=catalog');
      expect(list.status).toBe(200);
      expect(list.body.items.every((x: any) => x.catalogSlug)).toBe(true);
      const q = list.body.items.find((x: any) => x.id === made.body.id);
      expect(q).toMatchObject({ catalogSlug: slug, source: 'catalog' });
      const house = await as().get('/admin/quizzes?source=house');
      expect(house.body.items.map((x: any) => x.id)).not.toContain(q.id);
      const draft = await as().get(`/admin/quizzes/${q.id}/draft`);
      expect(draft.body).toMatchObject({
        readOnly: true,
        catalogSlug: q.catalogSlug,
      });
      expectCode(
        await as().put(`/admin/quizzes/${q.id}/draft`, {
          title: 'A new title',
        }),
        409,
        'CATALOG_QUIZ_READONLY',
      );
      expectCode(
        await as().post(`/admin/quizzes/${q.id}/publish`, { status: 'LAB' }),
        409,
        'CATALOG_QUIZ_READONLY',
      );
    });
  });

  it('filters by status, format, title and author', async () => {
    const res = await as().get(
      '/admin/quizzes?status=LAB,FEATURED&format=CLASSIC&sort=plays',
    );
    expect(res.status).toBe(200);
    expect(
      res.body.items.every(
        (q: any) =>
          ['LAB', 'FEATURED'].includes(q.status) && q.format === 'CLASSIC',
      ),
    ).toBe(true);
    const mine = await as().get(`/admin/quizzes?authorId=${player.id}`);
    expect(mine.body.items.every((q: any) => q.author.id === player.id)).toBe(
      true,
    );
    expectCode(await as().get('/admin/quizzes?status=NOPE'), 400);
  });

  it('serves numbered pages of the size asked, up to 200', async () => {
    const one = await as().get('/admin/quizzes?pageSize=1');
    expect(one.status).toBe(200);
    expect(one.body.items).toHaveLength(1);
    expect(one.body).toMatchObject({ page: 0, pageSize: 1 });
    expect(one.body.total).toBeGreaterThan(1);
    const past = await as().get(
      `/admin/quizzes?pageSize=1&page=${one.body.total}`,
    );
    expect(past.body).toMatchObject({ items: [], total: one.body.total });
    expectCode(await as().get('/admin/quizzes?pageSize=201'), 400);
    expectCode(await as().get('/admin/quizzes?cursor=x'), 400);
  });

  describe('studio helpers', () => {
    it('turns pasted lines into a document', async () => {
      const parsed = await as().post('/admin/studio/imports/parse', {
        text: 'عاصمة مصر,القاهرة\nعاصمة فرنسا,باريس',
      });
      expect(parsed.status).toBe(201);
      const doc = await as().post('/admin/studio/imports/document', {
        items: parsed.body.items,
        format: 'CLASSIC',
      });
      expect(doc.status).toBe(201);
    });

    it('suggests aliases, numbers a grid and drafts clues when it can', async () => {
      const aliases = await as().post('/admin/studio/aliases', {
        lang: 'ar-EG',
        items: [{ id: 'a', canonical: 'القاهرة' }],
        useAi: false,
      });
      expect(aliases.status).toBe(201);
      const slots = await as().post('/admin/studio/grid/slots', {
        rows: 3,
        cols: 3,
        cells: [{ row: 1, col: 1, block: true }],
      });
      expect(slots.status).toBe(201);
      t.ai.respondWith(() => ({ clues: [{ id: 'w1', clue: 'حيوان أليف' }] }));
      const clues = await as().post('/admin/studio/grid/clues', {
        lang: 'ar-EG',
        words: [{ id: 'w1', answer: 'قطة', direction: 'across' }],
      });
      t.ai.respondWith(null);
      expect([201, 503]).toContain(clues.status);
    });
  });

  describe('uploads', () => {
    it('belong to the quiz author, or to «لمّة», never to the admin', async () => {
      const png = await sharp({
        create: {
          width: 64,
          height: 48,
          channels: 3,
          background: { r: 9, g: 9, b: 9 },
        },
      })
        .png()
        .toBuffer();
      const presign = await as().post('/admin/media/presign', {
        kind: 'IMAGE',
        mime: 'image/png',
        bytes: png.length,
      });
      expect(presign.status).toBe(201);
      const assetId = presign.body.assetId as string;
      const asset = await t.prisma.mediaAsset.findUniqueOrThrow({
        where: { id: assetId },
      });
      expect(asset.ownerId).toBe(houseId);

      const url = new URL(presign.body.uploadUrl as string);
      let put = t.http.put(`${url.pathname}${url.search}`);
      for (const [k, v] of Object.entries(
        (presign.body.headers ?? {}) as Record<string, string>,
      ))
        put = put.set(k, v);
      expect((await put.send(png)).status).toBeLessThan(300);
      const done = await as().post(`/admin/media/${assetId}/complete`, {});
      expect(done.status).toBe(201);
      const ready = await until(
        async () => (await as().get(`/admin/media/${assetId}`)).body,
        (b) =>
          b.status === 'READY' ||
          b.status === 'FAILED' ||
          b.status === 'REJECTED',
      );
      expect(ready.status).toBe('READY');

      const pack = await as().post('/admin/quizzes', {
        title: 'with a cover',
        format: 'CLASSIC',
        doc: classicDoc(3),
      });
      const cover = await as().put(`/admin/quizzes/${pack.body.id}/draft`, {
        coverMediaId: assetId,
      });
      expect(cover.status).toBe(200);
      expect(cover.body.coverMediaId).toBe(assetId);

      const forPlayer = await as().post('/admin/media/presign', {
        kind: 'IMAGE',
        mime: 'image/png',
        bytes: 10,
        quizId: (await publishQuiz(t, player)).id,
      });
      const owned = await t.prisma.mediaAsset.findUniqueOrThrow({
        where: { id: forPlayer.body.assetId },
      });
      expect(owned.ownerId).toBe(player.id);
    });
  });
});
