import { randomUUID } from 'crypto';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, signUp } from '../kit/actors';
import { expectCode, publishQuiz, taxonomy } from '../kit/content';

export const COVERS = [
  'POST /admin/users/{id}/revoke-sessions',
  'DELETE /admin/users/{id}',
  'GET /admin/comments',
  'DELETE /admin/comments/{id}',
  'GET /admin/curation/assignments',
  'GET /admin/audit/actions',
  'GET /admin/daily',
  'PUT /admin/daily/{date}/{lang}',
  'DELETE /admin/daily/{date}/{lang}',
  'GET /admin/badges',
  'PATCH /admin/badges/{slug}',
  'GET /admin/missions',
  'GET /admin/billing/subscriptions',
  'GET /admin/rooms',
  'POST /admin/rooms/{id}/close',
  'POST /admin/push/broadcast',
  'GET /admin/push/broadcasts',
];

const day = (offset: number) =>
  new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);

describe('admin operations (e2e)', () => {
  let t: TestApp;
  let admin: Actor;
  let player: Actor;

  beforeAll(async () => {
    t = await createTestApp();
    await resetThrottles(t);
    admin = await asAdmin(t);
    player = await signUp(t, { name: 'Ops Player' });
  });
  afterAll(() => t.close());

  const as = () => client(t, admin);

  it('is for admins only', async () => {
    for (const path of [
      '/admin/comments',
      '/admin/daily',
      '/admin/rooms',
      '/admin/badges',
    ]) {
      expect((await client(t).get(path)).status).toBe(401);
      expectCode(await client(t, player).get(path), 403, 'ADMIN_REQUIRED');
    }
  });

  describe('accounts', () => {
    it('signs a player out on every phone', async () => {
      const victim = await signUp(t, { name: 'Signed Out' });
      expect((await client(t, victim).get('/auth/me')).status).toBe(200);
      const res = await as().post(`/admin/users/${victim.id}/revoke-sessions`);
      expect(res.status).toBe(200);
      expectCode(
        await client(t, victim).get('/auth/me'),
        401,
        'SESSION_SIGNED_OUT',
      );
    });

    it('deletes a player for good, but never an admin or Lamma’s own account', async () => {
      const gone = await signUp(t, { name: 'To Delete' });
      expectCode(
        await as().delete(`/admin/users/${gone.id}`, { reason: '' }),
        400,
      );
      const res = await as().delete(`/admin/users/${gone.id}`, {
        reason: 'store request',
      });
      expect(res.status).toBe(200);
      expect(
        await t.prisma.user.findUnique({ where: { id: gone.id } }),
      ).toBeNull();
      expectCode(
        await as().delete(`/admin/users/${admin.id}`, { reason: 'nope nope' }),
        403,
        'ACCOUNT_PROTECTED',
      );
      const house = await t.prisma.user.findUniqueOrThrow({
        where: { username: 'lamma' },
      });
      expectCode(
        await as().delete(`/admin/users/${house.id}`, { reason: 'nope nope' }),
        403,
        'ACCOUNT_PROTECTED',
      );
    });
  });

  it('finds a comment and deletes it', async () => {
    const quiz = await publishQuiz(t, player);
    const word = `ops${randomUUID().slice(0, 6)}`;
    const posted = await client(t, player).post(
      `/quizzes/${quiz.id}/comments`,
      {
        body: `rude ${word}`,
      },
    );
    expect(posted.status).toBe(201);
    const found = await as().get(`/admin/comments?q=${word}`);
    expect(found.body.items.map((c: any) => c.id)).toEqual([posted.body.id]);
    expect(found.body.items[0]).toMatchObject({
      user: { id: player.id },
      quiz: { id: quiz.id },
    });
    expect(
      (await as().delete(`/admin/comments/${posted.body.id}`)).status,
    ).toBe(200);
    expect((await as().get(`/admin/comments?q=${word}`)).body.items).toEqual(
      [],
    );
    expect(
      (await as().get(`/admin/comments?q=${word}&deleted=true`)).body.items,
    ).toHaveLength(1);
  });

  it('lists curators and editors', async () => {
    const curator = await signUp(t, { name: 'A Curator' });
    const tax = await taxonomy(t);
    const sub = tax.subcategory('arab-world');
    await as().post('/admin/curation/curators', {
      userId: curator.id,
      subcategoryId: sub.id,
    });
    const res = await as().get('/admin/curation/assignments');
    expect(res.status).toBe(200);
    expect(res.body.curators).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          user: expect.objectContaining({ id: curator.id }),
          subcategory: expect.objectContaining({ id: sub.id }),
        }),
      ]),
    );
    expect(Array.isArray(res.body.editors)).toBe(true);
    await as().delete(`/admin/curation/curators/${sub.id}`);
  });

  it('lists the audit actions once each', async () => {
    await as().put('/admin/feature-flags/gifting', { enabled: false });
    const res = await as().get('/admin/audit/actions');
    expect(res.body).toContain('admin.set_flag');
    expect(new Set(res.body).size).toBe(res.body.length);
  });

  describe('the daily quiz', () => {
    it('schedules an upcoming day and clears it again', async () => {
      const quiz = await publishQuiz(t, player, { lang: 'en' });
      const target = day(5);
      const set = await as().put(`/admin/daily/${target}/en`, {
        quizId: quiz.id,
      });
      expect(set.status).toBe(200);
      const list = await as().get(`/admin/daily?from=${target}&to=${target}`);
      expect(list.body.items).toEqual([
        expect.objectContaining({
          date: target,
          lang: 'en',
          quiz: expect.objectContaining({ id: quiz.id }),
        }),
      ]);
      expect((await as().delete(`/admin/daily/${target}/en`)).body).toEqual({
        cleared: true,
      });
    });

    it('leaves a started day alone and wants a listed quiz', async () => {
      const quiz = await publishQuiz(t, player, { lang: 'en' });
      expectCode(
        await as().put(`/admin/daily/${day(0)}/en`, { quizId: quiz.id }),
        400,
        'DAILY_DAY_STARTED',
      );
      const waiting = await publishQuiz(t, player, {
        lang: 'en',
        inReview: true,
      });
      expectCode(
        await as().put(`/admin/daily/${day(6)}/en`, { quizId: waiting.id }),
        400,
        'QUIZ_NOT_LISTED',
      );
      expectCode(
        await as().put(`/admin/daily/not-a-day/en`, { quizId: quiz.id }),
        400,
      );
    });
  });

  it('turns a badge off and on, and counts who earned it', async () => {
    const badges = await as().get('/admin/badges');
    expect(badges.status).toBe(200);
    expect(badges.body.length).toBeGreaterThan(10);
    const b = badges.body[0];
    expect(b).toMatchObject({
      slug: expect.any(String),
      earnedBy: expect.any(Number),
    });
    const off = await as().patch(`/admin/badges/${b.slug}`, {
      isActive: !b.isActive,
    });
    expect(off.body.isActive).toBe(!b.isActive);
    await as().patch(`/admin/badges/${b.slug}`, { isActive: b.isActive });
    expectCode(
      await as().patch('/admin/badges/no-such-badge', { isActive: true }),
      404,
    );
  });

  it('shows today’s missions', async () => {
    const res = await as().get('/admin/missions');
    expect(res.status).toBe(200);
    expect(res.body.date).toBe(day(0));
    expect(Array.isArray(res.body.items)).toBe(true);
  });

  it('lists subscriptions with their player', async () => {
    const paid = await signUp(t, { name: 'Granted' });
    await as().post(`/admin/billing/users/${paid.id}/grant-days`, {
      days: 3,
      reason: 'e2e',
    });
    const res = await as().get('/admin/billing/subscriptions?provider=MANUAL');
    expect(res.status).toBe(200);
    expect(res.body.total).toBeGreaterThanOrEqual(1);
    expect(res.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          user: expect.objectContaining({ id: paid.id }),
        }),
      ]),
    );
  });

  it('shows an open room and closes it', async () => {
    const host = await signUp(t, { name: 'Room Host' });
    const room = await client(t, host).post('/rooms', {
      title: 'Ops room',
      lang: 'ar-EG',
    });
    expect(room.status).toBe(201);
    const roomId = room.body.room?.id ?? room.body.id;
    const live = await as().get('/admin/rooms');
    expect(live.body.items.map((r: any) => r.id)).toContain(roomId);
    // The host holds a seat and has not connected yet.
    expect(live.body.items.find((r: any) => r.id === roomId)).toMatchObject({
      members: 1,
      connected: 0,
    });
    expectCode(await as().post(`/admin/rooms/${roomId}/close`, {}), 400);
    const closed = await as().post(`/admin/rooms/${roomId}/close`, {
      reason: 'e2e check',
    });
    expect(closed.body).toEqual({ closed: true });
    const after = await t.prisma.room.findUniqueOrThrow({
      where: { id: roomId },
    });
    expect(after.status).toBe('CLOSED');
  });

  describe('push to all players', () => {
    it('counts the recipients without sending, and refuses while push is not set up', async () => {
      const dry = await as().post('/admin/push/broadcast', {
        title: 'جديد',
        body: 'باكدجات جديدة',
        lang: 'all',
        dryRun: true,
      });
      expect(dry.status).toBe(200);
      expect(dry.body).toMatchObject({
        recipients: expect.any(Number),
        sent: false,
        ready: false,
      });
      expectCode(
        await as().post('/admin/push/broadcast', {
          title: 'جديد',
          body: 'باكدجات',
          lang: 'ar',
        }),
        503,
        'PUSH_UNAVAILABLE',
      );
      expectCode(
        await as().post('/admin/push/broadcast', {
          title: 'x',
          body: 'y',
          lang: 'fr',
        }),
        400,
      );
      const history = await as().get('/admin/push/broadcasts');
      expect(history.status).toBe(200);
      expect(history.body).toMatchObject({ page: 0, pageSize: 30 });
      expect(history.body.items).toHaveLength(Math.min(30, history.body.total));
    });
  });
});
