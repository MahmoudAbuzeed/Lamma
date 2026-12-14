import * as crypto from 'crypto';

/** What a hosted checkout's redirect says happened to the payment. */
export type CheckoutReturn = 'paid' | 'pending' | 'failed' | 'unknown';

/**
 * The query parameters Paymob signs on the redirect back from its checkout
 * (its "transaction response callback"), in the order it joins them. The
 * order id is `order` in its redirects and `order_id` in its HMAC page, so
 * whichever came is read.
 */
const SIGNED: ReadonlyArray<string | readonly string[]> = [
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
  ['order', 'order_id'],
  'owner',
  'pending',
  'source_data.pan',
  'source_data.sub_type',
  'source_data.type',
  'success',
];

/**
 * Reads Paymob's redirect. Anybody can type such an address, so a result is
 * only told apart when the signature is Paymob's; and it only words a page:
 * what was bought is given by the webhook, never by this.
 */
export function paymobReturn(
  query: Record<string, unknown>,
  secret: string,
): CheckoutReturn {
  const text = (key: string): string => {
    const value = query[key];
    return typeof value === 'string' ? value : '';
  };
  const provided = text('hmac');
  if (!secret || !provided) return 'unknown';
  const signed = SIGNED.map((key) =>
    typeof key === 'string' ? text(key) : (key.map(text).find(Boolean) ?? ''),
  ).join('');
  const digest = crypto
    .createHmac('sha512', secret)
    .update(signed)
    .digest('hex');
  const a = Buffer.from(digest);
  const b = Buffer.from(provided.toLowerCase());
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return 'unknown';
  if (text('success') === 'true') return 'paid';
  return text('pending') === 'true' ? 'pending' : 'failed';
}
