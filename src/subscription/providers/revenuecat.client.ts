import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** One subscription of a customer as RevenueCat holds it now. */
export interface StoreSubscription {
  productId: string;
  expiresAt: Date | null;
  /** Set while the store retries a failed payment inside a billing grace period. */
  graceUntil: Date | null;
  unsubscribedAt: Date | null;
  billingIssueAt: Date | null;
  refundedAt: Date | null;
  storeTransactionId: string | null;
  sandbox: boolean;
}

const date = (v: unknown): Date | null => {
  if (typeof v !== 'string' || !v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * Reads a customer's subscriptions from RevenueCat (REST v1, secret key), so a
 * purchase whose webhook was lost or is late can still be applied. Without the
 * key, or when RevenueCat does not answer, there is nothing to read: the
 * webhooks stay the only source.
 */
@Injectable()
export class RevenueCatClient {
  private readonly logger = new Logger(RevenueCatClient.name);
  private static readonly BASE = 'https://api.revenuecat.com/v1';

  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    return !!this.config.get<string>('REVENUECAT_SECRET_API_KEY');
  }

  async subscriptions(appUserId: string): Promise<StoreSubscription[] | null> {
    const key = this.config.get<string>('REVENUECAT_SECRET_API_KEY');
    if (!key) return null;
    try {
      const res = await fetch(
        `${RevenueCatClient.BASE}/subscribers/${encodeURIComponent(appUserId)}`,
        {
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(8000),
        },
      );
      if (!res.ok) {
        this.logger.warn(`RevenueCat answered ${res.status} for a customer`);
        return null;
      }
      const body = (await res.json()) as {
        subscriber?: {
          subscriptions?: Record<string, Record<string, unknown>>;
        };
      };
      return Object.entries(body.subscriber?.subscriptions ?? {}).map(
        ([id, s]) => ({
          // Google Play's subscriptions are listed under the subscription's id
          // with the base plan beside it; its product id is the two together.
          productId:
            typeof s.product_plan_identifier === 'string' &&
            s.product_plan_identifier
              ? `${id}:${s.product_plan_identifier}`
              : id,
          expiresAt: date(s.expires_date),
          graceUntil: date(s.grace_period_expires_date),
          unsubscribedAt: date(s.unsubscribe_detected_at),
          billingIssueAt: date(s.billing_issues_detected_at),
          refundedAt: date(s.refunded_at),
          storeTransactionId:
            typeof s.store_transaction_id === 'string'
              ? s.store_transaction_id
              : null,
          sandbox: s.is_sandbox === true,
        }),
      );
    } catch (err) {
      this.logger.warn(`RevenueCat unreachable: ${(err as Error).message}`);
      return null;
    }
  }
}
