import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'crypto';
import {
  CheckoutResult,
  NormalizedSubscriptionEvent,
  PaymentProvider,
} from './payment-provider.interface';
import { PaymentProviderId, getByProviderProductId } from '../plans.config';
import { coded } from '../../i18n';

const ANON_PREFIX = '$RCAnonymousID';
const str = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';

/**
 * RevenueCat (App Store + Google Play). Purchases happen in the app; RevenueCat
 * validates the receipt and POSTs here. `app_user_id` is our user id because the
 * app calls `Purchases.logIn(user.id)`.
 */
@Injectable()
export class RevenueCatProvider implements PaymentProvider {
  private readonly logger = new Logger(RevenueCatProvider.name);
  readonly id: PaymentProviderId = 'REVENUECAT';
  readonly featureFlagKey = 'payment_revenuecat';
  readonly supportsAutoRenew = true;

  constructor(private readonly config: ConfigService) {}

  createSubscriptionCheckout(): Promise<CheckoutResult> {
    throw new BadRequestException(coded('STORE_PURCHASE_ONLY'));
  }
  createDayPassCheckout(): Promise<CheckoutResult> {
    throw new BadRequestException(coded('STORE_PURCHASE_ONLY'));
  }
  cancelSubscription(): Promise<boolean> {
    return Promise.resolve(false);
  }

  /** RevenueCat sends the configured secret verbatim in the Authorization header. */
  verifyWebhookSignature(
    _raw: Buffer | string,
    headers: Record<string, string | undefined>,
  ): boolean {
    const expected = this.config.get<string>('REVENUECAT_WEBHOOK_SECRET', '');
    const got = headers['authorization'] ?? '';
    if (!expected || !got) {
      this.logger.error('RevenueCat webhook secret or header missing');
      return false;
    }
    const a = Buffer.from(got);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  parseWebhookEvent(body: unknown): NormalizedSubscriptionEvent {
    const e = ((body ?? {}) as Record<string, unknown>).event as
      Record<string, unknown> | undefined;
    const base = { provider: this.id, raw: body };
    if (!e) return { ...base, type: 'unhandled' };
    const type = str(e.type);
    const productId = str(e.product_id);
    const originalTxId =
      str(e.original_transaction_id) || str(e.transaction_id);
    const match = productId
      ? getByProviderProductId(this.id, productId, (k) =>
          this.config.get<string>(k),
        )
      : undefined;
    const expiresAt = this.toDate(e.expiration_at_ms);
    const common = {
      ...base,
      userId: this.resolveUserId(e),
      providerSubscriptionId: originalTxId || undefined,
      currentPeriodEnd: expiresAt,
    };

    if (match?.pass) {
      if (type === 'NON_RENEWING_PURCHASE' || type === 'INITIAL_PURCHASE')
        return {
          ...common,
          type: 'daypass_paid',
          passSlug: match.pass.slug,
          providerOrderId: originalTxId,
        };
      return { ...base, type: 'unhandled' };
    }
    const withPlan = {
      ...common,
      planSlug: match?.plan?.slug,
      billing: match?.billing,
    };
    switch (type) {
      case 'INITIAL_PURCHASE':
        return {
          ...withPlan,
          type: 'subscription_activated',
          status: 'active',
          isInitialPayment: true,
        };
      case 'RENEWAL':
        return { ...withPlan, type: 'subscription_renewed', status: 'active' };
      case 'PRODUCT_CHANGE':
      case 'UNCANCELLATION':
        return { ...withPlan, type: 'subscription_updated', status: 'active' };
      case 'EXPIRATION':
        return { ...withPlan, type: 'subscription_expired', status: 'expired' };
      case 'CANCELLATION': {
        const refunded = str(e.cancel_reason) === 'CUSTOMER_SUPPORT';
        const alreadyExpired = !!expiresAt && expiresAt.getTime() <= Date.now();
        return refunded || alreadyExpired
          ? { ...withPlan, type: 'subscription_expired', status: 'expired' }
          : { ...withPlan, type: 'subscription_updated', status: 'active' };
      }
      default:
        return { ...base, type: 'unhandled' };
    }
  }

  private resolveUserId(e: Record<string, unknown>): string | undefined {
    const primary = str(e.app_user_id);
    if (primary && !primary.startsWith(ANON_PREFIX)) return primary;
    const aliases = Array.isArray(e.aliases)
      ? (e.aliases as unknown[]).map((a) => str(a))
      : [];
    const fromAlias = aliases.find((a) => a && !a.startsWith(ANON_PREFIX));
    if (fromAlias) return fromAlias;
    const original = str(e.original_app_user_id);
    return original && !original.startsWith(ANON_PREFIX) ? original : undefined;
  }

  private toDate(ms: unknown): Date | null {
    const n = typeof ms === 'number' ? ms : Number(ms);
    return Number.isFinite(n) && n > 0 ? new Date(n) : null;
  }
}
