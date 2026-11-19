import { randomBytes } from 'crypto';
import { MONEY_ENV, paymobHmac, paymobTxn } from '../kit/money';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import { Actor, asAdmin, client, guest, setFlags, signUp } from '../kit/actors';
import { RC_SECRET } from '../kit/env';

export const COVERS = [
  'GET /subscription/me',
  'GET /subscription/plans',
  'POST /subscription/cancel',
  'POST /subscription/checkout',
  'POST /subscription/webhook/{provider}',
  'GET /admin/billing/capabilities',
  'POST /admin/billing/users/{id}/grant-days',
  'PUT /admin/billing/capabilities/{planSlug}/{key}',
];

const DAY = 86_400_000;
const uid = () => `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;

describe('subscription and billing', () => {
  let t: TestApp;
  let admin: Actor;
  let fetchSpy: jest.SpyInstance;
  const paymobCalls: Array<{ url: string; body: any }> = [];

  const anon = () => client(t);
  const rcWebhook = (event: Record<string, unknown>, secret = RC_SECRET) =>
    client(t)
      .post('/subscription/webhook/revenuecat')
      .set('Authorization', secret)
      .send({ event });
  const paymobWebhook = (
    obj: Record<string, unknown>,
    hmac = paymobHmac(obj),
  ) =>
    client(t).post(`/subscription/webhook/paymob?hmac=${hmac}`, {
      type: 'TRANSACTION',
      obj,
    });
  const me = async (a: Actor) => {
    const res = await client(t, a).get('/subscription/me');
    expect(res.status).toBe(200);
    return res.body;
  };
  const periodEnd = async (a: Actor) =>
    new Date((await me(a)).subscription.currentPeriodEnd).getTime();

  beforeAll(async () => {
    expect(process.env.PAYMOB_SECRET_KEY).toBe(MONEY_ENV.PAYMOB_SECRET_KEY);
    const realFetch = global.fetch;
    fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (!url.startsWith('https://accept.paymob.com/'))
          return realFetch(input, init);
        paymobCalls.push({
          url,
          body: JSON.parse((init?.body as string | undefined) ?? '{}'),
        });
        return new Response(
          JSON.stringify({ client_secret: 'cs_e2e', id: 'int_e2e' }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        );
      });
    t = await createTestApp();
    await resetThrottles(t);
    admin = await asAdmin(t);
  });

  // Several tests send bursts from one user, which the 10/s per-user limit would throttle.
  beforeEach(() => resetThrottles(t));

  afterAll(async () => {
    await t?.close();
    fetchSpy?.mockRestore();
  });

  describe('GET /subscription/plans', () => {
    it('lists the plans and day passes without a token, in Arabic by default', async () => {
      const res = await anon().get('/subscription/plans');
      expect(res.status).toBe(200);
      expect(res.body.plans).toHaveLength(2);
      expect(res.body.dayPasses).toHaveLength(3);
      expect(res.body.plans.map((p: any) => p.slug)).toEqual(['free', 'pro']);
      expect(res.body.plans[1]).toMatchObject({
        slug: 'pro',
        nameEn: 'Pro',
        name: 'برو',
        limits: { maxPlayers: null, biggerRooms: true },
      });
      expect(res.body.dayPasses.map((d: any) => [d.slug, d.days])).toEqual([
        ['pass-3d', 3],
        ['pass-7d', 7],
        ['pass-14d', 14],
      ]);
    });

    it('answers in English for Accept-Language: en', async () => {
      const res = await anon()
        .get('/subscription/plans')
        .set('Accept-Language', 'en');
      expect(res.status).toBe(200);
      expect(res.body.plans[1]).toMatchObject({ name: 'Pro', nameEn: 'Pro' });
      expect(res.body.dayPasses[0].name).toBe('3-day pass');
    });

    it('accepts an optional token', async () => {
      const u = await signUp(t);
      const res = await client(t, u).get('/subscription/plans');
      expect(res.status).toBe(200);
      expect(res.body.plans).toHaveLength(2);
    });
  });

  describe('GET /subscription/me', () => {
    it('401 without a token', async () => {
      expect((await anon().get('/subscription/me')).status).toBe(401);
    });

    it('a new user is free with no providers while payments are off', async () => {
      const u = await signUp(t);
      const body = await me(u);
      expect(body).toMatchObject({
        planSlug: 'free',
        maxPlayers: 8,
        aiDraftsPerDay: 3,
        maxVideoHeight: 360,
        subscription: null,
        providers: [],
      });
      expect(body.capabilities.biggerRooms).toBe(false);
      expect(Object.values(body.capabilities).every((v) => v === false)).toBe(
        true,
      );
    });
  });

  describe('POST /subscription/checkout', () => {
    let u: Actor;
    beforeAll(async () => {
      u = await signUp(t);
    });

    it('401 without a token', async () => {
      const res = await anon().post('/subscription/checkout', {
        provider: 'PAYMOB',
        planSlug: 'pro',
      });
      expect(res.status).toBe(401);
    });

    it('refuses with PAYMENTS_OFF while flags are off', async () => {
      const res = await client(t, u).post('/subscription/checkout', {
        provider: 'PAYMOB',
        planSlug: 'pro',
      });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('PAYMENTS_OFF');
      const pass = await client(t, u).post('/subscription/checkout', {
        provider: 'PAYMOB',
        passSlug: 'pass-3d',
      });
      expect(pass.status).toBe(403);
      expect(pass.body.code).toBe('PAYMENTS_OFF');
    });

    it.each([
      [{ provider: 'PAYMOB', planSlug: 'pro', coupon: 'X' }],
      [{ provider: 'STRIPE', planSlug: 'pro' }],
      [{ provider: 'PAYMOB', planSlug: 'pro', billing: 'weekly' }],
      [{ planSlug: 'pro' }],
    ])('400 VALIDATION for %o', async (body) => {
      const res = await client(t, u).post('/subscription/checkout', body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });

    describe('with payments on', () => {
      let restore: () => Promise<void>;
      beforeAll(async () => {
        restore = await setFlags(t, admin, {
          subscription: true,
          payment_paymob: true,
          payment_revenuecat: true,
        });
      });
      afterAll(() => restore());

      it('me lists both providers', async () => {
        expect((await me(u)).providers).toEqual([
          { id: 'REVENUECAT', supportsAutoRenew: true },
          { id: 'PAYMOB', supportsAutoRenew: false },
        ]);
      });

      it('creates a Paymob plan checkout', async () => {
        paymobCalls.length = 0;
        const res = await client(t, u).post('/subscription/checkout', {
          provider: 'PAYMOB',
          planSlug: 'pro',
          billing: 'annual',
        });
        expect(res.status).toBe(201);
        expect(res.body).toEqual({
          checkoutId: 'int_e2e',
          checkoutUrl:
            'https://accept.paymob.com/unifiedcheckout/?publicKey=pk_test_e2e&clientSecret=cs_e2e',
        });
        expect(paymobCalls).toHaveLength(1);
        expect(paymobCalls[0].body).toMatchObject({
          amount: 79000,
          currency: 'EGP',
          payment_methods: [4242],
          billing_data: { email: u.email },
          extras: {
            userId: u.id,
            planSlug: 'pro',
            billing: 'annual',
            isPass: 'false',
          },
        });
      });

      it('creates a Paymob day-pass checkout', async () => {
        paymobCalls.length = 0;
        const res = await client(t, u).post('/subscription/checkout', {
          provider: 'PAYMOB',
          passSlug: 'pass-3d',
        });
        expect(res.status).toBe(201);
        expect(res.body.checkoutUrl).toContain('clientSecret=cs_e2e');
        expect(paymobCalls[0].body).toMatchObject({
          amount: 2500,
          payment_methods: [5151],
          extras: { userId: u.id, passSlug: 'pass-3d', isPass: 'true' },
        });
      });

      it.each([
        [{ provider: 'PAYMOB' }, 'CHECKOUT_TARGET_REQUIRED'],
        [{ provider: 'PAYMOB', planSlug: 'free' }, 'PLAN_NOT_FOUND'],
        [{ provider: 'PAYMOB', planSlug: 'gold' }, 'PLAN_NOT_FOUND'],
        [{ provider: 'PAYMOB', passSlug: 'pass-1y' }, 'PASS_NOT_FOUND'],
        [{ provider: 'REVENUECAT', planSlug: 'pro' }, 'STORE_PURCHASE_ONLY'],
        [
          { provider: 'PAYMOB', passSlug: 'pass-7d' },
          'PAYMENT_PROVIDER_NOT_CONFIGURED',
        ],
      ])('400 for %o → %s', async (body, code) => {
        const res = await client(t, u).post('/subscription/checkout', body);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe(code);
      });

      it('403 GUEST_RESTRICTED for guests', async () => {
        const g = await guest(t);
        const res = await client(t, g).post('/subscription/checkout', {
          provider: 'PAYMOB',
          planSlug: 'pro',
        });
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('GUEST_RESTRICTED');
      });

      it('one provider off refuses only that provider', async () => {
        const restoreOne = await setFlags(t, admin, { payment_paymob: false });
        try {
          const res = await client(t, u).post('/subscription/checkout', {
            provider: 'PAYMOB',
            planSlug: 'pro',
          });
          expect(res.status).toBe(403);
          expect(res.body.code).toBe('PAYMENTS_OFF');
          expect((await me(u)).providers).toEqual([
            { id: 'REVENUECAT', supportsAutoRenew: true },
          ]);
        } finally {
          await restoreOne();
        }
      });
    });
  });

  describe('POST /subscription/webhook/{provider}', () => {
    it('rejects an unknown provider', async () => {
      const res = await client(t).post('/subscription/webhook/stripe', {
        id: 'evt_1',
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('WEBHOOK_PROVIDER_UNKNOWN');
    });

    it('rejects an empty body', async () => {
      const res = await client(t)
        .post('/subscription/webhook/revenuecat', {})
        .set('Authorization', RC_SECRET);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('WEBHOOK_EMPTY');
    });

    it('rejects RevenueCat with a wrong or missing secret', async () => {
      const event = {
        type: 'INITIAL_PURCHASE',
        app_user_id: 'nobody',
        product_id: 'pro_monthly',
      };
      for (const res of [
        await rcWebhook(event, 'wrong'),
        await client(t).post('/subscription/webhook/revenuecat', { event }),
      ]) {
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('WEBHOOK_SIGNATURE_INVALID');
      }
    });

    it('rejects Paymob with a bad, missing or tampered HMAC', async () => {
      const obj = paymobTxn({
        userId: 'x',
        passSlug: 'pass-3d',
        isPass: 'true',
      });
      const good = paymobHmac(obj);
      const results = [
        await paymobWebhook(obj, 'deadbeef'),
        await paymobWebhook(
          obj,
          good.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')),
        ),
        await client(t).post('/subscription/webhook/paymob', {
          type: 'TRANSACTION',
          obj,
        }),
        await paymobWebhook({ ...obj, amount_cents: 1 }, good),
      ];
      for (const res of results) {
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('WEBHOOK_SIGNATURE_INVALID');
      }
    });

    it('accepts the Paymob HMAC in the hmac header too', async () => {
      const obj = paymobTxn({ isPass: 'true', passSlug: 'pass-3d' });
      obj.success = false;
      const res = await client(t)
        .post('/subscription/webhook/paymob', { type: 'TRANSACTION', obj })
        .set('hmac', paymobHmac(obj));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ received: true, type: 'unhandled' });
    });

    it('RevenueCat lifecycle: activate, renew, expire (flags off)', async () => {
      const u = await signUp(t);
      const tx = `tx-${uid()}`;
      const ok = await rcWebhook({
        type: 'INITIAL_PURCHASE',
        app_user_id: u.id,
        product_id: 'pro_monthly',
        original_transaction_id: tx,
        expiration_at_ms: Date.now() + 30 * DAY,
      });
      expect(ok.status).toBe(200);
      expect(ok.body).toEqual({
        received: true,
        type: 'subscription_activated',
      });
      let body = await me(u);
      expect(body).toMatchObject({
        planSlug: 'pro',
        maxPlayers: null,
        maxVideoHeight: 720,
        subscription: {
          planSlug: 'pro',
          status: 'ACTIVE',
          provider: 'REVENUECAT',
          billingCycle: 'MONTHLY',
          paidAccess: true,
        },
      });
      expect(body.capabilities.biggerRooms).toBe(true);
      expect(body.capabilities.videoHd).toBe(true);

      const renewEnd = Date.now() + 60 * DAY;
      const renew = await rcWebhook({
        type: 'RENEWAL',
        app_user_id: u.id,
        product_id: 'pro_monthly',
        original_transaction_id: tx,
        expiration_at_ms: renewEnd,
      });
      expect(renew.status).toBe(200);
      expect(renew.body.type).toBe('subscription_renewed');
      expect(await periodEnd(u)).toBe(renewEnd);

      const expire = await rcWebhook({
        type: 'EXPIRATION',
        app_user_id: u.id,
        product_id: 'pro_monthly',
        original_transaction_id: tx,
        expiration_at_ms: Date.now() - 1000,
      });
      expect(expire.status).toBe(200);
      body = await me(u);
      expect(body.planSlug).toBe('free');
      expect(body.subscription).toMatchObject({
        status: 'EXPIRED',
        paidAccess: false,
      });
    });

    it('RevenueCat resolves the user from an alias when app_user_id is anonymous', async () => {
      const u = await signUp(t);
      const res = await rcWebhook({
        type: 'INITIAL_PURCHASE',
        app_user_id: '$RCAnonymousID:abc',
        aliases: ['$RCAnonymousID:abc', u.id],
        product_id: 'pro_annual',
        original_transaction_id: `tx-${uid()}`,
        expiration_at_ms: Date.now() + 365 * DAY,
      });
      expect(res.status).toBe(200);
      expect((await me(u)).subscription).toMatchObject({
        planSlug: 'pro',
        billingCycle: 'ANNUAL',
      });
    });

    it('unhandled RevenueCat events are acknowledged', async () => {
      const res = await rcWebhook({ type: 'TEST', app_user_id: 'x' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ received: true, type: 'unhandled' });
    });

    it('a Paymob day pass grants ~3 days of Pro, and a replay grants nothing more', async () => {
      const u = await signUp(t);
      const obj = paymobTxn({
        userId: u.id,
        passSlug: 'pass-3d',
        isPass: 'true',
      });
      const pm = await paymobWebhook(obj);
      expect(pm.status).toBe(200);
      expect(pm.body).toEqual({ received: true, type: 'daypass_paid' });
      const body = await me(u);
      expect(body.planSlug).toBe('pro');
      expect(body.subscription).toMatchObject({
        provider: 'PAYMOB',
        billingCycle: 'DAYS',
        status: 'ACTIVE',
      });
      const until = await periodEnd(u);
      expect(until).toBeGreaterThan(Date.now() + 2.9 * DAY);
      expect(until).toBeLessThan(Date.now() + 3.1 * DAY);

      const replay = await paymobWebhook(obj);
      expect(replay.status).toBe(200);
      expect(replay.body.type).toBe('daypass_paid');
      expect(await periodEnd(u)).toBe(until);
      expect(
        await t.prisma.processedPaymentEvent.count({
          where: { provider: 'PAYMOB', eventKey: `order-${obj.order.id}` },
        }),
      ).toBe(1);

      const second = paymobTxn({
        userId: u.id,
        passSlug: 'pass-3d',
        isPass: 'true',
      });
      expect((await paymobWebhook(second)).status).toBe(200);
      expect(await periodEnd(u)).toBe(until + 3 * DAY);
    });

    it('concurrent deliveries of one Paymob order grant once', async () => {
      const u = await signUp(t);
      const obj = paymobTxn({
        userId: u.id,
        passSlug: 'pass-3d',
        isPass: 'true',
      });
      const results = await Promise.all([
        paymobWebhook(obj),
        paymobWebhook(obj),
        paymobWebhook(obj),
      ]);
      expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
      const until = await periodEnd(u);
      expect(until).toBeLessThan(Date.now() + 3.1 * DAY);
    });

    it('a replayed RevenueCat day pass grants once', async () => {
      const u = await signUp(t);
      const event = {
        type: 'NON_RENEWING_PURCHASE',
        app_user_id: u.id,
        product_id: 'pass_3d',
        original_transaction_id: `otx-${uid()}`,
      };
      const first = await rcWebhook(event);
      expect(first.status).toBe(200);
      expect(first.body.type).toBe('daypass_paid');
      const until = await periodEnd(u);
      expect(until).toBeGreaterThan(Date.now() + 2.9 * DAY);
      expect((await rcWebhook(event)).status).toBe(200);
      expect(await periodEnd(u)).toBe(until);
    });

    it('a replayed one-time Paymob plan purchase activates once', async () => {
      const u = await signUp(t);
      const obj = paymobTxn({
        userId: u.id,
        planSlug: 'pro',
        billing: 'monthly',
        isPass: 'false',
      });
      const first = await paymobWebhook(obj);
      expect(first.status).toBe(200);
      expect(first.body.type).toBe('subscription_activated');
      const sub = await t.prisma.subscription.findUniqueOrThrow({
        where: { userId: u.id },
      });
      expect(sub).toMatchObject({
        provider: 'PAYMOB',
        providerSubscriptionId: `paymob-order-${obj.order.id}`,
        billingCycle: 'MONTHLY',
      });
      expect((await paymobWebhook(obj)).status).toBe(200);
      const after = await t.prisma.subscription.findUniqueOrThrow({
        where: { userId: u.id },
      });
      expect(after.currentPeriodStart).toEqual(sub.currentPeriodStart);
      expect(after.currentPeriodEnd).toEqual(sub.currentPeriodEnd);
    });
  });

  describe('POST /subscription/cancel', () => {
    it('401 without a token', async () => {
      expect((await anon().post('/subscription/cancel')).status).toBe(401);
    });

    it('404 NO_ACTIVE_SUBSCRIPTION for a free user', async () => {
      const u = await signUp(t);
      const res = await client(t, u).post('/subscription/cancel');
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NO_ACTIVE_SUBSCRIPTION');
    });

    it('400 MANAGE_IN_STORE for a store subscription', async () => {
      const u = await signUp(t);
      await rcWebhook({
        type: 'INITIAL_PURCHASE',
        app_user_id: u.id,
        product_id: 'pro_monthly',
        original_transaction_id: `tx-${uid()}`,
        expiration_at_ms: Date.now() + 30 * DAY,
      });
      const res = await client(t, u).post('/subscription/cancel');
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('MANAGE_IN_STORE');
      expect((await me(u)).subscription.status).toBe('ACTIVE');
    });

    it('cancels a day pass and keeps access until the period end (grace)', async () => {
      const u = await signUp(t);
      await paymobWebhook(
        paymobTxn({ userId: u.id, passSlug: 'pass-3d', isPass: 'true' }),
      );
      const until = await periodEnd(u);
      const res = await client(t, u).post('/subscription/cancel');
      expect(res.status).toBe(201);
      expect(res.body.status).toBe('CANCELLED');
      expect(new Date(res.body.accessUntil).getTime()).toBe(until);
      const body = await me(u);
      expect(body.planSlug).toBe('pro');
      expect(body.subscription).toMatchObject({
        status: 'CANCELLED',
        paidAccess: true,
      });
      expect(body.subscription.cancelledAt).toBeTruthy();
    });
  });

  describe('POST /admin/billing/users/{id}/grant-days', () => {
    let u: Actor;
    beforeAll(async () => {
      u = await signUp(t);
    });

    it('401 without a token, 403 for a non-admin', async () => {
      expect(
        (
          await anon().post(`/admin/billing/users/${u.id}/grant-days`, {
            days: 7,
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await client(t, u).post(`/admin/billing/users/${u.id}/grant-days`, {
            days: 7,
          })
        ).status,
      ).toBe(403);
    });

    it.each([
      [{ days: 7, bonus: true }],
      [{ days: 0 }],
      [{ days: 366 }],
      [{ days: 1.5 }],
      [{}],
    ])('400 VALIDATION for %o', async (body) => {
      const res = await client(t, admin).post(
        `/admin/billing/users/${u.id}/grant-days`,
        body,
      );
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });

    it('404 for an unknown user', async () => {
      const res = await client(t, admin).post(
        '/admin/billing/users/00000000-0000-4000-8000-000000000000/grant-days',
        { days: 7 },
      );
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('USER_NOT_FOUND');
    });

    it('grants Pro days to a free user', async () => {
      const res = await client(t, admin).post(
        `/admin/billing/users/${u.id}/grant-days`,
        { days: 7, reason: 'support' },
      );
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        userId: u.id,
        planSlug: 'pro',
        status: 'ACTIVE',
        provider: 'MANUAL',
        billingCycle: 'DAYS',
      });
      const until = await periodEnd(u);
      expect(until).toBeGreaterThan(Date.now() + 6.9 * DAY);
      expect(until).toBeLessThan(Date.now() + 7.1 * DAY);
    });

    it('stacks on a cancelled day pass still in grace', async () => {
      const v = await signUp(t);
      await paymobWebhook(
        paymobTxn({ userId: v.id, passSlug: 'pass-3d', isPass: 'true' }),
      );
      await client(t, v).post('/subscription/cancel');
      const until = await periodEnd(v);
      const grant = await client(t, admin).post(
        `/admin/billing/users/${v.id}/grant-days`,
        { days: 7 },
      );
      expect(grant.status).toBe(201);
      expect(grant.body.status).toBe('ACTIVE');
      const until2 = await periodEnd(v);
      expect(until2).toBeGreaterThan(until + 6.9 * DAY);
      expect(until2 - until).toBe(7 * DAY);
    });
  });

  describe('admin capability matrix', () => {
    it('401 without a token, 403 for a non-admin', async () => {
      const u = await signUp(t);
      expect((await anon().get('/admin/billing/capabilities')).status).toBe(
        401,
      );
      expect(
        (await client(t, u).get('/admin/billing/capabilities')).status,
      ).toBe(403);
      expect(
        (
          await anon().put('/admin/billing/capabilities/free/videoHd', {
            enabled: true,
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await client(t, u).put('/admin/billing/capabilities/free/videoHd', {
            enabled: true,
          })
        ).status,
      ).toBe(403);
    });

    it('GET lists plans, the catalog and the matrix', async () => {
      const res = await client(t, admin).get('/admin/billing/capabilities');
      expect(res.status).toBe(200);
      expect(res.body.plans).toEqual([
        { slug: 'free', name: 'Free' },
        { slug: 'pro', name: 'Pro' },
      ]);
      expect(res.body.capabilities.map((c: any) => c.key)).toEqual([
        'videoHd',
        'biggerRooms',
        'unlimitedAiDrafts',
        'creatorAnalytics',
        'customHostVoice',
        'earlyEvents',
      ]);
      expect(res.body.matrix.pro.biggerRooms).toBe(true);
    });

    it('PUT overrides a capability and the matrix and plans reflect it', async () => {
      const c = client(t, admin);
      const before = await c.get('/admin/billing/capabilities');
      expect(before.body.matrix.free.creatorAnalytics).toBe(false);
      try {
        const put = await c.put(
          '/admin/billing/capabilities/free/creatorAnalytics',
          { enabled: true },
        );
        expect(put.status).toBe(200);
        expect(put.body).toMatchObject({
          planSlug: 'free',
          capabilityKey: 'creatorAnalytics',
          enabled: true,
        });
        const after = await c.get('/admin/billing/capabilities');
        expect(after.body.matrix.free.creatorAnalytics).toBe(true);
        const u = await signUp(t);
        expect((await me(u)).capabilities.creatorAnalytics).toBe(true);
      } finally {
        await c.put('/admin/billing/capabilities/free/creatorAnalytics', {
          enabled: false,
        });
      }
      const restored = await c.get('/admin/billing/capabilities');
      expect(restored.body.matrix.free.creatorAnalytics).toBe(false);
    });

    it('400 CAPABILITY_UNKNOWN for an unknown key, 404 for an unknown plan', async () => {
      const c = client(t, admin);
      const key = await c.put('/admin/billing/capabilities/free/teleport', {
        enabled: true,
      });
      expect(key.status).toBe(400);
      expect(key.body.code).toBe('CAPABILITY_UNKNOWN');
      const plan = await c.put('/admin/billing/capabilities/gold/videoHd', {
        enabled: true,
      });
      expect(plan.status).toBe(404);
      expect(plan.body.code).toBe('PLAN_NOT_FOUND');
    });

    it('400 VALIDATION for a missing or non-boolean enabled, or an unknown field; nothing changes', async () => {
      const c = client(t, admin);
      for (const bad of [
        {},
        { enabled: 'false' },
        { enabled: 1 },
        { enabled: false, nope: 1 },
      ]) {
        const res = await c.put(
          '/admin/billing/capabilities/free/creatorAnalytics',
          bad,
        );
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION');
      }
      const after = await c.get('/admin/billing/capabilities');
      expect(after.body.matrix.free.creatorAnalytics).toBe(false);
    });
  });

  describe('capability enforcement', () => {
    it('a 12-player room needs Pro, and Pro gets HD video', async () => {
      const u = await signUp(t);
      const c = client(t, u);
      const big = await c.post('/rooms', { settings: { maxPlayers: 12 } });
      expect(big.status).toBe(400);
      expect(big.body.code).toBe('ROOM_SIZE_PLAN');
      const open = await c.post('/rooms', { settings: { maxPlayers: null } });
      expect(open.status).toBe(400);
      expect(open.body).toMatchObject({
        code: 'ROOM_SIZE_PLAN',
        params: { max: 8 },
      });

      await rcWebhook({
        type: 'INITIAL_PURCHASE',
        app_user_id: u.id,
        product_id: 'pro_monthly',
        original_transaction_id: `tx-${uid()}`,
        expiration_at_ms: Date.now() + 30 * DAY,
      });
      const room = await c.post('/rooms', { settings: { maxPlayers: 12 } });
      expect(room.status).toBe(201);
      expect(room.body.room.settings.maxPlayers).toBe(12);
      try {
        const lk = await c.post(`/rooms/${room.body.room.id}/livekit/token`);
        expect(lk.status).toBe(201);
        expect(lk.body.policy.maxVideoHeight).toBe(720);
      } finally {
        await c.post(`/rooms/${room.body.room.id}/close`);
      }
    });

    it('Pro opens a room with no player limit, and it is audio-only', async () => {
      const u = await signUp(t);
      const c = client(t, u);
      await rcWebhook({
        type: 'INITIAL_PURCHASE',
        app_user_id: u.id,
        product_id: 'pro_monthly',
        original_transaction_id: `tx-${uid()}`,
        expiration_at_ms: Date.now() + 30 * DAY,
      });
      expect((await me(u)).maxPlayers).toBeNull();
      const room = await c.post('/rooms', {
        settings: { maxPlayers: null, videoEnabled: true },
      });
      expect(room.status).toBe(201);
      expect(room.body.room.settings).toMatchObject({
        maxPlayers: null,
        videoEnabled: false,
      });
      try {
        const lk = await c.post(`/rooms/${room.body.room.id}/livekit/token`);
        expect(lk.status).toBe(201);
        expect(lk.body).toMatchObject({
          canPublish: true,
          videoAllowed: false,
        });
        const state = await c.get(`/rooms/${room.body.room.id}`);
        expect(state.body.room.settings.maxPlayers).toBeNull();
      } finally {
        await c.post(`/rooms/${room.body.room.id}/close`);
      }
    });
  });
});
