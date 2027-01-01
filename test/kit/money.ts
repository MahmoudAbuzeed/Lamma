import { createHmac } from 'crypto';
import { PAYMOB_HMAC } from './env';

/**
 * Store product ids and Paymob checkout config the payment suites rely on,
 * whatever the developer's .env holds. ConfigModule snapshots the environment
 * when AppModule is first imported, so a spec must import this module before
 * test/kit/app.
 */
export const MONEY_ENV: Record<string, string> = {
  RC_PRO_MONTHLY_PRODUCT_ID: 'pro_monthly',
  RC_PRO_ANNUAL_PRODUCT_ID: 'pro_annual',
  RC_PASS_3D_PRODUCT_ID: 'pass_3d',
  RC_PASS_7D_PRODUCT_ID: '',
  RC_PASS_14D_PRODUCT_ID: '',
  RC_ANDROID_PASS_3D_PRODUCT_ID: 'g_pass_3d',
  RC_OCCASION_KIT_PRODUCT_ID: 'occasion_kit',
  RC_ANDROID_OCCASION_KIT_PRODUCT_ID: 'g_occasion_kit',
  REVENUECAT_SECRET_API_KEY: 'sk_test_e2e',
  PAYMOB_SECRET_KEY: 'sk_test_e2e',
  PAYMOB_PUBLIC_KEY: 'pk_test_e2e',
  PAYMOB_PRO_INTEGRATION_ID: '4242',
  PAYMOB_PASS_3D_INTEGRATION_ID: '5151',
  PAYMOB_PASS_7D_INTEGRATION_ID: '',
  PAYMOB_PASS_14D_INTEGRATION_ID: '',
};
Object.assign(process.env, MONEY_ENV);

const PAYMOB_FIELDS = [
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
];

let orderSeq = 0;
/** Unique across runs: processed orders persist in the test database. */
export function nextOrderId(): number {
  orderSeq = (orderSeq + 1) % 1000;
  return Number(`${Date.now() % 1e9}${String(orderSeq).padStart(3, '0')}`);
}

export type PaymobTxn = ReturnType<typeof paymobTxn>;

/** A successful Paymob card transaction callback `obj` carrying our checkout extras. */
export function paymobTxn(
  extra: Record<string, string>,
  orderId = nextOrderId(),
) {
  return {
    amount_cents: 2500,
    created_at: '2026-11-03T10:00:00',
    currency: 'EGP',
    error_occured: false,
    has_parent_transaction: false,
    id: orderId + 1,
    integration_id: 1,
    is_3d_secure: true,
    is_auth: false,
    is_capture: false,
    is_refunded: false,
    is_standalone_payment: true,
    is_voided: false,
    order: { id: orderId },
    owner: 1,
    pending: false,
    source_data: { pan: '1234', sub_type: 'MasterCard', type: 'card' },
    success: true as boolean,
    payment_key_claims: { extra },
  };
}

/** HMAC-SHA512 over Paymob's documented field order, signed with the test secret. */
export function paymobHmac(obj: Record<string, unknown>): string {
  const concat = PAYMOB_FIELDS.map((p) =>
    String(
      p.split('.').reduce<any>((a, k) => (a == null ? undefined : a[k]), obj) ??
        '',
    ),
  ).join('');
  return createHmac('sha512', PAYMOB_HMAC).update(concat).digest('hex');
}
