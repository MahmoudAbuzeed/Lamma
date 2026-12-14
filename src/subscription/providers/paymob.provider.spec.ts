import * as crypto from 'crypto';
import { makeConfig } from '../../../test/kit/mocks';
import { PaymobProvider } from './paymob.provider';

jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof import('crypto')>('crypto');
  return { ...actual, timingSafeEqual: jest.fn(actual.timingSafeEqual) };
});

const SECRET = 'paymob-unit-hmac';
const ENV = {
  PAYMOB_HMAC_SECRET: SECRET,
  PAYMOB_SECRET_KEY: 'sk_test',
  PAYMOB_PUBLIC_KEY: 'pk_test',
  PAYMOB_PRO_INTEGRATION_ID: '4242',
  PAYMOB_PASS_3D_INTEGRATION_ID: '5151',
};

function txn(
  extra: Record<string, string>,
  over: Record<string, unknown> = {},
) {
  return {
    amount_cents: 2500,
    created_at: '2026-11-03T10:00:00',
    currency: 'EGP',
    error_occured: false,
    has_parent_transaction: false,
    id: 555,
    integration_id: 1,
    is_3d_secure: true,
    is_auth: false,
    is_capture: false,
    is_refunded: false,
    is_standalone_payment: true,
    is_voided: false,
    order: { id: 777 },
    owner: 1,
    pending: false,
    source_data: { pan: '1234', sub_type: 'MasterCard', type: 'card' },
    success: true,
    payment_key_claims: { extra },
    ...over,
  };
}

/** Paymob's documented concatenation order, written out independently of the provider. */
const EXPECTED_CONCAT =
  '2500' +
  '2026-11-03T10:00:00' +
  'EGP' +
  'false' +
  'false' +
  '555' +
  '1' +
  'true' +
  'false' +
  'false' +
  'false' +
  'true' +
  'false' +
  '777' +
  '1' +
  'false' +
  '1234' +
  'MasterCard' +
  'card' +
  'true';

const sign = (s: string) =>
  crypto.createHmac('sha512', SECRET).update(s).digest('hex');

describe('PaymobProvider', () => {
  let p: PaymobProvider;
  beforeEach(() => {
    p = new PaymobProvider(makeConfig(ENV) as any);
  });
  afterEach(() => jest.restoreAllMocks());

  it('is a one-time provider behind payment_paymob', () => {
    expect(p.id).toBe('PAYMOB');
    expect(p.featureFlagKey).toBe('payment_paymob');
    expect(p.supportsAutoRenew).toBe(false);
  });

  it('cancel is a local no-op that succeeds', async () => {
    await expect(p.cancelSubscription()).resolves.toBe(true);
  });

  describe('hmacString', () => {
    it('concatenates the documented fields in order', () => {
      expect(p.hmacString(txn({}))).toBe(EXPECTED_CONCAT);
    });

    it('treats missing, null and object values as empty', () => {
      const obj = txn(
        {},
        {
          order: null,
          source_data: { pan: { x: 1 }, sub_type: 'MasterCard', type: 'card' },
        },
      );
      delete (obj as Record<string, unknown>).currency;
      const s = p.hmacString(obj);
      expect(s).toBe(
        EXPECTED_CONCAT.replace('EGP', '')
          .replace('777', '')
          .replace('1234', ''),
      );
    });
  });

  describe('verifyWebhookSignature', () => {
    const body = { type: 'TRANSACTION', obj: txn({}) };
    const good = sign(EXPECTED_CONCAT);

    it('accepts the right HMAC from the header or the hmac alias', () => {
      expect(
        p.verifyWebhookSignature('', { 'x-paymob-hmac': good }, body),
      ).toBe(true);
      expect(p.verifyWebhookSignature('', { hmac: good }, body)).toBe(true);
    });

    it('rejects a wrong HMAC of the same length', () => {
      const wrong = (good[0] === 'a' ? 'b' : 'a') + good.slice(1);
      expect(
        p.verifyWebhookSignature('', { 'x-paymob-hmac': wrong }, body),
      ).toBe(false);
    });

    it('rejects a tampered body', () => {
      const tampered = { obj: txn({}, { amount_cents: 1 }) };
      expect(
        p.verifyWebhookSignature('', { 'x-paymob-hmac': good }, tampered),
      ).toBe(false);
    });

    it('rejects an HMAC of another length without throwing', () => {
      expect(
        p.verifyWebhookSignature('', { 'x-paymob-hmac': 'deadbeef' }, body),
      ).toBe(false);
      expect(
        p.verifyWebhookSignature('', { 'x-paymob-hmac': good + '00' }, body),
      ).toBe(false);
    });

    it('compares in constant time', () => {
      const spy = crypto.timingSafeEqual as jest.Mock;
      spy.mockClear();
      p.verifyWebhookSignature('', { 'x-paymob-hmac': good }, body);
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('fails closed without a secret, a signature or an obj', () => {
      const noSecret = new PaymobProvider(makeConfig({}) as any);
      expect(
        noSecret.verifyWebhookSignature('', { 'x-paymob-hmac': good }, body),
      ).toBe(false);
      expect(p.verifyWebhookSignature('', {}, body)).toBe(false);
      expect(
        p.verifyWebhookSignature('', { 'x-paymob-hmac': good }, { type: 'X' }),
      ).toBe(false);
      expect(
        p.verifyWebhookSignature('', { 'x-paymob-hmac': good }, undefined),
      ).toBe(false);
    });
  });

  describe('parseWebhookEvent', () => {
    it('maps a paid pass to daypass_paid with the order id', () => {
      const e = p.parseWebhookEvent({
        obj: txn({ userId: 'u1', passSlug: 'pass-3d', isPass: 'true' }),
      });
      expect(e).toMatchObject({
        type: 'daypass_paid',
        provider: 'PAYMOB',
        userId: 'u1',
        passSlug: 'pass-3d',
        providerOrderId: '777',
      });
    });

    it('falls back to the transaction id without an order', () => {
      const e = p.parseWebhookEvent({
        obj: txn(
          { userId: 'u1', passSlug: 'pass-3d', isPass: 'true' },
          { order: undefined },
        ),
      });
      expect(e.providerOrderId).toBe('555');
    });

    it.each([
      ['annual', 'annual'],
      ['monthly', 'monthly'],
      [undefined, 'monthly'],
    ])('maps a plan purchase (billing %s → %s)', (billing, expected) => {
      const extra: Record<string, string> = {
        userId: 'u1',
        planSlug: 'pro',
        isPass: 'false',
      };
      if (billing) extra.billing = billing;
      expect(p.parseWebhookEvent({ obj: txn(extra) })).toMatchObject({
        type: 'subscription_activated',
        userId: 'u1',
        planSlug: 'pro',
        billing: expected,
        providerSubscriptionId: 'paymob-order-777',
        providerCustomerId: 'u1',
        providerOrderId: '777',
        status: 'active',
      });
    });

    it('accepts success sent as a string', () => {
      const e = p.parseWebhookEvent({
        obj: txn(
          { userId: 'u1', passSlug: 'pass-3d', isPass: 'true' },
          { success: 'true' },
        ),
      });
      expect(e.type).toBe('daypass_paid');
    });

    it.each([false, 'false', undefined])(
      'an unsuccessful transaction (success=%p) is unhandled',
      (success) => {
        const e = p.parseWebhookEvent({
          obj: txn({ userId: 'u1', isPass: 'true' }, { success }),
        });
        expect(e).toMatchObject({ type: 'unhandled', status: 'failed' });
      },
    );

    it('tolerates a body without obj or claims', () => {
      expect(p.parseWebhookEvent(undefined)).toMatchObject({
        type: 'unhandled',
        userId: undefined,
      });
      const e = p.parseWebhookEvent({
        obj: { success: true, order: { id: 9 } },
      });
      expect(e).toMatchObject({
        type: 'subscription_activated',
        userId: undefined,
        planSlug: undefined,
        providerOrderId: '9',
      });
    });
  });

  describe('checkout', () => {
    const okResponse = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    const fetchSpy = () =>
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(okResponse({ client_secret: 'cs_1', id: 'int_9' }));
    const sentBody = (spy: jest.SpyInstance) =>
      JSON.parse((spy.mock.calls[0][1] as RequestInit).body as string);

    it('tells Paymob where to send the buyer back, when there is such a page', async () => {
      const spy = fetchSpy();
      await p.createDayPassCheckout({
        userId: 'u1',
        email: 'a@b.c',
        name: 'Mona',
        passSlug: 'pass-3d',
        redirectUrl: 'https://link.test/billing/return',
      });
      expect(sentBody(spy).redirection_url).toBe(
        'https://link.test/billing/return',
      );
      // A response is read once, so the second call gets its own.
      const bare = fetchSpy();
      await p.createDayPassCheckout({
        userId: 'u1',
        email: 'a@b.c',
        name: 'Mona',
        passSlug: 'pass-3d',
        redirectUrl: '',
      });
      expect(
        JSON.parse((bare.mock.lastCall![1] as RequestInit).body as string),
      ).not.toHaveProperty('redirection_url');
    });

    it('creates a monthly plan intention and returns the unified checkout url', async () => {
      const spy = fetchSpy();
      const res = await p.createSubscriptionCheckout({
        userId: 'u1',
        email: 'a@b.c',
        name: 'Mona Ali Hassan',
        planSlug: 'pro',
        billing: 'monthly',
        redirectUrl: 'https://x/billing/return',
      });
      expect(res).toEqual({
        checkoutId: 'int_9',
        url: 'https://accept.paymob.com/unifiedcheckout/?publicKey=pk_test&clientSecret=cs_1',
      });
      const [url, init] = spy.mock.calls[0];
      expect(url).toBe('https://accept.paymob.com/v1/intention/');
      expect((init as RequestInit).method).toBe('POST');
      expect((init as RequestInit).headers).toMatchObject({
        Authorization: 'Token sk_test',
      });
      expect(sentBody(spy)).toMatchObject({
        amount: 7900,
        currency: 'EGP',
        payment_methods: [4242],
        items: [{ name: 'pro', amount: 7900, quantity: 1 }],
        billing_data: {
          email: 'a@b.c',
          first_name: 'Mona',
          last_name: 'Ali Hassan',
          phone_number: 'NA',
        },
        extras: {
          userId: 'u1',
          planSlug: 'pro',
          billing: 'monthly',
          isPass: 'false',
        },
      });
    });

    it('charges the annual amount for annual billing', async () => {
      const spy = fetchSpy();
      await p.createSubscriptionCheckout({
        userId: 'u1',
        email: 'a@b.c',
        name: '',
        planSlug: 'pro',
        billing: 'annual',
        redirectUrl: '',
      });
      const body = sentBody(spy);
      expect(body.amount).toBe(79000);
      expect(body.billing_data).toMatchObject({
        first_name: 'Customer',
        last_name: 'User',
      });
    });

    it('creates a day-pass intention', async () => {
      const spy = fetchSpy();
      await p.createDayPassCheckout({
        userId: 'u1',
        email: 'a@b.c',
        name: 'Mona',
        passSlug: 'pass-3d',
        redirectUrl: '',
      });
      expect(sentBody(spy)).toMatchObject({
        amount: 2500,
        payment_methods: [5151],
        extras: { userId: 'u1', passSlug: 'pass-3d', isPass: 'true' },
      });
    });

    it("sends the player's number when the account has one", async () => {
      const plan = fetchSpy();
      await p.createSubscriptionCheckout({
        userId: 'u1',
        email: 'x@phone.invalid',
        phone: '+201001234567',
        name: 'Mona',
        planSlug: 'pro',
        billing: 'monthly',
        redirectUrl: '',
      });
      expect(sentBody(plan).billing_data.phone_number).toBe('+201001234567');
      plan.mockRestore();

      const pass = fetchSpy();
      await p.createDayPassCheckout({
        userId: 'u1',
        email: 'x@phone.invalid',
        phone: '+201001234567',
        name: 'Mona',
        passSlug: 'pass-3d',
        redirectUrl: '',
      });
      expect(sentBody(pass).billing_data.phone_number).toBe('+201001234567');
    });

    it('uses the client secret as the id when Paymob returns none', async () => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(okResponse({ client_secret: 'cs_2' }));
      const res = await p.createDayPassCheckout({
        userId: 'u1',
        email: 'a@b.c',
        name: 'M',
        passSlug: 'pass-3d',
        redirectUrl: '',
      });
      expect(res.checkoutId).toBe('cs_2');
    });

    it.each([
      ['an error status', okResponse({ client_secret: 'cs' }, 401)],
      ['no client secret', okResponse({ id: 'x' })],
      ['a non-JSON body', new Response('oops', { status: 200 })],
    ])('fails with PAYMENT_PROVIDER_FAILED on %s', async (_label, response) => {
      jest.spyOn(global, 'fetch').mockResolvedValue(response);
      await expect(
        p.createSubscriptionCheckout({
          userId: 'u1',
          email: 'a@b.c',
          name: 'M',
          planSlug: 'pro',
          billing: 'monthly',
          redirectUrl: '',
        }),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'PAYMENT_PROVIDER_FAILED' },
      });
    });

    it('rejects the free plan, unknown plans and unknown passes before calling Paymob', async () => {
      const spy = fetchSpy();
      for (const planSlug of ['free', 'gold'])
        await expect(
          p.createSubscriptionCheckout({
            userId: 'u1',
            email: 'e',
            name: 'n',
            planSlug,
            billing: 'monthly',
            redirectUrl: '',
          }),
        ).rejects.toMatchObject({ response: { code: 'PLAN_NOT_FOUND' } });
      await expect(
        p.createDayPassCheckout({
          userId: 'u1',
          email: 'e',
          name: 'n',
          passSlug: 'pass-1y',
          redirectUrl: '',
        }),
      ).rejects.toMatchObject({ response: { code: 'PASS_NOT_FOUND' } });
      expect(spy).not.toHaveBeenCalled();
    });

    it.each([
      ['PAYMOB_PRO_INTEGRATION_ID', { PAYMOB_PRO_INTEGRATION_ID: '' }],
      ['PAYMOB_PRO_INTEGRATION_ID', { PAYMOB_PRO_INTEGRATION_ID: 'abc' }],
      ['PAYMOB_SECRET_KEY', { PAYMOB_SECRET_KEY: '' }],
    ])('is not configured without %s', async (key, over) => {
      const spy = fetchSpy();
      const q = new PaymobProvider(makeConfig({ ...ENV, ...over }) as any);
      await expect(
        q.createSubscriptionCheckout({
          userId: 'u1',
          email: 'e',
          name: 'n',
          planSlug: 'pro',
          billing: 'monthly',
          redirectUrl: '',
        }),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'PAYMENT_PROVIDER_NOT_CONFIGURED', params: { key } },
      });
      expect(spy).not.toHaveBeenCalled();
    });

    it('is not configured without a public key for the checkout url', async () => {
      fetchSpy();
      const q = new PaymobProvider(
        makeConfig({ ...ENV, PAYMOB_PUBLIC_KEY: '' }) as any,
      );
      await expect(
        q.createDayPassCheckout({
          userId: 'u1',
          email: 'e',
          name: 'n',
          passSlug: 'pass-3d',
          redirectUrl: '',
        }),
      ).rejects.toMatchObject({
        response: {
          code: 'PAYMENT_PROVIDER_NOT_CONFIGURED',
          params: { key: 'PAYMOB_PUBLIC_KEY' },
        },
      });
    });
  });
});
