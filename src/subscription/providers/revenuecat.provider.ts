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
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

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
    if (!e) return { provider: this.id, raw: body, type: 'unhandled' };
    const type = str(e.type);
    const productId = str(e.product_id);
    const txId = str(e.transaction_id);
    const originalTxId = str(e.original_transaction_id) || txId;
    const match = productId
      ? getByProviderProductId(this.id, productId, (k) =>
          this.config.get<string>(k),
        )
      : undefined;
    const expiresAt = this.toDate(e.expiration_at_ms);
    const paid = num(e.price_in_purchased_currency);
    const base = {
      provider: this.id,
      raw: body,
      eventId: str(e.id) || undefined,
      rawType: type || undefined,
      productId: productId || undefined,
      environment: str(e.environment) || undefined,
      price: paid ?? num(e.price),
      currency: paid === undefined ? undefined : str(e.currency) || undefined,
    };
    if (type === 'TRANSFER')
      return {
        ...base,
        type: 'subscription_transferred',
        transferredFrom: this.userIds(e.transferred_from),
        transferredTo: this.userIds(e.transferred_to),
      };
    const common = {
      ...base,
      userId: this.resolveUserId(e),
      providerSubscriptionId: originalTxId || undefined,
      currentPeriodEnd: expiresAt,
    };
    // Kept with its user, so the admin's billing log for that user shows it.
    const ignored = { ...base, userId: common.userId };
    const reason = type === 'CANCELLATION' ? str(e.cancel_reason) : '';
    const refunded = reason === 'CUSTOMER_SUPPORT';

    if (match?.pass || match?.kit) {
      // Every purchase of a pass or a kit is a store transaction of its own.
      const order = {
        ...common,
        passSlug: match.pass?.slug,
        kitSlug: match.kit?.slug,
        providerOrderId: txId || originalTxId,
      };
      if (type === 'NON_RENEWING_PURCHASE' || type === 'INITIAL_PURCHASE')
        return { ...order, type: match.kit ? 'kit_paid' : 'daypass_paid' };
      if (refunded)
        return {
          ...order,
          type: match.kit ? 'kit_refunded' : 'daypass_refunded',
        };
      return { ...ignored, type: 'unhandled' };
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
      case 'SUBSCRIPTION_EXTENDED':
        return { ...withPlan, type: 'subscription_updated', status: 'active' };
      case 'EXPIRATION':
        return { ...withPlan, type: 'subscription_expired', status: 'expired' };
      case 'BILLING_ISSUE':
        // The store keeps trying the card. With a billing grace period the
        // subscriber keeps access until it ends; without one, access ended
        // with the period.
        return {
          ...withPlan,
          type: 'subscription_payment_failed',
          status: 'past_due',
          currentPeriodEnd:
            this.toDate(e.grace_period_expiration_at_ms) ?? expiresAt,
        };
      case 'CANCELLATION': {
        if (refunded)
          return {
            ...withPlan,
            type: 'subscription_expired',
            status: 'expired',
          };
        // Sent beside BILLING_ISSUE, which carries the grace period's end.
        if (reason === 'BILLING_ERROR')
          return {
            ...withPlan,
            type: 'subscription_payment_failed',
            status: 'past_due',
            currentPeriodEnd: undefined,
          };
        const alreadyExpired = !!expiresAt && expiresAt.getTime() <= Date.now();
        // Auto-renew was turned off: access holds until the period ends.
        return alreadyExpired
          ? { ...withPlan, type: 'subscription_expired', status: 'expired' }
          : {
              ...withPlan,
              type: 'subscription_cancelled',
              status: 'cancelled',
            };
      }
      default:
        return { ...ignored, type: 'unhandled' };
    }
  }

  private userIds(v: unknown): string[] {
    return (Array.isArray(v) ? (v as unknown[]) : [])
      .map((id) => str(id))
      .filter((id) => id && !id.startsWith(ANON_PREFIX));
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
