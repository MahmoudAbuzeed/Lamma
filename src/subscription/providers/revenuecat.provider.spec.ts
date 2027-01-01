import { makeConfig } from '../../../test/kit/mocks';
import { RevenueCatProvider } from './revenuecat.provider';

const ENV = {
  REVENUECAT_WEBHOOK_SECRET: 'rc-unit-secret',
  RC_PRO_MONTHLY_PRODUCT_ID: 'pro_monthly',
  RC_PRO_ANNUAL_PRODUCT_ID: 'pro_annual',
  RC_PASS_3D_PRODUCT_ID: 'pass_3d',
  RC_PASS_7D_PRODUCT_ID: 'pass_7d',
  RC_ANDROID_PRO_MONTHLY_PRODUCT_ID: 'pro:monthly',
  RC_ANDROID_PASS_3D_PRODUCT_ID: 'g_pass_3d',
  RC_OCCASION_KIT_PRODUCT_ID: 'occasion_kit',
};
const DAY = 86_400_000;

describe('RevenueCatProvider', () => {
  let p: RevenueCatProvider;
  beforeEach(() => {
    p = new RevenueCatProvider(makeConfig(ENV) as any);
  });

  const parse = (event: Record<string, unknown>) =>
    p.parseWebhookEvent({ event: { app_user_id: 'u1', ...event } });

  it('is an auto-renewing store provider behind payment_revenuecat', () => {
    expect(p.id).toBe('REVENUECAT');
    expect(p.featureFlagKey).toBe('payment_revenuecat');
    expect(p.supportsAutoRenew).toBe(true);
  });

  it('has no server checkout and no server cancel', async () => {
    expect(() => p.createSubscriptionCheckout()).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'STORE_PURCHASE_ONLY' }),
      }),
    );
    expect(() => p.createDayPassCheckout()).toThrow(
      expect.objectContaining({ status: 400 }),
    );
    await expect(p.cancelSubscription()).resolves.toBe(false);
  });

  describe('verifyWebhookSignature', () => {
    it('accepts the configured secret verbatim', () => {
      expect(
        p.verifyWebhookSignature('', { authorization: 'rc-unit-secret' }),
      ).toBe(true);
    });

    it.each([
      ['a wrong secret of the same length', 'rc-unit-secreX'],
      ['a different length', 'rc-unit'],
      ['a Bearer prefix', 'Bearer rc-unit-secret'],
      ['an empty header', ''],
    ])('rejects %s', (_label, header) => {
      expect(p.verifyWebhookSignature('', { authorization: header })).toBe(
        false,
      );
    });

    it('rejects a missing header and fails closed without a secret', () => {
      expect(p.verifyWebhookSignature('', {})).toBe(false);
      const q = new RevenueCatProvider(makeConfig({}) as any);
      expect(q.verifyWebhookSignature('', { authorization: 'anything' })).toBe(
        false,
      );
    });
  });

  describe('parseWebhookEvent', () => {
    it('is unhandled without an event', () => {
      expect(p.parseWebhookEvent({})).toMatchObject({ type: 'unhandled' });
      expect(p.parseWebhookEvent(undefined)).toMatchObject({
        type: 'unhandled',
      });
    });

    it('maps INITIAL_PURCHASE of a monthly product to an activation', () => {
      const exp = Date.now() + 30 * DAY;
      expect(
        parse({
          type: 'INITIAL_PURCHASE',
          product_id: 'pro_monthly',
          original_transaction_id: 'otx-1',
          transaction_id: 'tx-1',
          expiration_at_ms: exp,
        }),
      ).toMatchObject({
        type: 'subscription_activated',
        provider: 'REVENUECAT',
        userId: 'u1',
        planSlug: 'pro',
        billing: 'monthly',
        providerSubscriptionId: 'otx-1',
        currentPeriodEnd: new Date(exp),
        status: 'active',
        isInitialPayment: true,
      });
    });

    it('resolves the annual product and falls back to transaction_id', () => {
      expect(
        parse({
          type: 'RENEWAL',
          product_id: 'pro_annual',
          transaction_id: 'tx-2',
          expiration_at_ms: String(Date.now() + DAY),
        }),
      ).toMatchObject({
        type: 'subscription_renewed',
        planSlug: 'pro',
        billing: 'annual',
        providerSubscriptionId: 'tx-2',
        currentPeriodEnd: expect.any(Date),
      });
    });

    it('keeps an unknown product without a plan', () => {
      const e = parse({ type: 'RENEWAL', product_id: 'mystery' });
      expect(e).toMatchObject({ type: 'subscription_renewed' });
      expect(e.planSlug).toBeUndefined();
      expect(e.providerSubscriptionId).toBeUndefined();
      expect(e.currentPeriodEnd).toBeNull();
    });

    it.each(['PRODUCT_CHANGE', 'UNCANCELLATION', 'SUBSCRIPTION_EXTENDED'])(
      '%s is an update',
      (type) => {
        expect(parse({ type, product_id: 'pro_monthly' })).toMatchObject({
          type: 'subscription_updated',
          status: 'active',
        });
      },
    );

    it('EXPIRATION expires', () => {
      expect(parse({ type: 'EXPIRATION' })).toMatchObject({
        type: 'subscription_expired',
        status: 'expired',
      });
    });

    it('CANCELLATION is auto-renew turned off: cancelled, with access until the period ends', () => {
      const exp = Date.now() + DAY;
      expect(
        parse({
          type: 'CANCELLATION',
          cancel_reason: 'UNSUBSCRIBE',
          product_id: 'pro_monthly',
          expiration_at_ms: exp,
        }),
      ).toMatchObject({
        type: 'subscription_cancelled',
        status: 'cancelled',
        planSlug: 'pro',
        currentPeriodEnd: new Date(exp),
      });
    });

    it('BILLING_ISSUE is a failed payment: access runs to the end of the grace period', () => {
      const grace = Date.now() + 3 * DAY;
      expect(
        parse({
          type: 'BILLING_ISSUE',
          product_id: 'pro_monthly',
          original_transaction_id: 'otx-1',
          expiration_at_ms: Date.now() - 1000,
          grace_period_expiration_at_ms: grace,
        }),
      ).toMatchObject({
        type: 'subscription_payment_failed',
        status: 'past_due',
        providerSubscriptionId: 'otx-1',
        currentPeriodEnd: new Date(grace),
      });
    });

    it('BILLING_ISSUE without a grace period ends access with the period', () => {
      const exp = Date.now() - 1000;
      expect(
        parse({
          type: 'BILLING_ISSUE',
          product_id: 'pro_monthly',
          expiration_at_ms: exp,
          grace_period_expiration_at_ms: null,
        }),
      ).toMatchObject({
        type: 'subscription_payment_failed',
        currentPeriodEnd: new Date(exp),
      });
    });

    it('the CANCELLATION sent beside a billing issue never ends access and leaves the period alone', () => {
      const e = parse({
        type: 'CANCELLATION',
        cancel_reason: 'BILLING_ERROR',
        product_id: 'pro_monthly',
        expiration_at_ms: Date.now() - 1000,
      });
      expect(e.type).toBe('subscription_payment_failed');
      expect(e.currentPeriodEnd).toBeUndefined();
    });

    it('TRANSFER names who lost the purchases and who holds them now, without anonymous ids', () => {
      expect(
        p.parseWebhookEvent({
          event: {
            id: 'evt-t',
            type: 'TRANSFER',
            environment: 'PRODUCTION',
            transferred_from: ['a', '$RCAnonymousID:x'],
            transferred_to: ['b'],
          },
        }),
      ).toMatchObject({
        type: 'subscription_transferred',
        eventId: 'evt-t',
        rawType: 'TRANSFER',
        environment: 'PRODUCTION',
        transferredFrom: ['a'],
        transferredTo: ['b'],
      });
      expect(
        p.parseWebhookEvent({ event: { type: 'TRANSFER' } }),
      ).toMatchObject({ transferredFrom: [], transferredTo: [] });
    });

    it('carries what the payment log needs: the event id, the store name, the product, where and how much', () => {
      const e = parse({
        id: 'evt-1',
        type: 'RENEWAL',
        product_id: 'pro_monthly',
        environment: 'SANDBOX',
        price: 1.61,
        price_in_purchased_currency: 79.99,
        currency: 'EGP',
      });
      expect(e).toMatchObject({
        eventId: 'evt-1',
        rawType: 'RENEWAL',
        productId: 'pro_monthly',
        environment: 'SANDBOX',
        price: 79.99,
        currency: 'EGP',
      });
      // Only the price in dollars is known: no currency is claimed for it.
      const usd = parse({
        type: 'RENEWAL',
        product_id: 'pro_monthly',
        price: 1.61,
        currency: 'EGP',
      });
      expect(usd.price).toBe(1.61);
      expect(usd.currency).toBeUndefined();
      const bare = parse({ type: 'TEST' });
      expect(bare).toMatchObject({ type: 'unhandled', rawType: 'TEST' });
      expect(bare.eventId).toBeUndefined();
      expect(bare.price).toBeUndefined();
    });

    it('CANCELLATION after the period or by refund expires at once', () => {
      expect(
        parse({
          type: 'CANCELLATION',
          cancel_reason: 'UNSUBSCRIBE',
          expiration_at_ms: Date.now() - 1000,
        }),
      ).toMatchObject({ type: 'subscription_expired' });
      expect(
        parse({
          type: 'CANCELLATION',
          cancel_reason: 'CUSTOMER_SUPPORT',
          expiration_at_ms: Date.now() + DAY,
        }),
      ).toMatchObject({ type: 'subscription_expired' });
    });

    it.each(['TEST', 'SUBSCRIPTION_PAUSED', 'REFUND_REVERSED', ''])(
      'type %p is unhandled',
      (type) => {
        expect(parse({ type, product_id: 'pro_monthly' }).type).toBe(
          'unhandled',
        );
      },
    );

    it('an unhandled event keeps the user it names', () => {
      expect(parse({ type: 'TEST', app_user_id: 'u1' })).toMatchObject({
        type: 'unhandled',
        userId: 'u1',
      });
      expect(
        parse({ type: 'EXPIRATION', product_id: 'pass_3d', app_user_id: 'u1' }),
      ).toMatchObject({ type: 'unhandled', userId: 'u1' });
    });

    it.each(['NON_RENEWING_PURCHASE', 'INITIAL_PURCHASE'])(
      '%s of a pass product is a paid day pass keyed by the transaction',
      (type) => {
        expect(
          parse({
            type,
            product_id: 'pass_7d',
            original_transaction_id: 'otx-7',
          }),
        ).toMatchObject({
          type: 'daypass_paid',
          passSlug: 'pass-7d',
          providerOrderId: 'otx-7',
          userId: 'u1',
        });
      },
    );

    it('each purchase of a pass is claimed by its own store transaction', () => {
      expect(
        parse({
          type: 'NON_RENEWING_PURCHASE',
          product_id: 'pass_3d',
          transaction_id: 'tx-2',
          original_transaction_id: 'tx-1',
        }),
      ).toMatchObject({ type: 'daypass_paid', providerOrderId: 'tx-2' });
    });

    it('a refunded pass is told apart from a refunded subscription', () => {
      expect(
        parse({
          type: 'CANCELLATION',
          cancel_reason: 'CUSTOMER_SUPPORT',
          product_id: 'pass_3d',
          transaction_id: 'tx-2',
        }),
      ).toMatchObject({
        type: 'daypass_refunded',
        passSlug: 'pass-3d',
        providerOrderId: 'tx-2',
        userId: 'u1',
      });
      expect(
        parse({
          type: 'CANCELLATION',
          cancel_reason: 'UNSUBSCRIBE',
          product_id: 'pass_3d',
        }).type,
      ).toBe('unhandled');
    });

    it("knows Google Play's products too", () => {
      expect(
        parse({ type: 'INITIAL_PURCHASE', product_id: 'pro:monthly' }),
      ).toMatchObject({
        type: 'subscription_activated',
        planSlug: 'pro',
        billing: 'monthly',
      });
      expect(
        parse({
          type: 'NON_RENEWING_PURCHASE',
          product_id: 'g_pass_3d',
          transaction_id: 'GPA.1',
        }),
      ).toMatchObject({
        type: 'daypass_paid',
        passSlug: 'pass-3d',
        providerOrderId: 'GPA.1',
      });
    });

    it('a kit is bought once per transaction, and told apart when refunded', () => {
      const kit = { product_id: 'occasion_kit', transaction_id: 'tx-k' };
      expect(parse({ type: 'NON_RENEWING_PURCHASE', ...kit })).toMatchObject({
        type: 'kit_paid',
        kitSlug: 'occasion-kit',
        providerOrderId: 'tx-k',
      });
      expect(
        parse({
          type: 'CANCELLATION',
          cancel_reason: 'CUSTOMER_SUPPORT',
          ...kit,
        }),
      ).toMatchObject({ type: 'kit_refunded', providerOrderId: 'tx-k' });
      expect(parse({ type: 'EXPIRATION', ...kit }).type).toBe('unhandled');
    });

    it('other events for a pass product are unhandled', () => {
      expect(parse({ type: 'EXPIRATION', product_id: 'pass_3d' }).type).toBe(
        'unhandled',
      );
    });

    it('does not resolve products whose env id is unset', () => {
      const e = parse({ type: 'INITIAL_PURCHASE', product_id: 'pass_14d' });
      expect(e.type).toBe('subscription_activated');
      expect(e.passSlug).toBeUndefined();
      expect(e.planSlug).toBeUndefined();
    });

    it.each([
      [{ expiration_at_ms: 0 }, null],
      [{ expiration_at_ms: 'soon' }, null],
      [{ expiration_at_ms: -5 }, null],
      [{ expiration_at_ms: 1_800_000_000_000 }, new Date(1_800_000_000_000)],
    ])('period end from %o', (fields, expected) => {
      expect(parse({ type: 'RENEWAL', ...fields }).currentPeriodEnd).toEqual(
        expected,
      );
    });
  });

  describe('user resolution', () => {
    const user = (e: Record<string, unknown>) =>
      p.parseWebhookEvent({ event: { type: 'RENEWAL', ...e } }).userId;

    it('uses app_user_id when it is ours', () => {
      expect(user({ app_user_id: 'u1', aliases: ['u2'] })).toBe('u1');
    });

    it('skips anonymous ids for the first real alias', () => {
      expect(
        user({
          app_user_id: '$RCAnonymousID:abc',
          aliases: ['$RCAnonymousID:abc', null, '', 'u2', 'u3'],
        }),
      ).toBe('u2');
    });

    it('falls back to original_app_user_id', () => {
      expect(
        user({
          app_user_id: '$RCAnonymousID:abc',
          aliases: ['$RCAnonymousID:def'],
          original_app_user_id: 'u9',
        }),
      ).toBe('u9');
    });

    it('is undefined when every id is anonymous or absent', () => {
      expect(
        user({
          app_user_id: '$RCAnonymousID:abc',
          aliases: 'not-a-list',
          original_app_user_id: '$RCAnonymousID:x',
        }),
      ).toBeUndefined();
      expect(user({})).toBeUndefined();
    });

    it('accepts numeric ids as strings', () => {
      expect(user({ app_user_id: 123 })).toBe('123');
    });
  });
});
