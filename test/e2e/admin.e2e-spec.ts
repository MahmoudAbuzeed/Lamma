import { randomUUID } from 'crypto';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, signUp, PASSWORD } from '../kit/actors';

export const COVERS = [
  'GET /admin/ai-usage',
  'GET /admin/audit',
  'GET /admin/feature-flags',
  'PUT /admin/feature-flags/{key}',
  'GET /admin/review-queue',
  'GET /admin/review-queue/{id}',
  'GET /admin/stats',
  'GET /admin/users',
  'GET /admin/users/{id}',
  'PATCH /admin/users/{id}',
];

describe('admin (e2e)', () => {
  let t: TestApp;
  let admin: Actor;
  let user: Actor;
  const restore: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    t = await createTestApp();
    await resetThrottles(t);
    admin = await asAdmin(t);
    user = await signUp(t, { name: 'Admin Target' });
  });
  afterAll(async () => {
    for (const r of restore.reverse()) await r();
    await t.close();
  });

  const routes: Array<[string, string, object?]> = [
    ['get', '/admin/stats'],
    ['get', '/admin/users'],
    ['get', `/admin/users/${randomUUID()}`],
    ['patch', `/admin/users/${randomUUID()}`, { trustLevel: 1 }],
    ['get', '/admin/feature-flags'],
    ['put', '/admin/feature-flags/gifting', { enabled: true }],
    ['get', '/admin/ai-usage'],
    ['get', '/admin/review-queue'],
    ['get', `/admin/review-queue/${randomUUID()}`],
    ['get', '/admin/audit'],
  ];

  describe.each(routes)('%s %s', (method, path, body) => {
    it('is 401 without a token', async () => {
      const c = client(t) as any;
      const res = await c[method](path, body);
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('UNAUTHORIZED');
    });

    it('is 403 for a non-admin', async () => {
      const c = client(t, user) as any;
      const res = await c[method](path, body);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('ADMIN_REQUIRED');
    });
  });

  describe('GET /admin/stats', () => {
    it('reports platform totals', async () => {
      const res = await client(t, admin).get('/admin/stats');
      expect(res.status).toBe(200);
      const s = res.body;
      expect(s.users.total).toBeGreaterThanOrEqual(4);
      expect(s.quizzes.total).toBeGreaterThanOrEqual(50);
      expect(s).toMatchObject({
        users: {
          guests: expect.any(Number),
          new24h: expect.any(Number),
          active7d: expect.any(Number),
        },
        quizzes: { byStatus: expect.any(Object) },
        activity: {
          plays24h: expect.any(Number),
          rooms24h: expect.any(Number),
          matches24h: expect.any(Number),
        },
        moderation: {
          openReports: expect.any(Number),
          reviewQueue: expect.any(Number),
        },
        ai: { available: false, recentCalls: expect.any(Number) },
        redis: true,
      });
      expect(s.users.new24h).toBeGreaterThanOrEqual(1);
    });
  });

  describe('GET /admin/users', () => {
    it('searches by email, name or username', async () => {
      const res = await client(t, admin).get('/admin/users?search=tester');
      expect(res.status).toBe(200);
      expect(res.body.items.length).toBeGreaterThanOrEqual(3);
      expect(
        res.body.items.every((u: any) =>
          [u.email, u.name, u.username].some((v: string | null) =>
            v?.toLowerCase().includes('tester'),
          ),
        ),
      ).toBe(true);
      const byEmail = await client(t, admin).get(
        `/admin/users?search=${encodeURIComponent(user.email.toUpperCase())}`,
      );
      expect(byEmail.body.items.map((u: any) => u.id)).toEqual([user.id]);
      expect(byEmail.body.items[0]).not.toHaveProperty('passwordHash');
      expect(byEmail.body.items[0]).toMatchObject({
        email: user.email,
        isAdmin: false,
        isBanned: false,
      });
    });

    it('pages by number with the total that matches', async () => {
      const tag = randomUUID().slice(0, 8);
      await t.prisma.user.createMany({
        data: Array.from({ length: 31 }, (_, i) => ({
          email: `page-${tag}-${i}@test.local`,
          name: `Pager ${tag} ${i}`,
          password: 'x',
        })),
      });
      const first = await client(t, admin).get('/admin/users');
      expect(first.status).toBe(200);
      expect(first.body.items).toHaveLength(30);
      expect(first.body).toMatchObject({ page: 0, pageSize: 30 });
      expect(first.body.total).toBeGreaterThanOrEqual(31);
      const next = await client(t, admin).get('/admin/users?page=1');
      expect(next.status).toBe(200);
      const ids = new Set(first.body.items.map((u: any) => u.id));
      expect(next.body.items.some((u: any) => ids.has(u.id))).toBe(false);

      const mine = await client(t, admin).get(
        `/admin/users?search=${tag}&pageSize=20&page=1`,
      );
      expect(mine.body).toMatchObject({ total: 31, page: 1, pageSize: 20 });
      expect(mine.body.items).toHaveLength(11);
    });

    it('refuses a page size past 200', async () => {
      const res = await client(t, admin).get('/admin/users?pageSize=201');
      expect(res.status).toBe(400);
    });
  });

  describe('GET /admin/users/{id}', () => {
    it('shows a user with counts and recent audit entries', async () => {
      const res = await client(t, admin).get(`/admin/users/${user.id}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id: user.id,
        email: user.email,
        _count: {
          quizzes: 0,
          plays: 0,
          comments: 0,
          reports: 0,
          hostedRooms: 0,
        },
        auditLogs: expect.any(Array),
      });
      expect(res.body).not.toHaveProperty('passwordHash');
    });

    it('is 404 for an unknown id', async () => {
      const res = await client(t, admin).get(`/admin/users/${randomUUID()}`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('USER_NOT_FOUND');
    });
  });

  describe('PATCH /admin/users/{id}', () => {
    it('bans with a reason, blocks login, audits, then unbans', async () => {
      const target = await signUp(t);
      const c = client(t, admin);
      const ban = await c.patch(`/admin/users/${target.id}`, {
        isBanned: true,
        banReason: 'spam',
      });
      expect(ban.status).toBe(200);
      expect(ban.body).toEqual({
        id: target.id,
        isAdmin: false,
        isSuperAdmin: false,
        trustLevel: expect.any(Number),
        isBanned: true,
        banReason: 'spam',
      });
      const login = await client(t).post('/auth/login', {
        email: target.email,
        password: PASSWORD,
      });
      expect(login.status).toBe(403);
      expect(login.body.code).toBe('ACCOUNT_SUSPENDED_REASON');

      const shown = await c.get(`/admin/users/${target.id}`);
      expect(shown.body.bannedAt).toEqual(expect.any(String));

      const audit = await c.get(
        `/admin/audit?action=admin.update_user&userId=${admin.id}`,
      );
      expect(
        audit.body.items.some(
          (a: any) =>
            a.resourceId === target.id &&
            a.metadata.isBanned === true &&
            a.resource === 'user',
        ),
      ).toBe(true);

      const unban = await c.patch(`/admin/users/${target.id}`, {
        isBanned: false,
      });
      expect(unban.body).toMatchObject({ isBanned: false, banReason: null });
      const again = await client(t).post('/auth/login', {
        email: target.email,
        password: PASSWORD,
      });
      expect(again.status).toBe(201);
    });

    it('sets the trust level and admin role', async () => {
      const target = await signUp(t);
      const res = await client(t, admin).patch(`/admin/users/${target.id}`, {
        trustLevel: 2,
        isAdmin: true,
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ trustLevel: 2, isAdmin: true });
      const promoted = await client(t, {
        accessToken: (
          await client(t).post('/auth/login', {
            email: target.email,
            password: PASSWORD,
          })
        ).body.accessToken,
      }).get('/admin/stats');
      expect(promoted.status).toBe(200);
      await client(t, admin).patch(`/admin/users/${target.id}`, {
        isAdmin: false,
      });
    });

    it.each([
      ['an unknown field', { isBanned: true, role: 'god' }],
      ['a trust level out of range', { trustLevel: 9 }],
      ['a non-boolean ban', { isBanned: 'yes' }],
    ])('is 400 for %s', async (_label, body) => {
      const res = await client(t, admin).patch(`/admin/users/${user.id}`, body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });

    it('is 404 for an unknown id', async () => {
      const res = await client(t, admin).patch(`/admin/users/${randomUUID()}`, {
        trustLevel: 1,
      });
      expect(res.status).not.toBe(500);
      expect(res.status).toBe(404);
    });
  });

  describe('feature flags', () => {
    it('GET lists every seeded flag', async () => {
      const res = await client(t, admin).get('/admin/feature-flags');
      expect(res.status).toBe(200);
      const keys = res.body.map((f: any) => f.key);
      expect(keys).toEqual(
        expect.arrayContaining(['gifting', 'rooms', 'ai_enabled', 'push']),
      );
      for (const f of res.body)
        expect(f).toMatchObject({
          key: expect.any(String),
          enabled: expect.any(Boolean),
        });
    });

    it('PUT toggles a flag, takes effect and is audited', async () => {
      const before = await t.prisma.featureFlag.findUniqueOrThrow({
        where: { key: 'gifting' },
      });
      restore.push(async () => {
        await client(t, admin).put('/admin/feature-flags/gifting', {
          enabled: before.enabled,
        });
      });
      const on = await client(t, admin).put('/admin/feature-flags/gifting', {
        enabled: true,
      });
      expect(on.status).toBe(200);
      expect(on.body).toMatchObject({ key: 'gifting', enabled: true });
      expect(t.flags.isEnabled('gifting')).toBe(true);
      const off = await client(t, admin).put('/admin/feature-flags/gifting', {
        enabled: false,
      });
      expect(off.body.enabled).toBe(false);
      expect(t.flags.isExplicitlyEnabled('gifting')).toBe(false);
      const list = await client(t, admin).get('/admin/feature-flags');
      expect(list.body.find((f: any) => f.key === 'gifting').enabled).toBe(
        false,
      );
      const audit = await client(t, admin).get(
        '/admin/audit?action=admin.set_flag',
      );
      expect(audit.body.items[0]).toMatchObject({
        action: 'admin.set_flag',
        resource: 'feature_flag',
        resourceId: 'gifting',
        userId: admin.id,
        metadata: { enabled: false },
        user: { name: admin.name, email: admin.email },
      });
    });

    it.each([
      ['an unknown field', { enabled: true, note: 'x' }],
      ['a missing value', {}],
      ['a non-boolean', { enabled: 'on' }],
    ])('PUT is 400 for %s', async (_label, body) => {
      const res = await client(t, admin).put(
        '/admin/feature-flags/gifting',
        body,
      );
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });

    it('PUT is 404 for an unknown key', async () => {
      const res = await client(t, admin).put(
        '/admin/feature-flags/no_such_flag',
        { enabled: true },
      );
      expect(res.status).not.toBe(500);
      expect(res.status).toBe(404);
    });
  });

  describe('GET /admin/ai-usage', () => {
    it('reports availability and empty totals without a key', async () => {
      const res = await client(t, admin).get('/admin/ai-usage');
      expect(res.status).toBe(200);
      expect(typeof res.body.available).toBe('boolean');
      expect(res.body).toEqual({
        available: false,
        calls: expect.any(Number),
        totals: {
          input: expect.any(Number),
          output: expect.any(Number),
          cacheRead: expect.any(Number),
          cacheWrite: expect.any(Number),
        },
        byModel: expect.any(Object),
      });
    });
  });

  describe('GET /admin/review-queue', () => {
    let quizId: string;
    beforeAll(async () => {
      const q = await t.prisma.quiz.create({
        data: {
          authorId: user.id,
          title: 'Needs review',
          format: 'CLASSIC',
          status: 'REVIEW',
          reviewNotes: { flags: ['test'] },
          updatedAt: new Date(0),
        },
      });
      quizId = q.id;
    });
    afterAll(() => t.prisma.quiz.delete({ where: { id: quizId } }));

    it('lists REVIEW quizzes oldest first with their author', async () => {
      const res = await client(t, admin).get('/admin/review-queue');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ page: 0, pageSize: 30 });
      expect(res.body.total).toBeGreaterThanOrEqual(1);
      expect(res.body).toHaveProperty('nextCursor');
      const mine = res.body.items.find((q: any) => q.id === quizId);
      expect(mine).toMatchObject({
        title: 'Needs review',
        format: 'CLASSIC',
        reviewNotes: { flags: ['test'] },
        author: { id: user.id, name: 'Admin Target' },
      });
      const stamps = res.body.items.map((q: any) => Date.parse(q.updatedAt));
      expect([...stamps].sort((a, b) => a - b)).toEqual(stamps);
    });

    it('still pages by cursor, as the app does', async () => {
      const first = await client(t, admin).get(
        '/admin/review-queue?pageSize=1',
      );
      const after = await client(t, admin).get(
        `/admin/review-queue?cursor=${first.body.items[0].id}`,
      );
      expect(after.status).toBe(200);
      expect(after.body.items.map((q: any) => q.id)).not.toContain(
        first.body.items[0].id,
      );
      expect(first.body.nextCursor).toBe(
        first.body.total > 1 ? first.body.items[0].id : null,
      );
    });
  });

  describe('GET /admin/audit', () => {
    it('filters by action prefix and user, newest first', async () => {
      const res = await client(t, admin).get(
        `/admin/audit?action=admin.&userId=${admin.id}`,
      );
      expect(res.status).toBe(200);
      expect(res.body.items.length).toBeGreaterThan(0);
      for (const a of res.body.items) {
        expect(a.action.startsWith('admin.')).toBe(true);
        expect(a.userId).toBe(admin.id);
      }
      const stamps = res.body.items.map((a: any) => Date.parse(a.createdAt));
      expect([...stamps].sort((a, b) => b - a)).toEqual(stamps);
    });

    it('is empty for an action nobody performed', async () => {
      const res = await client(t, admin).get('/admin/audit?action=nothing.');
      expect(res.body).toEqual({
        items: [],
        total: 0,
        page: 0,
        pageSize: 50,
      });
    });
  });

  describe('GET /admin/audit paging', () => {
    it('walks every row once, even rows that share a timestamp', async () => {
      const action = `e2e.tie.${randomUUID().slice(0, 8)}`;
      // Seven rows a second, so ties straddle the page boundary.
      const at = Date.parse('2020-01-01T00:00:00Z');
      await t.prisma.auditLog.createMany({
        data: Array.from({ length: 120 }, (_, i) => ({
          action,
          createdAt: new Date(at + Math.floor(i / 7) * 1000),
        })),
      });
      try {
        const seen: string[] = [];
        for (let page = 0; page < 3; page++) {
          const res = await client(t, admin).get(
            `/admin/audit?action=${action}&page=${page}`,
          );
          expect(res.status).toBe(200);
          expect(res.body.total).toBe(120);
          seen.push(...res.body.items.map((r: any) => r.id));
        }
        expect(seen).toHaveLength(120);
        expect(new Set(seen).size).toBe(120);
      } finally {
        await t.prisma.auditLog.deleteMany({ where: { action } });
      }
    });
  });
});
