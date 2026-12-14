import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import {
  CheckoutParams,
  CheckoutResult,
  DayPassCheckoutParams,
  NormalizedSubscriptionEvent,
  PaymentProvider,
} from './payment-provider.interface';
import {
  PaymentProviderId,
  getDayPassBySlug,
  getPlanBySlug,
} from '../plans.config';
import { coded } from '../../i18n';

/** Paymob (Egypt, EGP) via the unified intention flow. One-time charges; no auto-renew. */
/** Paymob sends numbers, booleans and strings; anything else is treated as absent. */
function scalar(val: unknown): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  return '';
}

@Injectable()
export class PaymobProvider implements PaymentProvider {
  private readonly logger = new Logger(PaymobProvider.name);
  private readonly apiBase = 'https://accept.paymob.com';
  readonly id: PaymentProviderId = 'PAYMOB';
  readonly featureFlagKey = 'payment_paymob';
  readonly supportsAutoRenew = false;

  constructor(private readonly config: ConfigService) {}

  private key(name: string): string {
    const v = this.config.get<string>(name, '');
    if (!v)
      throw new BadRequestException(
        coded('PAYMENT_PROVIDER_NOT_CONFIGURED', { key: name }),
      );
    return v;
  }

  private integrationId(envKey?: string): number {
    const raw = envKey ? this.config.get<string>(envKey, '') : '';
    const id = Number(raw);
    if (!raw || Number.isNaN(id))
      throw new BadRequestException(
        coded('PAYMENT_PROVIDER_NOT_CONFIGURED', { key: envKey ?? '' }),
      );
    return id;
  }

  private async intention(opts: {
    amount: number;
    currency: string;
    integrationId: number;
    email: string;
    phone?: string;
    name: string;
    extras: Record<string, string>;
    /** Where the checkout sends the buyer when it ends (cards and wallets only). */
    redirectUrl?: string;
  }): Promise<CheckoutResult> {
    const [firstName, ...rest] = (opts.name || 'Customer').split(' ');
    const res = await fetch(`${this.apiBase}/v1/intention/`, {
      method: 'POST',
      headers: {
        Authorization: `Token ${this.key('PAYMOB_SECRET_KEY')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: opts.amount,
        currency: opts.currency,
        payment_methods: [opts.integrationId],
        items: [
          {
            name: opts.extras.planSlug || opts.extras.passSlug || 'purchase',
            amount: opts.amount,
            quantity: 1,
          },
        ],
        billing_data: {
          email: opts.email,
          first_name: firstName || 'Customer',
          last_name: rest.join(' ') || 'User',
          phone_number: opts.phone ?? 'NA',
        },
        extras: opts.extras,
        ...(opts.redirectUrl && { redirection_url: opts.redirectUrl }),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      client_secret?: string;
      id?: string;
    };
    if (!res.ok || !data.client_secret)
      throw new BadRequestException(coded('PAYMENT_PROVIDER_FAILED'));
    const url = `${this.apiBase}/unifiedcheckout/?publicKey=${encodeURIComponent(this.key('PAYMOB_PUBLIC_KEY'))}&clientSecret=${encodeURIComponent(data.client_secret)}`;
    return { checkoutId: String(data.id ?? data.client_secret), url };
  }

  async createSubscriptionCheckout(
    params: CheckoutParams,
  ): Promise<CheckoutResult> {
    const plan = getPlanBySlug(params.planSlug);
    if (!plan || plan.price === 0)
      throw new BadRequestException(coded('PLAN_NOT_FOUND'));
    const keys = plan.providerKeys?.[this.id];
    const amount =
      params.billing === 'annual'
        ? (keys?.annualAmount ?? (plan.annualPrice ?? plan.price * 12) * 100)
        : (keys?.monthlyAmount ?? plan.price * 100);
    return this.intention({
      amount,
      currency: keys?.currency ?? 'EGP',
      integrationId: this.integrationId(keys?.monthlyEnvKey),
      email: params.email,
      phone: params.phone,
      name: params.name,
      extras: {
        userId: params.userId,
        planSlug: params.planSlug,
        billing: params.billing,
        isPass: 'false',
      },
      redirectUrl: params.redirectUrl,
    });
  }

  async createDayPassCheckout(
    params: DayPassCheckoutParams,
  ): Promise<CheckoutResult> {
    const pass = getDayPassBySlug(params.passSlug);
    if (!pass) throw new BadRequestException(coded('PASS_NOT_FOUND'));
    const keys = pass.providerKeys?.[this.id];
    return this.intention({
      amount: keys?.amount ?? pass.price * 100,
      currency: keys?.currency ?? 'EGP',
      integrationId: this.integrationId(keys?.oneTimeEnvKey),
      email: params.email,
      phone: params.phone,
      name: params.name,
      extras: {
        userId: params.userId,
        passSlug: params.passSlug,
        isPass: 'true',
      },
      redirectUrl: params.redirectUrl,
    });
  }

  cancelSubscription(): Promise<boolean> {
    return Promise.resolve(true);
  }

  verifyWebhookSignature(
    _raw: Buffer | string,
    headers: Record<string, string | undefined>,
    body?: unknown,
  ): boolean {
    const secret = this.config.get<string>('PAYMOB_HMAC_SECRET', '');
    const provided = headers['x-paymob-hmac'] ?? headers['hmac'];
    if (!secret || !provided) {
      this.logger.error('Paymob HMAC secret or signature missing');
      return false;
    }
    const obj = ((body ?? {}) as { obj?: Record<string, unknown> }).obj;
    if (!obj) return false;
    const digest = crypto
      .createHmac('sha512', secret)
      .update(this.hmacString(obj))
      .digest('hex');
    const a = Buffer.from(digest);
    const b = Buffer.from(provided);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  hmacString(obj: Record<string, unknown>): string {
    const get = (path: string): string => {
      const val = path
        .split('.')
        .reduce<unknown>(
          (acc, k) =>
            acc && typeof acc === 'object'
              ? (acc as Record<string, unknown>)[k]
              : undefined,
          obj,
        );
      return scalar(val);
    };
    return [
      'amount_cents',
      'created_at',
      'currency',
      'error_occured',
      'has_parent_transaction',
      'id',
      'integration_id',
      'is_3d_secure',
      'is_auth',
      'is_capture',
      'is_refunded',
      'is_standalone_payment',
      'is_voided',
      'order.id',
      'owner',
      'pending',
      'source_data.pan',
      'source_data.sub_type',
      'source_data.type',
      'success',
    ]
      .map(get)
      .join('');
  }

  parseWebhookEvent(body: unknown): NormalizedSubscriptionEvent {
    const parsed = (body ?? {}) as { obj?: Record<string, unknown> };
    const obj = parsed.obj ?? {};
    const claims = (obj.payment_key_claims ?? {}) as Record<string, unknown>;
    const extra = (claims.extra ?? {}) as Record<string, string>;
    const order = (obj.order ?? {}) as Record<string, unknown>;
    const orderId = scalar(order.id ?? obj.id);
    const success = obj.success === true || obj.success === 'true';
    const base = {
      provider: this.id,
      userId: extra.userId || undefined,
      raw: body,
    };
    if (!success) return { ...base, type: 'unhandled', status: 'failed' };
    if (extra.isPass === 'true')
      return {
        ...base,
        type: 'daypass_paid',
        passSlug: extra.passSlug || undefined,
        providerOrderId: orderId,
      };
    return {
      ...base,
      type: 'subscription_activated',
      planSlug: extra.planSlug || undefined,
      billing: extra.billing === 'annual' ? 'annual' : 'monthly',
      providerSubscriptionId: `paymob-order-${orderId}`,
      providerCustomerId: String(extra.userId ?? ''),
      providerOrderId: orderId,
      status: 'active',
    };
  }
}
