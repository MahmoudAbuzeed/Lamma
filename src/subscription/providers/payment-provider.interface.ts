import type { PaymentProviderId } from '../plans.config';

export interface CheckoutParams {
  userId: string;
  email: string;
  /** E.164, when the account has a confirmed number. */
  phone?: string;
  name: string;
  planSlug: string;
  billing: 'monthly' | 'annual';
  redirectUrl: string;
}

export interface DayPassCheckoutParams {
  userId: string;
  email: string;
  /** E.164, when the account has a confirmed number. */
  phone?: string;
  name: string;
  passSlug: string;
  redirectUrl: string;
}

export interface CheckoutResult {
  checkoutId: string;
  url: string;
}

export type NormalizedEventType =
  | 'subscription_activated'
  | 'subscription_renewed'
  | 'subscription_payment_failed'
  | 'subscription_updated'
  | 'subscription_cancelled'
  | 'subscription_expired'
  | 'subscription_transferred'
  | 'daypass_paid'
  | 'daypass_refunded'
  | 'kit_paid'
  | 'kit_refunded'
  // Not a provider event: the server read the store's record itself.
  | 'store_sync'
  | 'unhandled';

export interface NormalizedSubscriptionEvent {
  type: NormalizedEventType;
  provider: PaymentProviderId;
  providerSubscriptionId?: string;
  providerCustomerId?: string;
  providerOrderId?: string;
  userId?: string;
  planSlug?: string;
  billing?: 'monthly' | 'annual';
  passSlug?: string;
  kitSlug?: string;
  status?: string;
  currentPeriodEnd?: Date | null;
  isInitialPayment?: boolean;
  /** The provider's id for this event, the same on every retry of it. */
  eventId?: string;
  /** The provider's own name for the event, kept for the log. */
  rawType?: string;
  productId?: string;
  /** `SANDBOX` or `PRODUCTION`, where the provider says. */
  environment?: string;
  price?: number;
  currency?: string;
  /** A transfer names only who lost the purchases and who holds them now. */
  transferredFrom?: string[];
  transferredTo?: string[];
  raw: unknown;
}

export interface PaymentProvider {
  readonly id: PaymentProviderId;
  readonly featureFlagKey: string;
  readonly supportsAutoRenew: boolean;
  createSubscriptionCheckout(params: CheckoutParams): Promise<CheckoutResult>;
  createDayPassCheckout(params: DayPassCheckoutParams): Promise<CheckoutResult>;
  cancelSubscription(providerSubscriptionId: string): Promise<boolean>;
  verifyWebhookSignature(
    rawBody: Buffer | string,
    headers: Record<string, string | undefined>,
    body?: unknown,
  ): boolean;
  parseWebhookEvent(
    body: unknown,
    headers: Record<string, string | undefined>,
  ): NormalizedSubscriptionEvent;
}
