import type { PaymentProviderId } from '../plans.config';

export interface CheckoutParams {
  userId: string;
  email: string;
  name: string;
  planSlug: string;
  billing: 'monthly' | 'annual';
  redirectUrl: string;
}

export interface DayPassCheckoutParams {
  userId: string;
  email: string;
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
  | 'daypass_paid'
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
  status?: string;
  currentPeriodEnd?: Date | null;
  isInitialPayment?: boolean;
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
