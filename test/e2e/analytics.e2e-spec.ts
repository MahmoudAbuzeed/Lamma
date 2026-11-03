import { randomBytes } from 'crypto';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, nextIp, signUp } from '../kit/actors';

export const COVERS = [
  'POST /analytics/events',
  'GET /admin/analytics/summary',
];

type Json = Record<string, any>;

/** Event names are per run, so rows from earlier runs never satisfy a check. */
const uniq = () => `e2e_${randomBytes(4).toString('hex')}`;

describe('analytics (e2e)', () => {
  let t: TestApp;
  let user: Actor;
  let admin: Actor;

  beforeAll(async () => {
    t = await createTestApp();
    user = await signUp(t);
    admin = await asAdmin(t);
  });
  afterAll(async () => {
    await resetThrottles(t);
    await t.close();
  });

  describe('POST /analytics/events', () => {
    it('analytics ingest + summary', async () => {
      const ing = await client(t, user).post('/analytics/events', {
        events: [
          { name: 'screen_view', props: { screen: 'home' }, ts: Date.now() },
          { name: 'quiz_start', props: { quizId: 'q' }, ts: Date.now() },
        ],
      });
      expect(ing.status).toBe(201);
      expect(ing.body).toEqual({ accepted: 2 });
      const sum = await client(t, admin).get('/admin/analytics/summary?days=1');
      expect(sum.status).toBe(200);
      expect(sum.body.events.some((e: Json) => e.name === 'screen_view')).toBe(
        true,
      );
    });

    it('stores the signed-in user, props, session and timestamp', async () => {
      const name = uniq();
      const ts = Date.now() - 5000;
      const res = await client(t, user).post('/analytics/events', {
        events: [{ name, props: { a: 1 }, ts, sessionId: 's-1' }],
      });
      expect(res.status).toBe(201);
      const row = await t.prisma.clientEvent.findFirstOrThrow({
        where: { name },
      });
      expect(row).toEqual(
        expect.objectContaining({
          userId: user.id,
          name,
          props: { a: 1 },
          sessionId: 's-1',
          ts: new Date(ts),
        }),
      );
    });

    it('accepts anonymous events and defaults props and session', async () => {
      const name = uniq();
      const res = await client(t).post('/analytics/events', {
        events: [{ name, ts: 0 }],
      });
      expect(res.status).toBe(201);
      const row = await t.prisma.clientEvent.findFirstOrThrow({
        where: { name },
      });
      expect(row.userId).toBeNull();
      expect(row.props).toEqual({});
      expect(row.sessionId).toBeNull();
    });

    it('clamps a future timestamp to a minute ahead', async () => {
      const name = uniq();
      const before = Date.now();
      await client(t).post('/analytics/events', {
        events: [{ name, ts: before + 86_400_000 }],
      });
      const row = await t.prisma.clientEvent.findFirstOrThrow({
        where: { name },
      });
      expect(row.ts.getTime()).toBeGreaterThanOrEqual(before + 60_000);
      expect(row.ts.getTime()).toBeLessThanOrEqual(Date.now() + 60_000);
    });

    it('an empty batch is accepted as zero', async () => {
      const res = await client(t).post('/analytics/events', { events: [] });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ accepted: 0 });
    });

    it.each([
      ['an unknown top-level field', { events: [], extra: 1 }],
      [
        'an unknown event field',
        { events: [{ name: 'ok_name', ts: 1, x: 1 }] },
      ],
      ['a missing batch', {}],
      ['a bad name', { events: [{ name: 'Bad Name', ts: 1 }] }],
      ['a one-letter name', { events: [{ name: 'a', ts: 1 }] }],
      ['a negative ts', { events: [{ name: 'ok_name', ts: -1 }] }],
      [
        'props that are not an object',
        { events: [{ name: 'ok_name', ts: 1, props: 'x' }] },
      ],
      [
        'a long session id',
        { events: [{ name: 'ok_name', ts: 1, sessionId: 's'.repeat(65) }] },
      ],
      [
        'more than 50 events',
        {
          events: Array.from({ length: 51 }, () => ({
            name: 'ok_name',
            ts: 1,
          })),
        },
      ],
    ])('400 VALIDATION for %s', async (_label, body) => {
      const res = await client(t).post('/analytics/events', body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });

    it('is throttled at 20 batches per 10 s per client', async () => {
      const c = client(t, { ip: nextIp() });
      const statuses: number[] = [];
      for (let i = 0; i < 21; i += 1) {
        // Stay under the global 10/s limit so only the route's 20/10 s applies.
        if (i > 0 && i % 7 === 0) await new Promise((r) => setTimeout(r, 1100));
        statuses.push(
          (await c.post('/analytics/events', { events: [] })).status,
        );
      }
      expect(statuses.slice(0, 20).every((s) => s === 201)).toBe(true);
      expect(statuses[20]).toBe(429);
      const res = await c.post('/analytics/events', { events: [] });
      expect(res.body.code).toBe('RATE_LIMITED');
      await resetThrottles(t);
    });
  });

  describe('GET /admin/analytics/summary', () => {
    it('counts per day and name with distinct users, and daily active players', async () => {
      const name = uniq();
      const other = await signUp(t);
      for (const who of [user, user, other])
        await client(t, who).post('/analytics/events', {
          events: [{ name, ts: Date.now() }],
        });
      await client(t).post('/analytics/events', {
        events: [{ name, ts: Date.now() }],
      });
      const res = await client(t, admin).get('/admin/analytics/summary?days=1');
      expect(res.status).toBe(200);
      expect(res.body.days).toBe(1);
      const row = res.body.events.find((e: Json) => e.name === name);
      expect(row).toEqual({
        day: new Date().toISOString().slice(0, 10),
        name,
        n: 4,
        users: 2,
      });
      expect(Array.isArray(res.body.dailyActivePlayers)).toBe(true);
      for (const d of res.body.dailyActivePlayers)
        expect(d).toEqual({
          day: expect.any(String),
          users: expect.any(Number),
        });
    });

    it('days defaults to 7 and is clamped to 1..90', async () => {
      const c = client(t, admin);
      expect((await c.get('/admin/analytics/summary')).body.days).toBe(7);
      expect((await c.get('/admin/analytics/summary?days=400')).body.days).toBe(
        90,
      );
      expect((await c.get('/admin/analytics/summary?days=-2')).body.days).toBe(
        1,
      );
      expect((await c.get('/admin/analytics/summary?days=abc')).body.days).toBe(
        7,
      );
    });

    it('401 without a token, 403 for a non-admin', async () => {
      expect((await client(t).get('/admin/analytics/summary')).status).toBe(
        401,
      );
      const res = await client(t, user).get('/admin/analytics/summary');
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('ADMIN_REQUIRED');
    });
  });
});
