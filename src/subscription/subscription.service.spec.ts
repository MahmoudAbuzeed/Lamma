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
  let svc: SubscriptionService;

  const build = (enabled: Record<string, boolean> = {}, linkBase?: string) => {
    prisma = makePrisma();
    registry = makeRegistry(enabled);
    entitlements = makeEntitlements();
    audit = makeAudit();
    realtime = makeRealtime();
    prisma.subscription.upsert.mockImplementation(
      ({ create }: { create: Record<string, unknown> }) =>
        Promise.resolve({ id: 'sub-1', ...create }),
    );
    svc = new SubscriptionService(
      prisma as any,
      registry as any,
      entitlements as any,
      audit as any,
      realtime as any,
      makeConfig({ APP_LINK_BASE: linkBase }) as any,
    );
  };

  beforeEach(() => build());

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
      expect(ar.dayPasses[0].name).toBe('تذكرة ٣ أيام');
      const en = svc.plans('en');
      expect(en.plans[0]).toMatchObject({ name: 'Free', features: ['f'] });
      expect(en.dayPasses[0]).toMatchObject({
        name: '3-day pass',
        nameEn: '3-day pass',
        days: 3,
      });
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
      });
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

    it('only extends the period of an active store subscription', async () => {
      const current = new Date(Date.now() + 20 * DAY);
      prisma.subscription.findUnique.mockResolvedValue({
        status: 'ACTIVE',
        provider: 'REVENUECAT',
        currentPeriodEnd: current,
      });
      await svc.grantProDays('u1', 5, 'r');
      const { update } = prisma.subscription.upsert.mock.calls[0][0];
      expect(update).toEqual({
        currentPeriodEnd: new Date(current.getTime() + 5 * DAY),
      });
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
    it('expires periods that ended more than six hours ago, under the cron lock', async () => {
      (prisma as any).withAdvisoryLock = jest.fn(
        (_a: number, _b: number, fn: () => Promise<void>) =>
          fn().then(() => true),
      );
      prisma.subscription.updateMany.mockResolvedValue({ count: 2 });
      const before = Date.now();
      await svc.reconcile();
      expect((prisma as any).withAdvisoryLock).toHaveBeenCalledWith(
        71,
        7,
        expect.any(Function),
      );
      const arg = prisma.subscription.updateMany.mock.calls[0][0];
      expect(arg.where.status).toEqual({
        in: ['ACTIVE', 'CANCELLED', 'PAST_DUE'],
      });
      const cutoff = arg.where.currentPeriodEnd.lt.getTime();
      expect(before - cutoff).toBeGreaterThanOrEqual(6 * 3600 * 1000 - 5);
      expect(before - cutoff).toBeLessThan(6 * 3600 * 1000 + 1000);
      expect(arg.data).toEqual({ status: 'EXPIRED' });
    });

    it('does nothing when another instance holds the lock', async () => {
      (prisma as any).withAdvisoryLock = jest.fn().mockResolvedValue(false);
      await svc.reconcile();
      expect(prisma.subscription.updateMany).not.toHaveBeenCalled();
    });
  });
});
