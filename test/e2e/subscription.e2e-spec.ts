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
  'POST /subscription/sync',
  'POST /subscription/webhook/{provider}',
  'GET /admin/billing/events',
  'PUT /admin/billing/users/{id}/preview',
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
  /** What RevenueCat holds per customer; a missing customer answers 500. */
  const storeRecord = new Map<string, Record<string, unknown>>();
  const storeCalls: Array<{ url: string; auth?: string }> = [];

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
        if (url.startsWith('https://api.revenuecat.com/')) {
          storeCalls.push({
            url,
            auth: (init?.headers as Record<string, string>)?.Authorization,
          });
          const id = decodeURIComponent(url.split('/').pop()!);
          const subscriptions = storeRecord.get(id);
          return new Response(
            JSON.stringify(
              subscriptions ? { subscriber: { subscriptions } } : {},
            ),
            {
              status: subscriptions ? 200 : 500,
              headers: { 'content-type': 'application/json' },
            },
          );
        }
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

    it('prices are in EGP, and each item names the store product it is sold as', async () => {
      const res = await anon().get('/subscription/plans');
      expect(res.body.currency).toBe('EGP');
      const [free, pro] = res.body.plans;
      expect([free.price, pro.price, pro.annualPrice]).toEqual([0, 79, 790]);
      expect(free.store).toEqual({ ios: {}, android: {} });
      // Google's ids are not set in this environment: a shop without them sells nothing there.
      expect(pro.store).toEqual({
        ios: { monthly: 'pro_monthly', annual: 'pro_annual' },
        android: {},
      });
      expect(
        res.body.dayPasses.map((d: any) => [d.slug, d.price, d.store.ios]),
      ).toEqual([
        ['pass-3d', 25, { oneTime: 'pass_3d' }],
        ['pass-7d', 45, {}],
        ['pass-14d', 79, {}],
      ]);
      expect(pro.features).toHaveLength(5);
    });

    it('answers in English for Accept-Language: en', async () => {
      const res = await anon()
        .get('/subscription/plans')
        .set('Accept-Language', 'en');
      expect(res.status).toBe(200);
      expect(res.body.plans[1]).toMatchObject({ name: 'Pro', nameEn: 'Pro' });
      expect(res.body.dayPasses[0].name).toBe('Gathering pass, 3 days');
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
        launchPerks: [],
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
      expect(res.body).toEqual({
        received: true,
        type: 'unhandled',
        outcome: 'ignored',
      });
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
        outcome: 'applied',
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
      expect(res.body).toEqual({
        received: true,
        type: 'unhandled',
        outcome: 'ignored',
      });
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
      expect(pm.body).toEqual({
        received: true,
        type: 'daypass_paid',
        outcome: 'applied',
      });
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

  describe('RevenueCat events that change access', () => {
    const buy = async (over: Record<string, unknown> = {}) => {
      const u = await signUp(t);
      const tx = `tx-${uid()}`;
      const res = await rcWebhook({
        id: `evt-${uid()}`,
        type: 'INITIAL_PURCHASE',
        app_user_id: u.id,
        product_id: 'pro_monthly',
        original_transaction_id: tx,
        expiration_at_ms: Date.now() + 30 * DAY,
        environment: 'SANDBOX',
        price_in_purchased_currency: 79.99,
        currency: 'EGP',
        ...over,
      });
      expect(res.body.outcome).toBe('applied');
      return { u, tx };
    };
    const sub = async (a: Actor) => (await me(a)).subscription;

    it('a retried event is applied once: its id is the same on every delivery', async () => {
      const u = await signUp(t);
      const event = {
        id: `evt-${uid()}`,
        type: 'NON_RENEWING_PURCHASE',
        app_user_id: u.id,
        product_id: 'pass_3d',
        transaction_id: `tx-${uid()}`,
      };
      expect((await rcWebhook(event)).body.outcome).toBe('applied');
      const end = await periodEnd(u);
      const again = await rcWebhook(event);
      expect(again.status).toBe(200);
      expect(again.body.outcome).toBe('duplicate');
      expect(await periodEnd(u)).toBe(end);
    });

    it('turning auto-renew off keeps access to the period end, and turning it on again clears it', async () => {
      const { u, tx } = await buy();
      const end = Date.now() + 20 * DAY;
      const off = await rcWebhook({
        type: 'CANCELLATION',
        cancel_reason: 'UNSUBSCRIBE',
        app_user_id: u.id,
        product_id: 'pro_monthly',
        original_transaction_id: tx,
        expiration_at_ms: end,
      });
      expect(off.body.type).toBe('subscription_cancelled');
      let s = await sub(u);
      expect(s).toMatchObject({ status: 'CANCELLED', paidAccess: true });
      expect(s.cancelledAt).toEqual(expect.any(String));
      expect(new Date(s.accessUntil).getTime()).toBe(end);
      expect((await me(u)).planSlug).toBe('pro');

      await rcWebhook({
        type: 'UNCANCELLATION',
        app_user_id: u.id,
        product_id: 'pro_monthly',
        original_transaction_id: tx,
        expiration_at_ms: end,
      });
      s = await sub(u);
      expect(s).toMatchObject({ status: 'ACTIVE', cancelledAt: null });
    });

    it('a failed renewal keeps Pro through the billing grace period, then expiry ends it', async () => {
      const { u, tx } = await buy();
      const grace = Date.now() + 3 * DAY;
      const common = {
        app_user_id: u.id,
        product_id: 'pro_monthly',
        original_transaction_id: tx,
        expiration_at_ms: Date.now() - 60_000,
      };
      const issue = await rcWebhook({
        ...common,
        type: 'BILLING_ISSUE',
        grace_period_expiration_at_ms: grace,
      });
      expect(issue.body.type).toBe('subscription_payment_failed');
      // RevenueCat sends this beside the billing issue; it must not end access.
      await rcWebhook({
        ...common,
        type: 'CANCELLATION',
        cancel_reason: 'BILLING_ERROR',
      });
      const s = await sub(u);
      expect(s).toMatchObject({ status: 'PAST_DUE', paidAccess: true });
      expect(new Date(s.currentPeriodEnd).getTime()).toBe(grace);
      expect((await me(u)).planSlug).toBe('pro');

      await rcWebhook({ ...common, type: 'EXPIRATION' });
      expect((await me(u)).planSlug).toBe('free');
    });

    it('without a grace period a failed renewal ends access with the period', async () => {
      const { u, tx } = await buy();
      await rcWebhook({
        type: 'BILLING_ISSUE',
        app_user_id: u.id,
        product_id: 'pro_monthly',
        original_transaction_id: tx,
        expiration_at_ms: Date.now() - 60_000,
        grace_period_expiration_at_ms: null,
      });
      expect(await me(u)).toMatchObject({
        planSlug: 'free',
        subscription: { status: 'PAST_DUE', paidAccess: false },
      });
    });

    it('a transfer moves the subscription from one account to the other', async () => {
      const { u: a, tx } = await buy();
      const b = await signUp(t);
      const res = await rcWebhook({
        id: `evt-${uid()}`,
        type: 'TRANSFER',
        transferred_from: [a.id],
        transferred_to: [b.id],
      });
      expect(res.body).toMatchObject({
        type: 'subscription_transferred',
        outcome: 'applied',
      });
      expect(await me(a)).toMatchObject({
        planSlug: 'free',
        subscription: { status: 'EXPIRED', paidAccess: false },
      });
      expect(await me(b)).toMatchObject({
        planSlug: 'pro',
        subscription: { status: 'ACTIVE', provider: 'REVENUECAT' },
      });
      // The renewal that follows finds the subscription on its new account.
      const renewEnd = Date.now() + 61 * DAY;
      await rcWebhook({
        type: 'RENEWAL',
        app_user_id: b.id,
        product_id: 'pro_monthly',
        original_transaction_id: tx,
        expiration_at_ms: renewEnd,
      });
      expect(await periodEnd(b)).toBe(renewEnd);
      expect((await me(a)).planSlug).toBe('free');
    });

    it('a renewal that names a second account moves the subscription there, with no error', async () => {
      const { u: a, tx } = await buy();
      const b = await signUp(t);
      const res = await rcWebhook({
        type: 'RENEWAL',
        app_user_id: b.id,
        product_id: 'pro_monthly',
        original_transaction_id: tx,
        expiration_at_ms: Date.now() + 30 * DAY,
      });
      expect(res.status).toBe(200);
      expect((await me(b)).planSlug).toBe('pro');
      expect((await me(a)).planSlug).toBe('free');
    });

    it('pass days bought beside a subscription outlive it, and a renewal does not erase them', async () => {
      const { u, tx } = await buy();
      const subEnd = await periodEnd(u);
      await rcWebhook({
        type: 'NON_RENEWING_PURCHASE',
        app_user_id: u.id,
        product_id: 'pass_3d',
        transaction_id: `tx-${uid()}`,
      });
      let s = await sub(u);
      expect(s).toMatchObject({ billingCycle: 'MONTHLY', status: 'ACTIVE' });
      expect(new Date(s.currentPeriodEnd).getTime()).toBe(subEnd);
      expect(new Date(s.passUntil).getTime()).toBe(subEnd + 3 * DAY);

      const renewEnd = Date.now() + 10 * DAY;
      await rcWebhook({
        type: 'RENEWAL',
        app_user_id: u.id,
        product_id: 'pro_monthly',
        original_transaction_id: tx,
        expiration_at_ms: renewEnd,
      });
      s = await sub(u);
      expect(new Date(s.passUntil).getTime()).toBe(subEnd + 3 * DAY);

      await rcWebhook({
        type: 'EXPIRATION',
        app_user_id: u.id,
        product_id: 'pro_monthly',
        original_transaction_id: tx,
        expiration_at_ms: Date.now() - 1000,
      });
      const after = await me(u);
      expect(after.planSlug).toBe('pro');
      expect(after.subscription).toMatchObject({
        status: 'EXPIRED',
        paidAccess: true,
      });
      expect(new Date(after.subscription.accessUntil).getTime()).toBe(
        subEnd + 3 * DAY,
      );
    });

    it('subscribing while a pass runs keeps the days the pass still had', async () => {
      const u = await signUp(t);
      await rcWebhook({
        type: 'NON_RENEWING_PURCHASE',
        app_user_id: u.id,
        product_id: 'pass_3d',
        transaction_id: `tx-${uid()}`,
      });
      const passEnd = await periodEnd(u);
      await rcWebhook({
        type: 'INITIAL_PURCHASE',
        app_user_id: u.id,
        product_id: 'pro_monthly',
        original_transaction_id: `tx-${uid()}`,
        expiration_at_ms: Date.now() + DAY,
      });
      const s = await sub(u);
      expect(s.billingCycle).toBe('MONTHLY');
      expect(new Date(s.passUntil).getTime()).toBe(passEnd);
    });

    it('a refunded pass gives its days back, once', async () => {
      const u = await signUp(t);
      const tx = `tx-${uid()}`;
      await rcWebhook({
        type: 'NON_RENEWING_PURCHASE',
        app_user_id: u.id,
        product_id: 'pass_3d',
        transaction_id: tx,
      });
      expect((await me(u)).planSlug).toBe('pro');
      const refund = {
        type: 'CANCELLATION',
        cancel_reason: 'CUSTOMER_SUPPORT',
        app_user_id: u.id,
        product_id: 'pass_3d',
        transaction_id: tx,
      };
      const first = await rcWebhook(refund);
      expect(first.body).toMatchObject({
        type: 'daypass_refunded',
        outcome: 'applied',
      });
      expect(await me(u)).toMatchObject({
        planSlug: 'free',
        subscription: { status: 'EXPIRED', paidAccess: false },
      });
      expect((await rcWebhook(refund)).body.outcome).toBe('duplicate');
    });

    it('an event for a user or product this server does not know is acknowledged, skipped and kept in the log', async () => {
      const ghost = `ghost-${uid()}`;
      const unknownUser = await rcWebhook({
        id: `evt-${uid()}`,
        type: 'INITIAL_PURCHASE',
        app_user_id: ghost,
        product_id: 'pro_monthly',
        original_transaction_id: `tx-${uid()}`,
        expiration_at_ms: Date.now() + 30 * DAY,
      });
      expect(unknownUser.status).toBe(200);
      expect(unknownUser.body.outcome).toBe('skipped:unknown_user');
      const u = await signUp(t);
      const unknownProduct = await rcWebhook({
        type: 'INITIAL_PURCHASE',
        app_user_id: u.id,
        product_id: 'pro_weekly',
        original_transaction_id: `tx-${uid()}`,
        expiration_at_ms: Date.now() + 30 * DAY,
      });
      expect(unknownProduct.body.outcome).toBe('skipped:unknown_product');
      expect((await me(u)).planSlug).toBe('free');

      const log = await client(t, admin).get(
        `/admin/billing/events?userId=${ghost}`,
      );
      expect(log.status).toBe(200);
      expect(log.body.items).toEqual([
        expect.objectContaining({
          provider: 'REVENUECAT',
          rawType: 'INITIAL_PURCHASE',
          type: 'subscription_activated',
          userId: ghost,
          productId: 'pro_monthly',
          outcome: 'skipped:unknown_user',
          payload: expect.objectContaining({
            event: expect.objectContaining({ app_user_id: ghost }),
          }),
        }),
      ]);
    });
  });

  describe('GET /admin/billing/events', () => {
    it('401 without a token, 403 for a non-admin', async () => {
      expect((await anon().get('/admin/billing/events')).status).toBe(401);
      const u = await signUp(t);
      const res = await client(t, u).get('/admin/billing/events');
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('ADMIN_REQUIRED');
    });

    it("lists one user's events newest first, with where and for how much", async () => {
      const u = await signUp(t);
      const tx = `tx-${uid()}`;
      const purchase = {
        id: `evt-${uid()}`,
        type: 'INITIAL_PURCHASE',
        app_user_id: u.id,
        product_id: 'pro_annual',
        original_transaction_id: tx,
        expiration_at_ms: Date.now() + 365 * DAY,
        environment: 'SANDBOX',
        price: 16.1,
        price_in_purchased_currency: 799.99,
        currency: 'EGP',
      };
      await rcWebhook(purchase);
      await rcWebhook(purchase);
      await rcWebhook({ type: 'TEST', app_user_id: u.id });
      const res = await client(t, admin).get(
        `/admin/billing/events?userId=${u.id}`,
      );
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ total: 3, page: 0, pageSize: 50 });
      expect(res.body.items.map((e: any) => [e.rawType, e.outcome])).toEqual([
        ['TEST', 'ignored'],
        ['INITIAL_PURCHASE', 'duplicate'],
        ['INITIAL_PURCHASE', 'applied'],
      ]);
      expect(res.body.items[2]).toMatchObject({
        eventId: purchase.id,
        type: 'subscription_activated',
        productId: 'pro_annual',
        environment: 'SANDBOX',
        price: 799.99,
        currency: 'EGP',
      });
      const second = await client(t, admin).get(
        `/admin/billing/events?userId=${u.id}&pageSize=1&page=1`,
      );
      expect(second.body.items).toEqual([res.body.items[1]]);
      const all = await client(t, admin).get(
        '/admin/billing/events?pageSize=3',
      );
      expect(all.body.items).toHaveLength(3);
    });
  });

  describe('PUT /admin/billing/users/{id}/preview', () => {
    const preview = (who: Actor | undefined, id: string, body: unknown) =>
      (who ? client(t, who) : anon()).put(
        `/admin/billing/users/${id}/preview`,
        body as Record<string, unknown>,
      );

    it('401 without a token, 403 for a non-admin, 404 for an unknown user, 400 for a bad body', async () => {
      const u = await signUp(t);
      expect((await preview(undefined, u.id, { enabled: true })).status).toBe(
        401,
      );
      expect((await preview(u, u.id, { enabled: true })).status).toBe(403);
      const missing = await preview(
        admin,
        '00000000-0000-4000-8000-000000000000',
        { enabled: true },
      );
      expect(missing.status).toBe(404);
      expect(missing.body.code).toBe('USER_NOT_FOUND');
      const bad = await preview(admin, u.id, { enabled: 'yes' });
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe('VALIDATION');
    });

    it('offers the store to that account only, while payments are off for everyone', async () => {
      const u = await signUp(t);
      const other = await signUp(t);
      expect((await me(u)).providers).toEqual([]);
      const on = await preview(admin, u.id, { enabled: true });
      expect(on.status).toBe(200);
      expect(on.body).toEqual({ id: u.id, paymentsPreview: true });
      expect((await me(u)).providers).toEqual([
        { id: 'REVENUECAT', supportsAutoRenew: true },
      ]);
      expect((await me(other)).providers).toEqual([]);
      // The hosted checkout stays behind its flags.
      const paymob = await client(t, u).post('/subscription/checkout', {
        provider: 'PAYMOB',
        planSlug: 'pro',
      });
      expect(paymob.status).toBe(403);
      expect(paymob.body.code).toBe('PAYMENTS_OFF');

      await preview(admin, u.id, { enabled: false });
      expect((await me(u)).providers).toEqual([]);
    });
  });

  describe('POST /subscription/sync', () => {
    const sync = (a: Actor) => client(t, a).post('/subscription/sync');
    const iso = (ms: number) => new Date(ms).toISOString();

    it('401 without a token', async () => {
      expect((await anon().post('/subscription/sync')).status).toBe(401);
    });

    it('answers as subscription/me and changes nothing when the store cannot be read', async () => {
      const u = await signUp(t);
      const res = await sync(u);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ planSlug: 'free', subscription: null });
      expect(storeCalls.at(-1)).toEqual({
        url: `https://api.revenuecat.com/v1/subscribers/${u.id}`,
        auth: 'Bearer sk_test_e2e',
      });
    });

    it('applies a purchase whose webhook never arrived: what "Restore purchases" does', async () => {
      const u = await signUp(t);
      const end = Date.now() + 30 * DAY;
      storeRecord.set(u.id, {
        pro_annual: {
          expires_date: iso(end),
          store_transaction_id: `store-${uid()}`,
          is_sandbox: true,
        },
        pass_3d: { expires_date: iso(end) },
      });
      const res = await sync(u);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        planSlug: 'pro',
        maxPlayers: null,
        subscription: {
          status: 'ACTIVE',
          provider: 'REVENUECAT',
          billingCycle: 'ANNUAL',
          paidAccess: true,
        },
      });
      expect(new Date(res.body.subscription.currentPeriodEnd).getTime()).toBe(
        end,
      );
      // Asking again writes the same thing.
      expect((await sync(u)).body.subscription.status).toBe('ACTIVE');
      const log = await client(t, admin).get(
        `/admin/billing/events?userId=${u.id}`,
      );
      expect(log.body.items[0]).toMatchObject({
        type: 'store_sync',
        environment: 'SANDBOX',
        outcome: 'applied',
      });
    });

    it('ends a subscription only when the store shows it ended', async () => {
      const u = await signUp(t);
      await rcWebhook({
        type: 'INITIAL_PURCHASE',
        app_user_id: u.id,
        product_id: 'pro_monthly',
        original_transaction_id: `tx-${uid()}`,
        expiration_at_ms: Date.now() + 30 * DAY,
      });
      // A customer the store does not know changes nothing.
      storeRecord.set(u.id, {});
      expect((await sync(u)).body.planSlug).toBe('pro');
      storeRecord.set(u.id, {
        pro_monthly: {
          expires_date: iso(Date.now() - DAY),
          refunded_at: iso(Date.now() - 3600_000),
        },
      });
      const res = await sync(u);
      expect(res.body).toMatchObject({
        planSlug: 'free',
        subscription: { status: 'EXPIRED', paidAccess: false },
      });
    });

    it('never touches a pass: the store keeps no period for it', async () => {
      const u = await signUp(t);
      await rcWebhook({
        type: 'NON_RENEWING_PURCHASE',
        app_user_id: u.id,
        product_id: 'pass_3d',
        transaction_id: `tx-${uid()}`,
      });
      const end = await periodEnd(u);
      storeRecord.set(u.id, {
        pro_monthly: { expires_date: iso(Date.now() - DAY) },
      });
      const res = await sync(u);
      expect(res.body.planSlug).toBe('pro');
      expect(new Date(res.body.subscription.currentPeriodEnd).getTime()).toBe(
        end,
      );
    });

    it('is throttled at 6 a minute per user', async () => {
      const u = await signUp(t);
      const statuses: number[] = [];
      for (let i = 0; i < 7; i += 1) statuses.push((await sync(u)).status);
      expect(statuses.slice(0, 6).every((s) => s === 200)).toBe(true);
      expect(statuses[6]).toBe(429);
      await resetThrottles(t);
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
        'premiumPacks',
      ]);
      expect(res.body.matrix.pro.biggerRooms).toBe(true);
      expect(res.body.matrix.pro.premiumPacks).toBe(true);
      expect(res.body.matrix.free.premiumPacks).toBe(false);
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

    it('a launch perk opens rooms with no player limit to a free host, and closing it restores the limit', async () => {
      const u = await signUp(t);
      const c = client(t, u);
      const perk = (enabled: boolean) =>
        client(t, admin).put('/admin/billing/capabilities/free/biggerRooms', {
          enabled,
        });
      let roomId: string | undefined;
      try {
        expect((await perk(true)).status).toBe(200);
        expect(await me(u)).toMatchObject({
          planSlug: 'free',
          maxPlayers: null,
          maxVideoHeight: 360,
          aiDraftsPerDay: 3,
          launchPerks: ['biggerRooms'],
          subscription: null,
        });
        const plans = await anon().get('/subscription/plans');
        expect(
          plans.body.plans.find((p: any) => p.slug === 'free').limits,
        ).toMatchObject({ maxPlayers: null, biggerRooms: true });

        const room = await c.post('/rooms', {
          settings: { maxPlayers: null, videoEnabled: true },
        });
        expect(room.status).toBe(201);
        roomId = room.body.room.id;
        expect(room.body.room.settings).toMatchObject({
          maxPlayers: null,
          videoEnabled: false,
        });
        const twelve = await c.post('/rooms', { settings: { maxPlayers: 12 } });
        expect(twelve.status).toBe(201);
        await c.post(`/rooms/${twelve.body.room.id}/close`);
      } finally {
        await perk(false);
        if (roomId) await c.post(`/rooms/${roomId}/close`);
      }
      expect(await me(u)).toMatchObject({ maxPlayers: 8, launchPerks: [] });
      const refused = await c.post('/rooms', { settings: { maxPlayers: 12 } });
      expect(refused.status).toBe(400);
      expect(refused.body).toMatchObject({
        code: 'ROOM_SIZE_PLAN',
        params: { max: 8 },
      });
    });

    it('a subscriber is never told about launch perks', async () => {
      const u = await signUp(t);
      await rcWebhook({
        type: 'INITIAL_PURCHASE',
        app_user_id: u.id,
        product_id: 'pro_monthly',
        original_transaction_id: `tx-${uid()}`,
        expiration_at_ms: Date.now() + 30 * DAY,
      });
      const perk = (enabled: boolean) =>
        client(t, admin).put('/admin/billing/capabilities/free/biggerRooms', {
          enabled,
        });
      try {
        await perk(true);
        expect(await me(u)).toMatchObject({
          planSlug: 'pro',
          maxPlayers: null,
          launchPerks: [],
        });
      } finally {
        await perk(false);
      }
    });
  });
});
