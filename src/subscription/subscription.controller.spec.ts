import {
  AdminBillingController,
  SubscriptionController,
} from './subscription.controller';

function makeProvider(valid = true) {
  return {
    verifyWebhookSignature: jest.fn((..._args: unknown[]) => valid),
    parseWebhookEvent: jest.fn(() => ({
      type: 'daypass_paid',
      provider: 'PAYMOB',
      raw: {},
    })),
  };
}

describe('SubscriptionController', () => {
  const build = (valid = true) => {
    const provider = makeProvider(valid);
    const registry = { get: jest.fn(() => provider) };
    const subscriptions = {
      handleProviderWebhook: jest.fn().mockResolvedValue('applied'),
      sync: jest.fn().mockResolvedValue({ planSlug: 'pro' }),
      checkout: jest.fn().mockResolvedValue({ checkoutUrl: 'u' }),
      checkoutDayPass: jest.fn().mockResolvedValue({ checkoutUrl: 'p' }),
    };
    return {
      provider,
      registry,
      subscriptions,
      ctl: new SubscriptionController(subscriptions as any, registry as any),
    };
  };
  const req = (headers: Record<string, string> = {}, rawBody?: Buffer) =>
    ({ headers, rawBody }) as any;

  describe('webhook', () => {
    it.each(['stripe', 'lemon', 'manual', ''])(
      'rejects unknown provider %p',
      async (name) => {
        const { ctl, subscriptions } = build();
        await expect(
          ctl.webhook(name, req(), { event: {} }),
        ).rejects.toMatchObject({
          status: 400,
          response: {
            code: 'WEBHOOK_PROVIDER_UNKNOWN',
            params: { provider: name },
          },
        });
        expect(subscriptions.handleProviderWebhook).not.toHaveBeenCalled();
      },
    );

    it.each([{}, undefined])('rejects an empty body (%p)', async (body) => {
      const { ctl } = build();
      await expect(
        ctl.webhook('revenuecat', req(), body as any),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'WEBHOOK_EMPTY' },
      });
    });

    it('rejects a bad signature before parsing', async () => {
      const { ctl, provider, subscriptions } = build(false);
      await expect(
        ctl.webhook('paymob', req(), { obj: { id: 1 } }),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'WEBHOOK_SIGNATURE_INVALID' },
      });
      expect(provider.parseWebhookEvent).not.toHaveBeenCalled();
      expect(subscriptions.handleProviderWebhook).not.toHaveBeenCalled();
    });

    it.each([
      ['revenuecat', 'REVENUECAT'],
      ['RevenueCat', 'REVENUECAT'],
      ['apple', 'REVENUECAT'],
      ['google', 'REVENUECAT'],
      ['paymob', 'PAYMOB'],
    ])('routes %s to %s', async (name, id) => {
      const { ctl, registry } = build();
      await ctl.webhook(name, req(), { event: { type: 'TEST' } });
      expect(registry.get).toHaveBeenCalledWith(id);
    });

    it('verifies the raw body and dispatches the parsed event', async () => {
      const { ctl, provider, subscriptions } = build();
      const raw = Buffer.from('{"event":{}}');
      const body = { event: { type: 'X' } };
      await expect(
        ctl.webhook('revenuecat', req({ authorization: 's' }, raw), body),
      ).resolves.toEqual({
        received: true,
        type: 'daypass_paid',
        outcome: 'applied',
      });
      expect(provider.verifyWebhookSignature).toHaveBeenCalledWith(
        raw,
        { authorization: 's' },
        body,
      );
      expect(subscriptions.handleProviderWebhook).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'daypass_paid' }),
      );
    });

    it('falls back to the serialized body without a raw body', async () => {
      const { ctl, provider } = build();
      const body = { event: { type: 'X' } };
      await ctl.webhook('revenuecat', req(), body);
      expect(provider.verifyWebhookSignature.mock.calls[0]).toEqual([
        JSON.stringify(body),
        {},
        body,
      ]);
    });

    it('passes the Paymob ?hmac= query as the signature header', async () => {
      const { ctl, provider } = build();
      await ctl.webhook('paymob', req(), { obj: { id: 1 } }, 'abc123');
      expect(provider.verifyWebhookSignature.mock.calls[0][1]).toEqual({
        'x-paymob-hmac': 'abc123',
      });
    });

    it('ignores ?hmac= for RevenueCat', async () => {
      const { ctl, provider } = build();
      await ctl.webhook('revenuecat', req(), { event: {} }, 'abc123');
      expect(provider.verifyWebhookSignature.mock.calls[0][1]).toEqual({});
    });
  });

  describe('checkout', () => {
    it('routes passes, plans and requires a target', async () => {
      const { ctl, subscriptions } = build();
      await ctl.checkout('u1', { provider: 'PAYMOB', passSlug: 'pass-3d' });
      expect(subscriptions.checkoutDayPass).toHaveBeenCalledWith(
        'u1',
        'PAYMOB',
        'pass-3d',
      );
      await ctl.checkout('u1', { provider: 'PAYMOB', planSlug: 'pro' });
      expect(subscriptions.checkout).toHaveBeenCalledWith(
        'u1',
        'PAYMOB',
        'pro',
        'monthly',
      );
      expect(() => ctl.checkout('u1', { provider: 'PAYMOB' })).toThrow(
        expect.objectContaining({
          response: expect.objectContaining({
            code: 'CHECKOUT_TARGET_REQUIRED',
          }),
        }),
      );
    });
  });
});

describe('SubscriptionController sync', () => {
  it("reads the caller's own subscription from the store", async () => {
    const subscriptions = {
      sync: jest.fn().mockResolvedValue({ planSlug: 'pro' }),
    };
    const ctl = new SubscriptionController(subscriptions as any, {} as any);
    await expect(ctl.sync('u1')).resolves.toEqual({ planSlug: 'pro' });
    expect(subscriptions.sync).toHaveBeenCalledWith('u1');
  });
});

describe('AdminBillingController', () => {
  const build = () => {
    const subscriptions = {
      adminGrantDays: jest.fn().mockResolvedValue({ status: 'ACTIVE' }),
      setPaymentsPreview: jest
        .fn()
        .mockResolvedValue({ id: 'u1', paymentsPreview: true }),
      paymentEvents: jest.fn().mockResolvedValue([]),
    };
    const entitlements = {
      setCapability: jest.fn().mockResolvedValue({ enabled: true }),
      matrix: jest.fn(() => ({ matrix: {} })),
    };
    return {
      subscriptions,
      entitlements,
      ctl: new AdminBillingController(
        subscriptions as any,
        entitlements as any,
      ),
    };
  };

  it('grants days as the calling admin', async () => {
    const { ctl, subscriptions } = build();
    await ctl.grant('admin-1', 'u1', { days: 7 });
    expect(subscriptions.adminGrantDays).toHaveBeenCalledWith(
      'admin-1',
      'u1',
      7,
      undefined,
    );
    await ctl.grant('admin-1', 'u1', { days: 30, reason: 'early player' });
    expect(subscriptions.adminGrantDays).toHaveBeenLastCalledWith(
      'admin-1',
      'u1',
      30,
      'early player',
    );
  });

  it('sets the payments preview of one account as the calling admin', async () => {
    const { ctl, subscriptions } = build();
    await expect(
      ctl.preview('admin-1', 'u1', { enabled: true }),
    ).resolves.toEqual({ id: 'u1', paymentsPreview: true });
    expect(subscriptions.setPaymentsPreview).toHaveBeenCalledWith(
      'admin-1',
      'u1',
      true,
    );
  });

  it.each([
    [undefined, undefined, undefined, 50],
    ['u1', '20', 'u1', 20],
    ['', '9999', undefined, 200],
    ['u1', '-4', 'u1', 1],
    ['u1', 'abc', 'u1', 50],
  ])(
    'lists payment events (userId %p, limit %p)',
    async (userId, limit, wantUser, wantLimit) => {
      const { ctl, subscriptions } = build();
      await (limit === undefined
        ? ctl.events(userId)
        : ctl.events(userId, limit));
      expect(subscriptions.paymentEvents).toHaveBeenCalledWith(
        wantUser,
        wantLimit,
      );
    },
  );

  it('rejects unknown capabilities and plans', () => {
    const { ctl, entitlements } = build();
    expect(() =>
      ctl.setCapability('free', 'teleport', { enabled: true }),
    ).toThrow(
      expect.objectContaining({
        status: 400,
        response: expect.objectContaining({ code: 'CAPABILITY_UNKNOWN' }),
      }),
    );
    expect(() =>
      ctl.setCapability('gold', 'videoHd', { enabled: true }),
    ).toThrow(
      expect.objectContaining({
        status: 404,
        response: expect.objectContaining({ code: 'PLAN_NOT_FOUND' }),
      }),
    );
    expect(entitlements.setCapability).not.toHaveBeenCalled();
  });

  it('passes the validated enabled flag through', async () => {
    const { ctl, entitlements } = build();
    await ctl.setCapability('free', 'videoHd', { enabled: false });
    expect(entitlements.setCapability).toHaveBeenCalledWith(
      'free',
      'videoHd',
      false,
    );
    expect(ctl.matrix()).toEqual({ matrix: {} });
  });
});
