import { randomBytes } from 'crypto';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, nextIp, signUp } from '../kit/actors';

export const COVERS = [
  'POST /analytics/events',
  'GET /admin/analytics/summary',
  'GET /admin/analytics/monetization',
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

    it('drops a name reserved for the server and stores the rest', async () => {
      const name = uniq();
      const res = await client(t, user).post('/analytics/events', {
        events: [
          { name: 'srv.ai_call', props: { inputTokens: 1e9 }, ts: Date.now() },
          { name, ts: Date.now() },
          { name: 'srv.room_seats_full', ts: Date.now() },
        ],
      });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ accepted: 1 });
      expect(
        await t.prisma.clientEvent.count({
          where: { userId: user.id, name: { startsWith: 'srv.' } },
        }),
      ).toBe(0);
      expect(await t.prisma.clientEvent.count({ where: { name } })).toBe(1);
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

  describe('GET /admin/analytics/monetization', () => {
    const report = async (query = '?days=1') =>
      (await client(t, admin).get(`/admin/analytics/monetization${query}`))
        .body as Json;
    const srv = (name: string, userId: string | null, props: Json = {}) =>
      t.prisma.clientEvent.create({
        data: { name: `srv.${name}`, userId, props, ts: new Date() },
      });

    it('has every section, as numbers', async () => {
      const res = await client(t, admin).get('/admin/analytics/monetization');
      expect(res.status).toBe(200);
      const spread = {
        p50: expect.any(Number),
        p90: expect.any(Number),
        max: expect.any(Number),
      };
      expect(res.body).toEqual({
        days: 28,
        players: {
          active: expect.any(Number),
          hosts: expect.any(Number),
          byCountry: expect.any(Array),
        },
        hosting: {
          matches: expect.any(Number),
          gatherings: expect.any(Number),
          gatheringsPerHost: spread,
          hostsOnTwoPlusWeeks: expect.any(Number),
        },
        tables: {
          freeTable: 8,
          playersPerMatch: spread,
          matchesAboveFreeTable: expect.any(Number),
          hostsAboveFreeTable: expect.any(Number),
          rooms: expect.any(Number),
          roomsAskingBigger: expect.any(Number),
          hostsAskingBigger: expect.any(Number),
          noLimitRooms: expect.any(Number),
          seatsFull: { times: expect.any(Number), rooms: expect.any(Number) },
        },
        ai: {
          calls: expect.any(Number),
          inputTokens: expect.any(Number),
          outputTokens: expect.any(Number),
          byPurpose: expect.any(Array),
          draftQuotaHits: expect.any(Number),
          usersHittingDraftQuota: expect.any(Number),
          packsDegradedByQuota: expect.any(Number),
          usersWithDegradedPack: expect.any(Number),
        },
        makers: {
          privatePacks: expect.any(Number),
          authors: expect.any(Number),
          packsPerAuthor: spread,
          capHits: expect.any(Number),
        },
        calls: {
          joins: expect.any(Number),
          rooms: expect.any(Number),
          joinsWithCamera: expect.any(Number),
        },
        signIn: { phoneCodesSent: expect.any(Number) },
        streaks: {
          freezesUsed: expect.any(Number),
          usersUsingFreeze: expect.any(Number),
          streaksLost: expect.any(Number),
          usersLosingStreak: expect.any(Number),
        },
      });
    });

    it('counts server events, AI tokens by purpose and rooms that ask for a bigger table', async () => {
      const purpose = uniq();
      const before = await report();
      const room = await t.prisma.room.create({
        data: {
          code: randomBytes(3).toString('hex').toUpperCase(),
          hostUserId: user.id,
          settings: { maxPlayers: null },
          status: 'CLOSED',
          closedAt: new Date(),
        },
      });
      await srv('ai_call', user.id, {
        purpose,
        inputTokens: 120,
        outputTokens: 30,
      });
      await srv('ai_call', null, { purpose, inputTokens: 5, outputTokens: 1 });
      await srv('ai_draft_quota', user.id, { limit: 3 });
      await srv('private_pack_cap', user.id, { limit: 50 });
      await srv('call_join', user.id, { roomId: room.id, video: true });
      await srv('call_join', user.id, { roomId: room.id, video: false });
      await srv('room_seats_full', user.id, { roomId: room.id, seats: 100 });
      await srv('streak_freeze_used', user.id, { streak: 3 });
      await srv('streak_lost', user.id, { streak: 5 });

      const after = await report();
      const grew = (path: (r: Json) => number) => path(after) - path(before);
      expect(
        after.ai.byPurpose.find((p: Json) => p.purpose === purpose),
      ).toEqual({ purpose, calls: 2, inputTokens: 125, outputTokens: 31 });
      expect(grew((r) => r.ai.calls)).toBe(2);
      expect(grew((r) => r.ai.inputTokens)).toBe(125);
      expect(grew((r) => r.ai.draftQuotaHits)).toBe(1);
      expect(grew((r) => r.makers.capHits)).toBe(1);
      expect(grew((r) => r.calls.joins)).toBe(2);
      expect(grew((r) => r.calls.rooms)).toBe(1);
      expect(grew((r) => r.calls.joinsWithCamera)).toBe(1);
      expect(grew((r) => r.tables.seatsFull.times)).toBe(1);
      expect(grew((r) => r.tables.rooms)).toBe(1);
      expect(grew((r) => r.tables.roomsAskingBigger)).toBe(1);
      expect(grew((r) => r.tables.noLimitRooms)).toBe(1);
      expect(grew((r) => r.streaks.freezesUsed)).toBe(1);
      expect(grew((r) => r.streaks.streaksLost)).toBe(1);
    });

    it('days defaults to 28 and is clamped to 1..90', async () => {
      expect((await report('')).days).toBe(28);
      expect((await report('?days=400')).days).toBe(90);
      expect((await report('?days=-2')).days).toBe(1);
      expect((await report('?days=abc')).days).toBe(28);
    });

    it('401 without a token, 403 for a non-admin', async () => {
      expect(
        (await client(t).get('/admin/analytics/monetization')).status,
      ).toBe(401);
      const res = await client(t, user).get('/admin/analytics/monetization');
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('ADMIN_REQUIRED');
    });
  });
});
