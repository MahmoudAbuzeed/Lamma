import { makeConfig } from '../../../test/kit/mocks';
import { RevenueCatClient } from './revenuecat.client';

const reply = (status: number, body: unknown) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  }) as Response;

describe('RevenueCatClient', () => {
  let fetchSpy: jest.SpyInstance;
  const client = (
    env: Record<string, unknown> = { REVENUECAT_SECRET_API_KEY: 'sk_test' },
  ) => new RevenueCatClient(makeConfig(env) as never);

  beforeEach(() => {
    fetchSpy = jest.spyOn(global, 'fetch');
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('reads nothing without the secret key, and never calls out', async () => {
    const c = client({});
    expect(c.isConfigured()).toBe(false);
    expect(await c.subscriptions('u1')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('names a Google Play subscription with its base plan, as its webhooks do', async () => {
    fetchSpy.mockResolvedValue(
      reply(200, {
        subscriber: {
          subscriptions: { pro: { product_plan_identifier: 'monthly' } },
        },
      }),
    );
    const held = await client().subscriptions('u1');
    expect(held?.map((s) => s.productId)).toEqual(['pro:monthly']);
  });

  it("asks for the customer by our user id, with the key, and reads each subscription's dates", async () => {
    fetchSpy.mockResolvedValue(
      reply(200, {
        subscriber: {
          subscriptions: {
            pro_monthly: {
              expires_date: '2027-01-10T10:00:00Z',
              grace_period_expires_date: '2027-01-13T10:00:00Z',
              unsubscribe_detected_at: '2026-12-20T08:00:00Z',
              billing_issues_detected_at: null,
              refunded_at: null,
              store_transaction_id: '2000000123',
              is_sandbox: true,
            },
            pro_annual: {
              expires_date: 'not a date',
              refunded_at: '2026-12-01T00:00:00Z',
              store_transaction_id: 7,
            },
          },
          non_subscriptions: { pass_3d: [{ id: 'x' }] },
        },
      }),
    );
    const c = client();
    expect(c.isConfigured()).toBe(true);
    const held = await c.subscriptions('user id/1');
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.revenuecat.com/v1/subscribers/user%20id%2F1',
      expect.objectContaining({ headers: { Authorization: 'Bearer sk_test' } }),
    );
    expect(held).toEqual([
      {
        productId: 'pro_monthly',
        expiresAt: new Date('2027-01-10T10:00:00Z'),
        graceUntil: new Date('2027-01-13T10:00:00Z'),
        unsubscribedAt: new Date('2026-12-20T08:00:00Z'),
        billingIssueAt: null,
        refundedAt: null,
        storeTransactionId: '2000000123',
        sandbox: true,
      },
      {
        productId: 'pro_annual',
        expiresAt: null,
        graceUntil: null,
        unsubscribedAt: null,
        billingIssueAt: null,
        refundedAt: new Date('2026-12-01T00:00:00Z'),
        storeTransactionId: null,
        sandbox: false,
      },
    ]);
  });

  it('a customer with no subscriptions is an empty list, not a failure', async () => {
    fetchSpy.mockResolvedValue(reply(201, { subscriber: {} }));
    expect(await client().subscriptions('u1')).toEqual([]);
  });

  it.each([401, 404, 429, 500])(
    'reads nothing when RevenueCat answers %i',
    async (status) => {
      fetchSpy.mockResolvedValue(reply(status, {}));
      expect(await client().subscriptions('u1')).toBeNull();
    },
  );

  it('reads nothing when RevenueCat cannot be reached', async () => {
    fetchSpy.mockRejectedValue(new Error('timeout'));
    expect(await client().subscriptions('u1')).toBeNull();
  });
});
