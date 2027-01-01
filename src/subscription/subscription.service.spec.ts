import { Prisma } from '@prisma/client';
import {
  makeAudit,
  makeConfig,
  makePrisma,
  makeRealtime,
  PrismaMock,
} from '../../test/kit/mocks';
import { SubscriptionService } from './subscription.service';
import { NormalizedSubscriptionEvent } from './providers/payment-provider.interface';

const DAY = 86_400_000;

function makeRegistry(enabled: Record<string, boolean> = {}) {
  const provider = {
    createSubscriptionCheckout: jest
      .fn()
      .mockResolvedValue({ checkoutId: 'co-1', url: 'https://pay/co-1' }),
    createDayPassCheckout: jest
      .fn()
      .mockResolvedValue({ checkoutId: 'dp-1', url: 'https://pay/dp-1' }),
  };
  return {
    provider,
    get: jest.fn(() => provider),
    isProviderEnabled: jest.fn((id: string) => enabled[id] === true),
    enabledProviders: jest.fn(() =>
      Object.entries(enabled)
        .filter(([, on]) => on)
        .map(([id]) => ({ id, supportsAutoRenew: id === 'REVENUECAT' })),
    ),
    providersFor: jest.fn((preview: boolean) => [
      ...(preview ? [{ id: 'REVENUECAT', supportsAutoRenew: true }] : []),
      ...Object.entries(enabled)
        .filter(([, on]) => on)
        .map(([id]) => ({ id, supportsAutoRenew: id === 'REVENUECAT' })),
    ]),
  };
}

function makeEntitlements() {
  return {
    limitsFor: jest.fn(),
    effectivePlans: jest.fn(() => [
      {
        slug: 'free',
        name: 'Free',
        nameAr: 'مجاني',
        description: 'd',
        descriptionAr: 'دال',
        features: ['f'],
        featuresAr: ['ف'],
      },
    ]),
  };
}

function dupError() {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint', {
    code: 'P2002',
    clientVersion: 'test',
  });
}

describe('SubscriptionService', () => {
  let prisma: PrismaMock;
  let registry: ReturnType<typeof makeRegistry>;
  let entitlements: ReturnType<typeof makeEntitlements>;
  let audit: ReturnType<typeof makeAudit>;
  let realtime: ReturnType<typeof makeRealtime>;
  let store: { subscriptions: jest.Mock };
  let svc: SubscriptionService;
  let kits = false;

  const build = (enabled: Record<string, boolean> = {}, linkBase?: string) => {
    prisma = makePrisma();
    registry = makeRegistry(enabled);
    entitlements = makeEntitlements();
    audit = makeAudit();
    realtime = makeRealtime();
    store = { subscriptions: jest.fn().mockResolvedValue(null) };
    prisma.subscription.upsert.mockImplementation(
      ({ create }: { create: Record<string, unknown> }) =>
        Promise.resolve({ id: 'sub-1', ...create }),
    );
    // A row as the database would hand it back after the write.
    prisma.subscription.update.mockImplementation(
      ({ where, data }: { where: { id: string }; data: object }) =>
        Promise.resolve({
          id: where.id,
          userId: 'u1',
          planSlug: 'pro',
          status: 'ACTIVE',
          billingCycle: 'MONTHLY',
          currentPeriodEnd: new Date(Date.now() + DAY),
          passUntil: null,
          ...data,
        }),
    );
    prisma.user.findUnique.mockResolvedValue({
      id: 'u1',
      paymentsPreview: false,
    });
    svc = new SubscriptionService(
      prisma as any,
      registry as any,
      entitlements as any,
      audit as any,
      realtime as any,
      makeConfig({
        APP_LINK_BASE: linkBase,
        RC_PRO_MONTHLY_PRODUCT_ID: 'pro_monthly',
        RC_PRO_ANNUAL_PRODUCT_ID: 'pro_annual',
        RC_PASS_3D_PRODUCT_ID: 'pass_3d',
        RC_ANDROID_PASS_3D_PRODUCT_ID: 'g_pass_3d',
        RC_ANDROID_PRO_MONTHLY_PRODUCT_ID: 'pro:monthly',
        RC_OCCASION_KIT_PRODUCT_ID: 'kit',
      }) as any,
      store as any,
      { isExplicitlyEnabled: () => kits } as any,
    );
  };

  /** What the payment log was told about each event, in order. */
  const logged = () =>
    prisma.paymentEventLog.create.mock.calls.map(
      (c: [{ data: Record<string, unknown> }]) => c[0].data,
    );

  beforeEach(() => {
    kits = false;
    build();
  });

  describe('me', () => {
    it('reports the plan, limits, subscription and enabled providers', async () => {
      build({ PAYMOB: true });
      const end = new Date(Date.now() + DAY);
      entitlements.limitsFor.mockResolvedValue({
        planSlug: 'pro',
        capabilities: { biggerRooms: true },
        maxPlayers: null,
        aiDraftsPerDay: 1000,
        maxVideoHeight: 720,
        subscription: {
          planSlug: 'pro',
          status: 'CANCELLED',
          provider: 'PAYMOB',
          billingCycle: 'DAYS',
          currentPeriodEnd: end,
          cancelledAt: new Date(),
          providerSubscriptionId: 'secret-ref',
        },
      });
      const me = await svc.me('u1');
      expect(me).toMatchObject({
        planSlug: 'pro',
        maxPlayers: null,
        subscription: {
          status: 'CANCELLED',
          currentPeriodEnd: end,
          paidAccess: true,
        },
        providers: [{ id: 'PAYMOB', supportsAutoRenew: false }],
      });
      expect(me.subscription).not.toHaveProperty('providerSubscriptionId');
      expect(me.subscription).toMatchObject({
        accessUntil: end,
        passUntil: undefined,
      });
    });

    it('an account on the payments preview is offered the store while the flags are off', async () => {
      entitlements.limitsFor.mockResolvedValue({
        planSlug: 'free',
        capabilities: {},
        subscription: null,
      });
      prisma.user.findUnique.mockResolvedValue({ paymentsPreview: true });
      expect((await svc.me('u1')).providers).toEqual([
        { id: 'REVENUECAT', supportsAutoRenew: true },
      ]);
      expect(registry.providersFor).toHaveBeenCalledWith(true);
    });

    it('returns a null subscription for a free user', async () => {
      entitlements.limitsFor.mockResolvedValue({
        planSlug: 'free',
        capabilities: {},
        maxPlayers: 8,
        aiDraftsPerDay: 3,
        maxVideoHeight: 360,
        subscription: null,
      });
      expect(await svc.me('u1')).toMatchObject({
        planSlug: 'free',
        subscription: null,
        providers: [],
      });
    });
  });

  describe('plans', () => {
    it('localizes names to Arabic by default and English on request', () => {
      const ar = svc.plans('ar');
      expect(ar.plans[0]).toMatchObject({
        name: 'مجاني',
        nameEn: 'Free',
        description: 'دال',
        features: ['ف'],
      });
      expect(ar.dayPasses).toHaveLength(3);
      expect(ar.dayPasses[0].name).toBe('تذكرة القعدة، 3 أيام');
      const en = svc.plans('en');
      expect(en.plans[0]).toMatchObject({ name: 'Free', features: ['f'] });
      expect(en.dayPasses[0]).toMatchObject({
        name: 'Gathering pass, 3 days',
        nameEn: 'Gathering pass, 3 days',
        days: 3,
      });
    });

    it('names the products of both stores, and the kit only once its switch is on', () => {
      expect(svc.plans('en').dayPasses[0].store).toEqual({
        ios: { oneTime: 'pass_3d' },
        android: { oneTime: 'g_pass_3d' },
      });
      expect(svc.plans('en').kits).toEqual([]);
      kits = true;
      expect(svc.plans('ar').kits).toEqual([
        {
          slug: 'occasion-kit',
          name: 'طقم المناسبة',
          nameAr: 'طقم المناسبة',
          nameEn: 'Occasion kit',
          price: 99,
          store: { ios: { oneTime: 'kit' }, android: {} },
        },
      ]);
    });
  });

  describe('checkout', () => {
    const user = { email: 'a@b.c', name: 'A B', isGuest: false };

    it('refuses with PAYMENTS_OFF while the provider is not enabled', async () => {
      await expect(
        svc.checkout('u1', 'PAYMOB', 'pro', 'monthly'),
      ).rejects.toMatchObject({
        status: 403,
        response: { code: 'PAYMENTS_OFF' },
      });
      await expect(
        svc.checkoutDayPass('u1', 'PAYMOB', 'pass-3d'),
      ).rejects.toMatchObject({
        status: 403,
        response: { code: 'PAYMENTS_OFF' },
      });
      expect(
        registry.provider.createSubscriptionCheckout,
      ).not.toHaveBeenCalled();
    });

    it.each(['free', 'gold'])('rejects plan %s', async (plan) => {
      build({ PAYMOB: true });
      await expect(
        svc.checkout('u1', 'PAYMOB', plan, 'monthly'),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'PLAN_NOT_FOUND' },
      });
    });

    it('rejects an unknown pass', async () => {
      build({ PAYMOB: true });
      await expect(
        svc.checkoutDayPass('u1', 'PAYMOB', 'pass-1y'),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'PASS_NOT_FOUND' },
      });
    });

    it('rejects guests and missing users', async () => {
      build({ PAYMOB: true });
      prisma.user.findUnique.mockResolvedValueOnce({ ...user, isGuest: true });
      await expect(
        svc.checkout('u1', 'PAYMOB', 'pro', 'monthly'),
      ).rejects.toMatchObject({
        status: 403,
        response: { code: 'GUEST_RESTRICTED' },
      });
      prisma.user.findUnique.mockResolvedValueOnce(null);
      await expect(
        svc.checkoutDayPass('u1', 'PAYMOB', 'pass-3d'),
      ).rejects.toMatchObject({
        status: 404,
        response: { code: 'USER_NOT_FOUND' },
      });
    });

    it('creates a plan checkout with the return link', async () => {
      build({ PAYMOB: true }, 'https://lamma.example/');
      prisma.user.findUnique.mockResolvedValue(user);
      await expect(
        svc.checkout('u1', 'PAYMOB', 'pro', 'annual'),
      ).resolves.toEqual({
        checkoutUrl: 'https://pay/co-1',
        checkoutId: 'co-1',
      });
      expect(registry.get).toHaveBeenCalledWith('PAYMOB');
      expect(registry.provider.createSubscriptionCheckout).toHaveBeenCalledWith(
        {
          userId: 'u1',
          email: 'a@b.c',
          name: 'A B',
          planSlug: 'pro',
          billing: 'annual',
          redirectUrl: 'https://lamma.example/billing/return',
        },
      );
    });

    it('passes on the number of an account that has one', async () => {
      build({ PAYMOB: true });
      prisma.user.findUnique.mockResolvedValue({
        ...user,
        email: 'x@phone.invalid',
        phone: '+201001234567',
      });
      await svc.checkout('u1', 'PAYMOB', 'pro', 'monthly');
      await svc.checkoutDayPass('u1', 'PAYMOB', 'pass-3d');
      expect(prisma.user.findUnique.mock.calls[0][0].select.phone).toBe(true);
      expect(
        registry.provider.createSubscriptionCheckout.mock.calls[0][0],
      ).toMatchObject({ phone: '+201001234567' });
      expect(
        registry.provider.createDayPassCheckout.mock.calls[0][0],
      ).toMatchObject({ phone: '+201001234567' });
    });

    it('creates a day-pass checkout', async () => {
      build({ PAYMOB: true });
      prisma.user.findUnique.mockResolvedValue(user);
      await expect(
        svc.checkoutDayPass('u1', 'PAYMOB', 'pass-7d'),
      ).resolves.toEqual({
        checkoutUrl: 'https://pay/dp-1',
        checkoutId: 'dp-1',
      });
      expect(registry.provider.createDayPassCheckout).toHaveBeenCalledWith({
        userId: 'u1',
        email: 'a@b.c',
        name: 'A B',
        passSlug: 'pass-7d',
        redirectUrl: 'https://app.example.com/billing/return',
      });
    });
  });

  describe('cancel', () => {
    it('404s without a paid subscription', async () => {
      prisma.subscription.findUnique.mockResolvedValueOnce(null);
      await expect(svc.cancel('u1')).rejects.toMatchObject({
        status: 404,
        response: { code: 'NO_ACTIVE_SUBSCRIPTION' },
      });
      prisma.subscription.findUnique.mockResolvedValueOnce({
        status: 'EXPIRED',
        currentPeriodEnd: new Date(Date.now() + DAY),
      });
      await expect(svc.cancel('u1')).rejects.toMatchObject({ status: 404 });
    });

    it('sends store subscriptions to the store', async () => {
      prisma.subscription.findUnique.mockResolvedValue({
        status: 'ACTIVE',
        provider: 'REVENUECAT',
        currentPeriodEnd: new Date(Date.now() + DAY),
      });
      await expect(svc.cancel('u1')).rejects.toMatchObject({
        status: 400,
        response: { code: 'MANAGE_IN_STORE' },
      });
      expect(prisma.subscription.update).not.toHaveBeenCalled();
    });

    it('cancels and keeps access until the period end', async () => {
      const end = new Date(Date.now() + 3 * DAY);
      prisma.subscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        status: 'ACTIVE',
        provider: 'PAYMOB',
        currentPeriodEnd: end,
      });
      await expect(svc.cancel('u1')).resolves.toEqual({
        status: 'CANCELLED',
        accessUntil: end,
      });
      expect(prisma.subscription.update).toHaveBeenCalledWith({
        where: { userId: 'u1' },
        data: { status: 'CANCELLED', cancelledAt: expect.any(Date) },
      });
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'subscription.cancel' }),
      );
    });
  });

  describe('webhook dispatch', () => {
    const ev = (
      e: Partial<NormalizedSubscriptionEvent>,
    ): NormalizedSubscriptionEvent => ({
      type: 'unhandled',
      provider: 'REVENUECAT',
      raw: {},
      ...e,
    });

    it('ignores unhandled events', async () => {
      await svc.handleProviderWebhook(ev({ type: 'unhandled', userId: 'u1' }));
      expect(prisma.subscription.upsert).not.toHaveBeenCalled();
      expect(prisma.subscription.update).not.toHaveBeenCalled();
    });

    it('activation upserts a plan with the provider period end', async () => {
      const end = new Date(Date.now() + 30 * DAY);
      await svc.handleProviderWebhook(
        ev({
          type: 'subscription_activated',
          userId: 'u1',
          planSlug: 'pro',
          billing: 'annual',
          providerSubscriptionId: 'tx-1',
          currentPeriodEnd: end,
        }),
      );
      const arg = prisma.subscription.upsert.mock.calls[0][0];
      expect(arg.where).toEqual({ userId: 'u1' });
      expect(arg.create).toMatchObject({
        userId: 'u1',
        planSlug: 'pro',
        status: 'ACTIVE',
        provider: 'REVENUECAT',
        providerSubscriptionId: 'tx-1',
        billingCycle: 'ANNUAL',
        currentPeriodEnd: end,
        cancelledAt: null,
      });
      expect(realtime.events('subscription:changed')[0]).toMatchObject({
        to: 'user:u1',
        payload: { planSlug: 'pro', status: 'ACTIVE' },
      });
    });

    it('activation without a provider period end runs one billing cycle', async () => {
      await svc.handleProviderWebhook(
        ev({
          type: 'subscription_activated',
          provider: 'PAYMOB',
          userId: 'u1',
          planSlug: 'pro',
        }),
      );
      const { create } = prisma.subscription.upsert.mock.calls[0][0];
      expect(create.billingCycle).toBe('MONTHLY');
      expect(create.providerSubscriptionId).toMatch(/^paymob-\d+$/);
      const days = (create.currentPeriodEnd.getTime() - Date.now()) / DAY;
      expect(days).toBeGreaterThan(27);
      expect(days).toBeLessThan(32);
    });

    it.each([
      [{ userId: undefined, planSlug: 'pro' }],
      [{ userId: 'u1', planSlug: undefined }],
      [{ userId: 'u1', planSlug: 'gold' }],
    ])(
      'activation without a user or a known plan is dropped (%o)',
      async (e) => {
        await svc.handleProviderWebhook(
          ev({ type: 'subscription_activated', ...e }),
        );
        expect(prisma.subscription.upsert).not.toHaveBeenCalled();
      },
    );

    it('renewal of an unknown subscription activates it', async () => {
      prisma.subscription.findUnique.mockResolvedValue(null);
      await svc.handleProviderWebhook(
        ev({
          type: 'subscription_renewed',
          userId: 'u1',
          planSlug: 'pro',
          providerSubscriptionId: 'tx-1',
        }),
      );
      expect(prisma.subscription.upsert).toHaveBeenCalled();
    });

    it('renewal finds the subscription by provider id, then by user', async () => {
      const end = new Date(Date.now() + 60 * DAY);
      prisma.subscription.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'sub-1',
          userId: 'u1',
          planSlug: 'pro',
          billingCycle: 'ANNUAL',
        });
      await svc.handleProviderWebhook(
        ev({
          type: 'subscription_renewed',
          userId: 'u1',
          providerSubscriptionId: 'tx-1',
          currentPeriodEnd: end,
        }),
      );
      expect(prisma.subscription.findUnique.mock.calls[0][0]).toEqual({
        where: {
          provider_providerSubscriptionId: {
            provider: 'REVENUECAT',
            providerSubscriptionId: 'tx-1',
          },
        },
      });
      expect(prisma.subscription.findUnique.mock.calls[1][0]).toEqual({
        where: { userId: 'u1' },
      });
      expect(prisma.subscription.update).toHaveBeenCalledWith({
        where: { id: 'sub-1' },
        data: expect.objectContaining({
          status: 'ACTIVE',
          currentPeriodEnd: end,
          cancelledAt: null,
        }),
      });
    });

    it('renewal without a period end extends by the stored billing cycle', async () => {
      prisma.subscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        userId: 'u1',
        planSlug: 'pro',
        billingCycle: 'ANNUAL',
      });
      await svc.handleProviderWebhook(
        ev({ type: 'subscription_renewed', userId: 'u1', planSlug: 'pro' }),
      );
      const { data } = prisma.subscription.update.mock.calls[0][0];
      expect(data.planSlug).toBe('pro');
      expect(
        (data.currentPeriodEnd.getTime() - Date.now()) / DAY,
      ).toBeGreaterThan(360);
    });

    it('update changes plan, period and status only when given', async () => {
      prisma.subscription.findUnique.mockResolvedValue({ id: 'sub-1' });
      await svc.handleProviderWebhook(
        ev({ type: 'subscription_updated', userId: 'u1', status: 'active' }),
      );
      expect(prisma.subscription.update.mock.calls[0][0].data).toEqual({
        status: 'ACTIVE',
        cancelledAt: null,
      });
      expect(realtime.events('subscription:changed')).toHaveLength(1);
      const end = new Date(Date.now() + DAY);
      await svc.handleProviderWebhook(
        ev({
          type: 'subscription_updated',
          userId: 'u1',
          planSlug: 'gold',
          currentPeriodEnd: end,
        }),
      );
      expect(prisma.subscription.update.mock.calls[1][0].data).toEqual({
        currentPeriodEnd: end,
      });
    });

    it('update of an unknown subscription is a no-op', async () => {
      prisma.subscription.findUnique.mockResolvedValue(null);
      await svc.handleProviderWebhook(
        ev({ type: 'subscription_updated', userId: 'u1' }),
      );
      expect(prisma.subscription.update).not.toHaveBeenCalled();
    });

    it.each([
      ['subscription_payment_failed', 'PAST_DUE'],
      ['subscription_cancelled', 'CANCELLED'],
      ['subscription_expired', 'EXPIRED'],
    ] as const)('%s sets %s', async (type, status) => {
      prisma.subscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        userId: 'u1',
        planSlug: 'pro',
      });
      await svc.handleProviderWebhook(ev({ type, userId: 'u1' }));
      const { data } = prisma.subscription.update.mock.calls[0][0];
      expect(data.status).toBe(status);
      expect('cancelledAt' in data).toBe(status === 'CANCELLED');
      expect(realtime.events('subscription:changed')[0].payload).toMatchObject({
        status,
      });
    });

    it('a status change for an unknown subscription is a no-op', async () => {
      prisma.subscription.findUnique.mockResolvedValue(null);
      await svc.handleProviderWebhook(
        ev({ type: 'subscription_expired', userId: 'u1' }),
      );
      expect(prisma.subscription.update).not.toHaveBeenCalled();
    });

    it('a day pass grants its days', async () => {
      prisma.subscription.findUnique.mockResolvedValue(null);
      await svc.handleProviderWebhook(
        ev({
          type: 'daypass_paid',
          provider: 'PAYMOB',
          userId: 'u1',
          passSlug: 'pass-7d',
          providerOrderId: '777',
        }),
      );
      const { create } = prisma.subscription.upsert.mock.calls[0][0];
      expect(create).toMatchObject({
        planSlug: 'pro',
        provider: 'PAYMOB',
        providerSubscriptionId: 'daypass-777',
        billingCycle: 'DAYS',
      });
      const days = (create.currentPeriodEnd.getTime() - Date.now()) / DAY;
      expect(days).toBeCloseTo(7, 2);
    });

    it.each([
      [{ userId: undefined, passSlug: 'pass-3d' }],
      [{ userId: 'u1', passSlug: 'pass-1y' }],
    ])('a day pass without a user or known pass is dropped (%o)', async (e) => {
      await svc.handleProviderWebhook(
        ev({ type: 'daypass_paid', providerOrderId: '1', ...e }),
      );
      expect(prisma.subscription.upsert).not.toHaveBeenCalled();
    });

    it('a replayed day-pass webhook grants once', async () => {
      prisma.subscription.findUnique.mockResolvedValue(null);
      prisma.processedPaymentEvent.create
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(dupError());
      const event = ev({
        type: 'daypass_paid',
        provider: 'PAYMOB',
        userId: 'u1',
        passSlug: 'pass-3d',
        providerOrderId: '777',
      });
      await svc.handleProviderWebhook(event);
      await svc.handleProviderWebhook(event);
      expect(prisma.subscription.upsert).toHaveBeenCalledTimes(1);
      expect(prisma.processedPaymentEvent.create).toHaveBeenCalledWith({
        data: { provider: 'PAYMOB', eventKey: 'order-777' },
      });
    });

    it('a replayed one-time plan purchase activates once', async () => {
      prisma.processedPaymentEvent.create
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(dupError());
      const event = ev({
        type: 'subscription_activated',
        provider: 'PAYMOB',
        userId: 'u1',
        planSlug: 'pro',
        providerOrderId: '901',
      });
      await svc.handleProviderWebhook(event);
      await svc.handleProviderWebhook(event);
      expect(prisma.subscription.upsert).toHaveBeenCalledTimes(1);
    });

    it('releases the claim when the grant fails so a provider retry can apply it', async () => {
      prisma.subscription.findUnique.mockResolvedValue(null);
      prisma.subscription.upsert.mockRejectedValueOnce(new Error('db down'));
      const event = ev({
        type: 'daypass_paid',
        provider: 'PAYMOB',
        userId: 'u1',
        passSlug: 'pass-3d',
        providerOrderId: '778',
      });
      await expect(svc.handleProviderWebhook(event)).rejects.toThrow('db down');
      expect(prisma.processedPaymentEvent.delete).toHaveBeenCalledWith({
        where: {
          provider_eventKey: { provider: 'PAYMOB', eventKey: 'order-778' },
        },
      });
    });

    it('rethrows claim errors other than a duplicate', async () => {
      prisma.processedPaymentEvent.create.mockRejectedValueOnce(
        new Error('connection lost'),
      );
      await expect(
        svc.handleProviderWebhook(
          ev({
            type: 'daypass_paid',
            userId: 'u1',
            passSlug: 'pass-3d',
            providerOrderId: 'tx-9',
          }),
        ),
      ).rejects.toThrow('connection lost');
      expect(prisma.subscription.upsert).not.toHaveBeenCalled();
    });

    it('renewing events are not claimed (their period comes from the provider)', async () => {
      prisma.subscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        userId: 'u1',
        planSlug: 'pro',
        billingCycle: 'MONTHLY',
      });
      await svc.handleProviderWebhook(
        ev({ type: 'subscription_renewed', userId: 'u1' }),
      );
      expect(prisma.processedPaymentEvent.create).not.toHaveBeenCalled();
    });
  });

  describe('payment events: once each, and all of them logged', () => {
    const ev = (
      e: Partial<NormalizedSubscriptionEvent>,
    ): NormalizedSubscriptionEvent => ({
      type: 'unhandled',
      provider: 'REVENUECAT',
      raw: { event: { id: 'e-1' } },
      ...e,
    });
    const activation = (over: Partial<NormalizedSubscriptionEvent> = {}) =>
      ev({
        type: 'subscription_activated',
        userId: 'u1',
        planSlug: 'pro',
        providerSubscriptionId: 'tx-1',
        eventId: 'e-1',
        rawType: 'INITIAL_PURCHASE',
        productId: 'pro_monthly',
        environment: 'SANDBOX',
        price: 79,
        currency: 'EGP',
        ...over,
      });

    it('claims an event by its id, so a provider retry changes nothing', async () => {
      prisma.processedPaymentEvent.create
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(dupError());
      expect(await svc.handleProviderWebhook(activation())).toBe('applied');
      expect(await svc.handleProviderWebhook(activation())).toBe('duplicate');
      expect(prisma.processedPaymentEvent.create).toHaveBeenCalledWith({
        data: { provider: 'REVENUECAT', eventKey: 'evt-e-1' },
      });
      expect(prisma.subscription.upsert).toHaveBeenCalledTimes(1);
      expect(logged().map((l) => l.outcome)).toEqual(['applied', 'duplicate']);
    });

    it('logs what arrived: who, what, where it was bought and for how much', async () => {
      await svc.handleProviderWebhook(activation());
      expect(logged()[0]).toEqual({
        provider: 'REVENUECAT',
        eventId: 'e-1',
        rawType: 'INITIAL_PURCHASE',
        type: 'subscription_activated',
        userId: 'u1',
        productId: 'pro_monthly',
        environment: 'SANDBOX',
        price: 79,
        currency: 'EGP',
        outcome: 'applied',
        payload: { event: { id: 'e-1' } },
      });
    });

    it('a purchase is claimed by its order too, so it is never granted as two events', async () => {
      prisma.subscription.findUnique.mockResolvedValue(null);
      await svc.handleProviderWebhook(
        ev({
          type: 'daypass_paid',
          userId: 'u1',
          passSlug: 'pass-3d',
          providerOrderId: 'tx-9',
          eventId: 'e-9',
        }),
      );
      expect(
        prisma.processedPaymentEvent.create.mock.calls.map(
          (c: [{ data: { eventKey: string } }]) => c[0].data.eventKey,
        ),
      ).toEqual(['evt-e-9', 'order-tx-9']);
    });

    it('releases the event claim when the order was already applied', async () => {
      prisma.processedPaymentEvent.create
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(dupError());
      const outcome = await svc.handleProviderWebhook(
        ev({
          type: 'daypass_paid',
          userId: 'u1',
          passSlug: 'pass-3d',
          providerOrderId: 'tx-9',
          eventId: 'e-10',
        }),
      );
      expect(outcome).toBe('duplicate');
      expect(prisma.processedPaymentEvent.delete).toHaveBeenCalledWith({
        where: {
          provider_eventKey: { provider: 'REVENUECAT', eventKey: 'evt-e-10' },
        },
      });
      expect(prisma.subscription.upsert).not.toHaveBeenCalled();
    });

    it.each([
      [
        'a user this database has never had',
        { userId: 'ghost' },
        'skipped:unknown_user',
      ],
      ['no user at all', { userId: undefined }, 'skipped:unknown_user'],
      [
        'a product no plan is configured for',
        { planSlug: undefined, productId: 'pro_weekly' },
        'skipped:unknown_product',
      ],
    ])(
      'an activation for %s is skipped, logged, and can be applied later',
      async (_label, over, outcome) => {
        prisma.user.findUnique.mockImplementation(
          ({ where }: { where: { id: string } }) =>
            Promise.resolve(where.id === 'u1' ? { id: 'u1' } : null),
        );
        expect(await svc.handleProviderWebhook(activation(over))).toBe(outcome);
        expect(prisma.subscription.upsert).not.toHaveBeenCalled();
        expect(logged()[0]).toMatchObject({ outcome, eventId: 'e-1' });
        // The claim is given back: a resend once the cause is fixed applies.
        expect(prisma.processedPaymentEvent.delete).toHaveBeenCalledWith({
          where: {
            provider_eventKey: { provider: 'REVENUECAT', eventKey: 'evt-e-1' },
          },
        });
      },
    );

    it('a day pass for an unknown user is skipped, never a database error', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      const outcome = await svc.handleProviderWebhook(
        ev({
          type: 'daypass_paid',
          userId: 'ghost',
          passSlug: 'pass-3d',
          providerOrderId: 'tx-1',
        }),
      );
      expect(outcome).toBe('skipped:unknown_user');
      expect(prisma.subscription.upsert).not.toHaveBeenCalled();
    });

    it('logs an ignored event and a failed one, and a failure still reaches the provider', async () => {
      expect(await svc.handleProviderWebhook(ev({ rawType: 'TEST' }))).toBe(
        'ignored',
      );
      prisma.subscription.upsert.mockRejectedValueOnce(new Error('db down'));
      await expect(svc.handleProviderWebhook(activation())).rejects.toThrow(
        'db down',
      );
      expect(logged().map((l) => l.outcome)).toEqual([
        'ignored',
        'failed:db down',
      ]);
    });

    it('a log that cannot be written never fails the event', async () => {
      prisma.paymentEventLog.create.mockRejectedValue(new Error('disk full'));
      expect(await svc.handleProviderWebhook(activation())).toBe('applied');
    });
  });

  describe('a store subscription belongs to one account', () => {
    const ev = (
      e: Partial<NormalizedSubscriptionEvent>,
    ): NormalizedSubscriptionEvent => ({
      type: 'unhandled',
      provider: 'REVENUECAT',
      raw: {},
      ...e,
    });
    const future = (days: number) => new Date(Date.now() + days * DAY);
    const storeRow = (over: Record<string, unknown> = {}) => ({
      id: 'sub-a',
      userId: 'a',
      planSlug: 'pro',
      status: 'ACTIVE',
      provider: 'REVENUECAT',
      providerSubscriptionId: 'tx-1',
      providerCustomerId: null,
      providerOrderId: null,
      billingCycle: 'MONTHLY',
      currentPeriodStart: new Date(),
      currentPeriodEnd: future(20),
      cancelledAt: null,
      passUntil: null,
      ...over,
    });
    /** Rows by `userId` and by store id, as two accounts would have them; a write changes the row. */
    const rows = (list: Array<ReturnType<typeof storeRow>>) => {
      prisma.subscription.findUnique.mockImplementation(
        ({ where }: { where: Record<string, any> }) =>
          Promise.resolve(
            list.find((r) =>
              where.userId
                ? r.userId === where.userId
                : r.providerSubscriptionId ===
                  where.provider_providerSubscriptionId?.providerSubscriptionId,
            ) ?? null,
          ),
      );
      prisma.subscription.update.mockImplementation(
        ({ where, data }: { where: { id: string }; data: object }) =>
          Promise.resolve(
            Object.assign(
              list.find((r) => r.id === where.id)!,
              data,
            ),
          ),
      );
    };
    beforeEach(() =>
      prisma.user.findUnique.mockImplementation(
        ({ where }: { where: { id: string } }) =>
          Promise.resolve({ id: where.id }),
      ),
    );

    it('a purchase under a second account takes the subscription from the first', async () => {
      rows([storeRow()]);
      await svc.handleProviderWebhook(
        ev({
          type: 'subscription_activated',
          userId: 'b',
          planSlug: 'pro',
          providerSubscriptionId: 'tx-1',
        }),
      );
      const released = prisma.subscription.update.mock.calls[0][0];
      expect(released.where).toEqual({ id: 'sub-a' });
      expect(released.data.status).toBe('EXPIRED');
      expect(released.data.providerSubscriptionId).toMatch(/^tx-1#moved-\d+$/);
      expect(prisma.subscription.upsert.mock.calls[0][0].create).toMatchObject({
        userId: 'b',
        providerSubscriptionId: 'tx-1',
        status: 'ACTIVE',
      });
    });

    it('a renewal that names another account moves the subscription there', async () => {
      rows([storeRow()]);
      await svc.handleProviderWebhook(
        ev({
          type: 'subscription_renewed',
          userId: 'b',
          planSlug: 'pro',
          providerSubscriptionId: 'tx-1',
          currentPeriodEnd: future(30),
        }),
      );
      expect(prisma.subscription.update.mock.calls[0][0].data.status).toBe(
        'EXPIRED',
      );
      expect(prisma.subscription.upsert.mock.calls[0][0].create).toMatchObject({
        userId: 'b',
        currentPeriodEnd: expect.any(Date),
      });
    });

    it('a transfer moves the live subscription to the account that holds it now', async () => {
      const end = future(12);
      rows([storeRow({ currentPeriodEnd: end, billingCycle: 'ANNUAL' })]);
      prisma.user.findMany.mockResolvedValue([{ id: 'b' }]);
      const outcome = await svc.handleProviderWebhook(
        ev({
          type: 'subscription_transferred',
          transferredFrom: ['a'],
          transferredTo: ['b'],
        }),
      );
      expect(outcome).toBe('applied');
      expect(prisma.subscription.update.mock.calls[0][0]).toMatchObject({
        where: { id: 'sub-a' },
        data: { status: 'EXPIRED' },
      });
      expect(prisma.subscription.upsert.mock.calls[0][0].create).toMatchObject({
        userId: 'b',
        planSlug: 'pro',
        providerSubscriptionId: 'tx-1',
        billingCycle: 'ANNUAL',
        currentPeriodEnd: end,
      });
      expect(realtime.events('subscription:changed').map((e) => e.to)).toEqual([
        'user:a',
        'user:b',
      ]);
      expect(logged()[0]).toMatchObject({
        type: 'subscription_transferred',
        userId: 'b',
        outcome: 'applied',
      });
    });

    it('a transfer to an account this server does not know still ends it for the one that lost it', async () => {
      rows([storeRow()]);
      prisma.user.findMany.mockResolvedValue([]);
      const outcome = await svc.handleProviderWebhook(
        ev({
          type: 'subscription_transferred',
          transferredFrom: ['a'],
          transferredTo: ['ghost'],
        }),
      );
      expect(outcome).toBe('applied');
      expect(prisma.subscription.update).toHaveBeenCalledTimes(1);
      expect(prisma.subscription.upsert).not.toHaveBeenCalled();
    });

    it.each([
      ['a pass', { billingCycle: 'DAYS' }],
      ['a web purchase', { provider: 'PAYMOB' }],
    ])(
      'a transfer never touches %s: its days were spent by who bought them',
      async (_l, over) => {
        rows([storeRow(over)]);
        prisma.user.findMany.mockResolvedValue([{ id: 'b' }]);
        const outcome = await svc.handleProviderWebhook(
          ev({
            type: 'subscription_transferred',
            transferredFrom: ['a'],
            transferredTo: ['b'],
          }),
        );
        expect(outcome).toBe('skipped:no_subscription');
        expect(prisma.subscription.update).not.toHaveBeenCalled();
        expect(prisma.subscription.upsert).not.toHaveBeenCalled();
      },
    );

    it('an ended subscription is released but gives the new account nothing', async () => {
      rows([storeRow({ status: 'EXPIRED', currentPeriodEnd: future(-3) })]);
      prisma.user.findMany.mockResolvedValue([{ id: 'b' }]);
      await svc.handleProviderWebhook(
        ev({
          type: 'subscription_transferred',
          transferredFrom: ['a'],
          transferredTo: ['b'],
        }),
      );
      expect(prisma.subscription.upsert).not.toHaveBeenCalled();
    });

    it('subscribing while a pass is running keeps the days the pass still had', async () => {
      const pass = future(6);
      rows([
        storeRow({
          id: 'sub-b',
          userId: 'b',
          provider: 'PAYMOB',
          providerSubscriptionId: 'daypass-1',
          billingCycle: 'DAYS',
          currentPeriodEnd: pass,
        }),
      ]);
      await svc.handleProviderWebhook(
        ev({
          type: 'subscription_activated',
          userId: 'b',
          planSlug: 'pro',
          providerSubscriptionId: 'tx-2',
          currentPeriodEnd: future(30),
        }),
      );
      const { update } = prisma.subscription.upsert.mock.calls[0][0];
      expect(update).toMatchObject({
        billingCycle: 'MONTHLY',
        providerSubscriptionId: 'tx-2',
        passUntil: pass,
      });
    });

    it('a renewal keeps the pass days held beside the subscription', async () => {
      rows([storeRow({ passUntil: future(50) })]);
      await svc.handleProviderWebhook(
        ev({
          type: 'subscription_renewed',
          userId: 'a',
          providerSubscriptionId: 'tx-1',
          currentPeriodEnd: future(31),
        }),
      );
      expect(
        prisma.subscription.update.mock.calls[0][0].data,
      ).not.toHaveProperty('passUntil');
    });
  });

  describe('a refunded pass gives its days back', () => {
    const refund = (over: Partial<NormalizedSubscriptionEvent> = {}) =>
      svc.handleProviderWebhook({
        type: 'daypass_refunded',
        provider: 'REVENUECAT',
        raw: {},
        userId: 'u1',
        passSlug: 'pass-3d',
        providerOrderId: 'tx-7',
        ...over,
      });
    const future = (days: number) => new Date(Date.now() + days * DAY);

    it('takes the days off a running pass', async () => {
      const end = future(5);
      prisma.subscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        status: 'ACTIVE',
        billingCycle: 'DAYS',
        currentPeriodEnd: end,
        passUntil: null,
      });
      expect(await refund()).toBe('applied');
      expect(prisma.subscription.update.mock.calls[0][0].data).toEqual({
        currentPeriodEnd: new Date(end.getTime() - 3 * DAY),
      });
      expect(prisma.processedPaymentEvent.create).toHaveBeenCalledWith({
        data: { provider: 'REVENUECAT', eventKey: 'refund-tx-7' },
      });
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'subscription.pass_refunded' }),
      );
    });

    it('ends the pass when nothing is left', async () => {
      prisma.subscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        status: 'ACTIVE',
        billingCycle: 'DAYS',
        currentPeriodEnd: future(2),
        passUntil: null,
      });
      await refund();
      const { data } = prisma.subscription.update.mock.calls[0][0];
      expect(data.status).toBe('EXPIRED');
      expect(
        Math.abs(data.currentPeriodEnd.getTime() - Date.now()),
      ).toBeLessThan(1000);
    });

    it('takes them off the days held beside a store subscription, never off the subscription', async () => {
      const pass = future(10);
      prisma.subscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        status: 'ACTIVE',
        billingCycle: 'MONTHLY',
        currentPeriodEnd: future(20),
        passUntil: pass,
      });
      await refund();
      expect(prisma.subscription.update.mock.calls[0][0].data).toEqual({
        passUntil: new Date(pass.getTime() - 3 * DAY),
      });
    });

    it.each([
      ['no row', null, 'skipped:no_subscription'],
      [
        'a subscription with no pass days',
        {
          id: 'sub-1',
          status: 'ACTIVE',
          billingCycle: 'MONTHLY',
          currentPeriodEnd: new Date(Date.now() + DAY),
          passUntil: null,
        },
        'skipped:no_pass_days',
      ],
    ])('with %s there is nothing to take', async (_l, row, outcome) => {
      prisma.subscription.findUnique.mockResolvedValue(row);
      expect(await refund()).toBe(outcome);
      expect(prisma.subscription.update).not.toHaveBeenCalled();
    });

    it('an unknown pass or user is skipped', async () => {
      expect(await refund({ passSlug: 'pass-1y' })).toBe(
        'skipped:unknown_product',
      );
      expect(await refund({ userId: undefined })).toBe('skipped:unknown_user');
    });
  });

  describe("sync: the store's own record", () => {
    const future = (days: number) => new Date(Date.now() + days * DAY);
    const held = (over: Record<string, unknown> = {}) => ({
      productId: 'pro_monthly',
      expiresAt: future(20),
      graceUntil: null,
      unsubscribedAt: null,
      billingIssueAt: null,
      refundedAt: null,
      storeTransactionId: 'store-tx',
      sandbox: false,
      ...over,
    });
    beforeEach(() =>
      entitlements.limitsFor.mockResolvedValue({
        planSlug: 'pro',
        capabilities: {},
        subscription: null,
      }),
    );

    it('answers as me and writes nothing when the store cannot be read', async () => {
      store.subscriptions.mockResolvedValue(null);
      expect(await svc.sync('u1')).toMatchObject({ planSlug: 'pro' });
      expect(prisma.subscription.upsert).not.toHaveBeenCalled();
      expect(prisma.paymentEventLog.create).not.toHaveBeenCalled();
    });

    it('writes the live subscription the store holds: a purchase whose webhook is late', async () => {
      const end = future(20);
      store.subscriptions.mockResolvedValue([
        held({ productId: 'pro_annual', expiresAt: end, sandbox: true }),
        held({ productId: 'pass_3d' }),
        held({ productId: 'something_else' }),
      ]);
      prisma.subscription.findUnique.mockResolvedValue(null);
      await svc.sync('u1');
      expect(prisma.subscription.upsert.mock.calls[0][0].create).toMatchObject({
        userId: 'u1',
        planSlug: 'pro',
        status: 'ACTIVE',
        provider: 'REVENUECAT',
        providerSubscriptionId: 'store-tx',
        billingCycle: 'ANNUAL',
        currentPeriodEnd: end,
        cancelledAt: null,
      });
      expect(realtime.events('subscription:changed')).toHaveLength(1);
      expect(logged()[0]).toMatchObject({
        type: 'store_sync',
        userId: 'u1',
        environment: 'SANDBOX',
        outcome: 'applied',
      });
    });

    it.each([
      ['auto-renew off', { unsubscribedAt: new Date() }, 'CANCELLED'],
      [
        'a failed payment in its grace period',
        { billingIssueAt: new Date() },
        'PAST_DUE',
      ],
    ])('reads %s as %s', async (_l, over, status) => {
      const grace = future(3);
      store.subscriptions.mockResolvedValue([
        held({ ...over, expiresAt: future(-1), graceUntil: grace }),
      ]);
      prisma.subscription.findUnique.mockResolvedValue(null);
      await svc.sync('u1');
      const { create } = prisma.subscription.upsert.mock.calls[0][0];
      expect(create.status).toBe(status);
      expect(create.currentPeriodEnd).toEqual(grace);
      expect(create.cancelledAt === null).toBe(status !== 'CANCELLED');
    });

    it('keeps the id the webhooks know the subscription by', async () => {
      store.subscriptions.mockResolvedValue([held()]);
      prisma.subscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        userId: 'u1',
        provider: 'REVENUECAT',
        billingCycle: 'MONTHLY',
        status: 'ACTIVE',
        providerSubscriptionId: 'original-tx',
        currentPeriodStart: new Date(0),
        currentPeriodEnd: future(1),
        passUntil: null,
      });
      await svc.sync('u1');
      expect(prisma.subscription.upsert.mock.calls[0][0].update).toMatchObject({
        providerSubscriptionId: 'original-tx',
        currentPeriodStart: new Date(0),
      });
    });

    it('ends a subscription only when the store shows it ended', async () => {
      const row = {
        id: 'sub-1',
        userId: 'u1',
        provider: 'REVENUECAT',
        billingCycle: 'MONTHLY',
        status: 'ACTIVE',
        providerSubscriptionId: 'tx',
        currentPeriodEnd: future(-1),
        passUntil: null,
      };
      prisma.subscription.findUnique.mockResolvedValue(row);
      store.subscriptions.mockResolvedValue([
        held({ expiresAt: future(-1) }),
        held({ productId: 'pro_annual', refundedAt: new Date() }),
      ]);
      await svc.sync('u1');
      expect(prisma.subscription.update).toHaveBeenCalledWith({
        where: { id: 'sub-1' },
        data: { status: 'EXPIRED' },
      });
      expect(logged()[0].outcome).toBe('applied');
    });

    it.each([
      [
        'a customer the store does not know',
        [],
        { provider: 'REVENUECAT', billingCycle: 'MONTHLY' },
      ],
      [
        'a pass row',
        [{ productId: 'pro_monthly', expired: true }],
        { provider: 'REVENUECAT', billingCycle: 'DAYS' },
      ],
      [
        'a web purchase',
        [{ productId: 'pro_monthly', expired: true }],
        { provider: 'PAYMOB', billingCycle: 'MONTHLY' },
      ],
    ])('changes nothing for %s', async (_l, list, over) => {
      prisma.subscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        userId: 'u1',
        status: 'ACTIVE',
        currentPeriodEnd: future(5),
        passUntil: null,
        ...over,
      });
      store.subscriptions.mockResolvedValue(
        list.map((l) =>
          held({ productId: l.productId, expiresAt: future(-1) }),
        ),
      );
      await svc.sync('u1');
      expect(prisma.subscription.update).not.toHaveBeenCalled();
      expect(prisma.subscription.upsert).not.toHaveBeenCalled();
      expect(logged()[0].outcome).toBe('ignored');
    });
  });

  describe('admin: preview and the event log', () => {
    it('turns the payments preview on for one account, and records who did', async () => {
      prisma.user.update.mockResolvedValue({ id: 'u1', paymentsPreview: true });
      expect(await svc.setPaymentsPreview('admin', 'u1', true)).toEqual({
        id: 'u1',
        paymentsPreview: true,
      });
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { paymentsPreview: true },
        select: { id: true, paymentsPreview: true },
      });
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'admin',
          action: 'billing.payments_preview',
          resourceId: 'u1',
          metadata: { enabled: true },
        }),
      );
    });

    it('404s for an unknown user and passes other errors on', async () => {
      prisma.user.update.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('missing', {
          code: 'P2025',
          clientVersion: 'test',
        }),
      );
      await expect(
        svc.setPaymentsPreview('admin', 'nope', true),
      ).rejects.toMatchObject({ response: { code: 'USER_NOT_FOUND' } });
      prisma.user.update.mockRejectedValueOnce(new Error('db down'));
      await expect(svc.setPaymentsPreview('admin', 'u1', true)).rejects.toThrow(
        'db down',
      );
    });

    it('pages payment events newest first, for one user or for everyone', async () => {
      prisma.paymentEventLog.findMany.mockResolvedValue([]);
      prisma.paymentEventLog.count.mockResolvedValue(21);
      await expect(
        svc.paymentEvents({ userId: 'u1', page: 1, pageSize: 20 }),
      ).resolves.toEqual({ items: [], total: 21, page: 1, pageSize: 20 });
      await svc.paymentEvents();
      const orderBy = [{ createdAt: 'desc' }, { id: 'asc' }];
      expect(
        prisma.paymentEventLog.findMany.mock.calls.map((c: [unknown]) => c[0]),
      ).toEqual([
        { where: { userId: 'u1' }, orderBy, skip: 20, take: 20 },
        { where: {}, orderBy, skip: 0, take: 50 },
      ]);
      expect(prisma.paymentEventLog.count).toHaveBeenCalledWith({
        where: { userId: 'u1' },
      });
    });
  });

  describe('grantProDays', () => {
    const endOf = () =>
      prisma.subscription.upsert.mock.calls[0][0].create
        .currentPeriodEnd as Date;

    it('starts from now without a subscription', async () => {
      prisma.subscription.findUnique.mockResolvedValue(null);
      const sub = await svc.grantProDays('u1', 7, 'admin-a-1');
      expect(sub).toMatchObject({ planSlug: 'pro', provider: 'MANUAL' });
      expect((endOf().getTime() - Date.now()) / DAY).toBeCloseTo(7, 2);
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'subscription.grant_days',
          metadata: { days: 7, ref: 'admin-a-1' },
        }),
      );
      expect(realtime.events('subscription:changed')[0].payload).toMatchObject({
        planSlug: 'pro',
        status: 'ACTIVE',
        until: endOf(),
      });
    });

    it('stacks on a paid period that has not ended', async () => {
      const current = new Date(Date.now() + 3 * DAY);
      prisma.subscription.findUnique.mockResolvedValue({
        status: 'ACTIVE',
        provider: 'PAYMOB',
        currentPeriodEnd: current,
      });
      await svc.grantProDays('u1', 7, 'r');
      expect(endOf().getTime()).toBe(current.getTime() + 7 * DAY);
      const { update } = prisma.subscription.upsert.mock.calls[0][0];
      expect(update).toMatchObject({
        billingCycle: 'DAYS',
        provider: 'MANUAL',
      });
    });

    it('stacks on a cancelled period still in grace', async () => {
      const current = new Date(Date.now() + 2 * DAY);
      prisma.subscription.findUnique.mockResolvedValue({
        status: 'CANCELLED',
        provider: 'PAYMOB',
        currentPeriodEnd: current,
      });
      await svc.grantProDays('u1', 3, 'r');
      expect(endOf().getTime()).toBe(current.getTime() + 3 * DAY);
      expect(prisma.subscription.upsert.mock.calls[0][0].update).toMatchObject({
        status: 'ACTIVE',
        cancelledAt: null,
      });
    });

    it('never stacks on an ended period', async () => {
      prisma.subscription.findUnique.mockResolvedValue({
        status: 'EXPIRED',
        provider: 'PAYMOB',
        currentPeriodEnd: new Date(Date.now() - 10 * DAY),
      });
      await svc.grantProDays('u1', 3, 'r');
      expect((endOf().getTime() - Date.now()) / DAY).toBeCloseTo(3, 2);
    });

    it('starts from now when an ACTIVE row has a period end in the past', async () => {
      prisma.subscription.findUnique.mockResolvedValue({
        status: 'ACTIVE',
        provider: 'PAYMOB',
        currentPeriodEnd: new Date(Date.now() - DAY),
      });
      await svc.grantProDays('u1', 3, 'r');
      expect((endOf().getTime() - Date.now()) / DAY).toBeCloseTo(3, 2);
    });

    it('keeps the days beside an active store subscription, whose renewals rewrite the period', async () => {
      const current = new Date(Date.now() + 20 * DAY);
      prisma.subscription.findUnique.mockResolvedValue({
        status: 'ACTIVE',
        provider: 'REVENUECAT',
        billingCycle: 'MONTHLY',
        currentPeriodEnd: current,
        passUntil: null,
      });
      await svc.grantProDays('u1', 5, 'r');
      const { update } = prisma.subscription.upsert.mock.calls[0][0];
      expect(update).toEqual({
        passUntil: new Date(current.getTime() + 5 * DAY),
      });
    });

    it('stacks on pass days already held beside a store subscription', async () => {
      const pass = new Date(Date.now() + 40 * DAY);
      prisma.subscription.findUnique.mockResolvedValue({
        status: 'ACTIVE',
        provider: 'REVENUECAT',
        billingCycle: 'ANNUAL',
        currentPeriodEnd: new Date(Date.now() + 20 * DAY),
        passUntil: pass,
      });
      await svc.grantProDays('u1', 3, 'r');
      expect(prisma.subscription.upsert.mock.calls[0][0].update).toEqual({
        passUntil: new Date(pass.getTime() + 3 * DAY),
      });
    });

    it('a pass bought from the store is a pass row, not a store subscription', async () => {
      const current = new Date(Date.now() + 2 * DAY);
      prisma.subscription.findUnique.mockResolvedValue({
        status: 'ACTIVE',
        provider: 'REVENUECAT',
        billingCycle: 'DAYS',
        currentPeriodEnd: current,
        passUntil: null,
      });
      await svc.grantProDays('u1', 3, 'r', 'REVENUECAT');
      expect(prisma.subscription.upsert.mock.calls[0][0].update).toMatchObject({
        billingCycle: 'DAYS',
        currentPeriodEnd: new Date(current.getTime() + 3 * DAY),
        passUntil: null,
      });
    });

    it('a pass that has ended grants nothing to stack on, even before the cron marks it', async () => {
      prisma.subscription.findUnique.mockResolvedValue({
        status: 'ACTIVE',
        provider: 'PAYMOB',
        billingCycle: 'DAYS',
        currentPeriodEnd: new Date(Date.now() - 3600_000),
        passUntil: null,
      });
      await svc.grantProDays('u1', 3, 'r');
      expect((endOf().getTime() - Date.now()) / DAY).toBeCloseTo(3, 2);
    });

    it('records why an admin granted the days', async () => {
      prisma.subscription.findUnique.mockResolvedValue(null);
      await svc.adminGrantDays('admin', 'u1', 30, 'early player');
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            days: 30,
            reason: 'early player',
          }),
        }),
      );
    });
  });

  describe('adminGrantDays', () => {
    it('404s for an unknown user', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(
        svc.adminGrantDays('admin', 'nope', 7),
      ).rejects.toMatchObject({
        status: 404,
        response: { code: 'USER_NOT_FOUND' },
      });
      expect(prisma.subscription.upsert).not.toHaveBeenCalled();
    });

    it('grants with an admin reference', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'u1' });
      prisma.subscription.findUnique.mockResolvedValue(null);
      await svc.adminGrantDays('admin', 'u1', 7);
      expect(
        prisma.subscription.upsert.mock.calls[0][0].create
          .providerSubscriptionId,
      ).toMatch(/^admin-admin-\d+$/);
    });
  });

  describe('reconcile', () => {
    afterEach(() => jest.restoreAllMocks());

    const locked = () =>
      ((prisma as any).withAdvisoryLock = jest.fn(
        (_a: number, _b: number, fn: () => Promise<void>) =>
          fn().then(() => true),
      ));

    it('expires a pass that ended and periods that ended six hours ago, under the cron lock, and tells each user', async () => {
      const now = Date.now();
      jest.spyOn(Date, 'now').mockReturnValue(now);
      locked();
      prisma.subscription.findMany.mockResolvedValue([
        { id: 's1', userId: 'u1', planSlug: 'pro', status: 'ACTIVE' },
        {
          id: 's2',
          userId: 'u2',
          planSlug: 'pro',
          status: 'CANCELLED',
          passUntil: new Date(Date.now() + DAY),
        },
      ]);
      await svc.reconcile();
      expect((prisma as any).withAdvisoryLock).toHaveBeenCalledWith(
        71,
        7,
        expect.any(Function),
      );
      const { where } = prisma.subscription.findMany.mock.calls[0][0];
      expect(where.status).toEqual({ in: ['ACTIVE', 'CANCELLED', 'PAST_DUE'] });
      const [late, pass] = where.OR;
      const cutoff = late.currentPeriodEnd.lt.getTime();
      expect(cutoff).toBe(now - 6 * 3600 * 1000);
      expect(pass.billingCycle).toBe('DAYS');
      expect(pass.currentPeriodEnd.lt.getTime()).toBe(now);
      expect(prisma.subscription.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['s1', 's2'] } },
        data: { status: 'EXPIRED' },
      });
      const told = realtime.events('subscription:changed');
      expect(told.map((e) => e.to)).toEqual(['user:u1', 'user:u2']);
      expect(told[0].payload).toMatchObject({ status: 'EXPIRED' });
      // Pass days held beside the ended subscription still grant access.
      expect(told[1].payload.until).toBeInstanceOf(Date);
    });

    it('writes nothing when nothing is due', async () => {
      locked();
      prisma.subscription.findMany.mockResolvedValue([]);
      await svc.reconcile();
      expect(prisma.subscription.updateMany).not.toHaveBeenCalled();
    });

    it('does nothing when another instance holds the lock', async () => {
      (prisma as any).withAdvisoryLock = jest.fn().mockResolvedValue(false);
      await svc.reconcile();
      expect(prisma.subscription.findMany).not.toHaveBeenCalled();
      expect(prisma.subscription.updateMany).not.toHaveBeenCalled();
    });
  });
});
