import { randomBytes, randomUUID } from 'crypto';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, signUp } from '../kit/actors';
import { GameClient } from '../kit/socket';
import { fastPhases, openRoom, quiesce } from '../kit/live';
import { expectCode, publishQuiz } from '../kit/content';

export const COVERS = ['PUT /admin/quizzes/{id}/premium'];

type Json = Record<string, any>;

const day = (offset: number) =>
  new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);

describe('premium packs (e2e)', () => {
  let t: TestApp;
  let admin: Actor;
  let maker: Actor;
  let free: Actor;
  let pro: Actor;
  let quiz: Json;
  let open: Json;
  let classic: string;
  let restorePhases: () => void;
  const sockets: GameClient[] = [];
  /** This run's two packs alone carry it: the lists below hold nothing else. */
  const tag = `premium-${randomBytes(4).toString('hex')}`;

  const as = (who: Actor) => client(t, who);
  const mark = (id: string, premium: unknown, who: Actor = admin) =>
    as(who).put(`/admin/quizzes/${id}/premium`, { premium });
  const play = (who: Actor, id: string) =>
    as(who).post(`/quizzes/${id}/plays`, {
      version: 1,
      modeId: classic,
      answers: [{ itemId: 'i1', payload: { text: 'القاهرة' }, latencyMs: 900 }],
      durationMs: 4000,
      finished: true,
    });

  beforeAll(async () => {
    t = await createTestApp();
    restorePhases = fastPhases();
    await resetThrottles(t);
    admin = await asAdmin(t);
    [maker, free, pro] = await Promise.all([
      signUp(t, { name: 'Pack Maker' }),
      signUp(t, { name: 'Free Player' }),
      signUp(t, { name: 'Pro Player' }),
    ]);
    quiz = await publishQuiz(t, maker, { tags: [tag] });
    open = await publishQuiz(t, maker, { tags: [tag] });
    const granted = await as(admin).post(
      `/admin/billing/users/${pro.id}/grant-days`,
      { days: 3, reason: 'e2e' },
    );
    expect(granted.status).toBe(201);
    const modes = (await client(t).get('/modes')).body as Json[];
    classic = modes.find((m) => m.slug === 'classic')!.id;
  });
  beforeEach(() => resetThrottles(t));
  afterAll(async () => {
    await quiesce(t, sockets);
    restorePhases();
    await t.close();
  });

  it('is marked by admins only, on a quiz that exists', async () => {
    expect(
      (await client(t).put(`/admin/quizzes/${quiz.id}/premium`)).status,
    ).toBe(401);
    expectCode(await mark(quiz.id, true, free), 403, 'ADMIN_REQUIRED');
    expectCode(await mark(quiz.id, 'yes'), 400, 'VALIDATION');
    expectCode(await mark(randomUUID(), true), 404, 'QUIZ_NOT_FOUND');
  });

  it('marks a pack premium, once, and lists it so for the admins', async () => {
    const before = await as(admin).get(`/admin/quizzes/${quiz.id}`);
    expect(before.body.isPremium).toBe(false);

    const res = await mark(quiz.id, true);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: quiz.id, isPremium: true });
    await mark(quiz.id, true);
    expect(
      await t.prisma.auditLog.count({
        where: { action: 'admin.quiz.premium', resourceId: quiz.id },
      }),
    ).toBe(1);

    expect(
      (await as(admin).get(`/admin/quizzes/${quiz.id}`)).body.isPremium,
    ).toBe(true);
    const only = await as(admin).get(
      `/admin/quizzes?premium=true&q=${encodeURIComponent(quiz.title)}`,
    );
    expect(only.body.items.map((q: Json) => q.id)).toEqual([quiz.id]);
    const others = await as(admin).get(
      `/admin/quizzes?premium=false&q=${encodeURIComponent(quiz.title)}`,
    );
    expect(others.body.items).toEqual([]);
  });

  it('stays on every list, marked, and can be asked for alone', async () => {
    const all = await as(free).get(`/quizzes?tag=${tag}&limit=50`);
    const cards = new Map<string, Json>(
      all.body.items.map((q: Json) => [q.id, q]),
    );
    expect(cards.get(quiz.id)?.isPremium).toBe(true);
    expect(cards.get(open.id)?.isPremium).toBe(false);

    const premium = await as(free).get(
      `/quizzes?tag=${tag}&premium=true&limit=50`,
    );
    expect(premium.body.items.map((q: Json) => q.id)).toEqual([quiz.id]);
    const rest = await as(free).get(
      `/quizzes?tag=${tag}&premium=false&limit=50`,
    );
    expect(rest.body.items.map((q: Json) => q.id)).toEqual([open.id]);
  });

  it('shows its card and keeps its questions from a plan without premium packs', async () => {
    for (const who of [free, undefined]) {
      const res = await client(t, who).get(`/quizzes/${quiz.id}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id: quiz.id,
        title: quiz.title,
        isPremium: true,
        locked: true,
        doc: null,
        answerKeys: null,
        preload: [],
      });
    }
    expectCode(await play(free, quiz.id), 403, 'PREMIUM_REQUIRED');
    expectCode(
      await as(free).post(`/quizzes/${quiz.id}/check`, {
        version: 1,
        itemId: 'i1',
        payload: { text: 'القاهرة' },
      }),
      403,
      'PREMIUM_REQUIRED',
    );
    expect(
      await t.prisma.quizPlay.count({
        where: { quizId: quiz.id, userId: free.id },
      }),
    ).toBe(0);

    // The pack beside it is as open as ever.
    const other = await as(free).get(`/quizzes/${open.id}`);
    expect(other.body).toMatchObject({ isPremium: false, locked: false });
    expect(other.body.doc.items.length).toBeGreaterThan(0);
  });

  it('is on no section of the home feed, however new', async () => {
    const feed = (await as(free).get(`/discover?lang=${open.lang}`)).body;
    const ids = Object.values(feed as Record<string, Json[]>)
      .flat()
      .map((c) => c.id);
    expect(ids).toContain(open.id);
    expect(ids).not.toContain(quiz.id);
  });

  it('opens for a paid plan, and for its own maker', async () => {
    const me = await as(pro).get('/subscription/me');
    expect(me.body.capabilities.premiumPacks).toBe(true);
    expect(
      (await as(free).get('/subscription/me')).body.capabilities.premiumPacks,
    ).toBe(false);

    const res = await as(pro).get(`/quizzes/${quiz.id}`);
    expect(res.body).toMatchObject({ isPremium: true, locked: false });
    expect(res.body.doc.items.length).toBeGreaterThan(0);
    expect(res.body.answerKeys).toBeTruthy();
    const played = await play(pro, quiz.id);
    expect(played.status).toBe(201);
    expect(played.body.correct).toBe(1);

    expect((await as(maker).get(`/quizzes/${quiz.id}`)).body.locked).toBe(
      false,
    );
  });

  it('plays in a room when the host’s plan has premium packs, for everyone in it', async () => {
    const closed = await openRoom(t, free, [pro]);
    sockets.push(...closed.clients);
    expectCode(
      await as(free).post(`/rooms/${closed.roomId}/start`, {
        quizId: quiz.id,
        modeId: 'classic',
      }),
      403,
      'PREMIUM_REQUIRED',
    );

    const hosted = await openRoom(t, pro, [free]);
    sockets.push(...hosted.clients);
    const started = await as(pro).post(`/rooms/${hosted.roomId}/start`, {
      quizId: quiz.id,
      modeId: 'classic',
    });
    expect(started.status).toBe(201);
  });

  it('is never the Daily quiz, and the Daily quiz is never marked premium', async () => {
    expectCode(
      await as(admin).put(`/admin/daily/${day(9)}/ar-EG`, { quizId: quiz.id }),
      400,
      'DAILY_NOT_PREMIUM',
    );

    const target = day(8);
    const set = await as(admin).put(`/admin/daily/${target}/ar-EG`, {
      quizId: open.id,
    });
    expect(set.status).toBe(200);
    try {
      const refused = await mark(open.id, true);
      expectCode(refused, 409, 'QUIZ_IS_DAILY');
      expect(refused.body.message).toContain(target);
    } finally {
      await as(admin).delete(`/admin/daily/${target}/ar-EG`);
    }
    expect((await mark(open.id, true)).status).toBe(200);
    expect((await mark(open.id, false)).body).toEqual({
      id: open.id,
      isPremium: false,
    });
  });

  it('is open to everyone again once the mark is taken off', async () => {
    expect((await mark(quiz.id, false)).body).toEqual({
      id: quiz.id,
      isPremium: false,
    });
    const res = await as(free).get(`/quizzes/${quiz.id}`);
    expect(res.body).toMatchObject({ isPremium: false, locked: false });
    expect((await play(free, quiz.id)).status).toBe(201);
  });
});
