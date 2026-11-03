/**
 * Payments plumbing while flags are off: plans, me, checkout refusal, RevenueCat and
 * Paymob webhooks (signed), capability enforcement, admin grants, cancel.
 *   npx ts-node -P tsconfig.seed.json tools/smoke-payments.ts --base http://localhost:3100/api
 */
import { createHmac } from 'crypto';

const BASE = process.argv.includes('--base')
  ? process.argv[process.argv.indexOf('--base') + 1]
  : 'http://localhost:3100/api';
type Json = Record<string, any>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (label: string, ok: boolean, detail = '') => {
  if (!ok) failures += 1;
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` ${detail}` : ''}`);
};
async function call(
  path: string,
  init: RequestInit = {},
  token?: string,
): Promise<{ status: number; body: Json }> {
  await sleep(100);
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token && { authorization: `Bearer ${token}` }),
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Json) : {} };
}
const api = async (path: string, init: RequestInit = {}, token?: string) => {
  const r = await call(path, init, token);
  if (r.status >= 400)
    throw new Error(
      `${init.method ?? 'GET'} ${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`,
    );
  return r.body;
};

async function main() {
  const s = await api('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'tester2@dev.local', password: 'Passw0rd!' }),
  });
  const t = s.accessToken as string;
  const userId = s.user.id as string;
  const admin = (
    await api('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@dev.local', password: 'Passw0rd!' }),
    })
  ).accessToken as string;
  const rcSecret = process.env.REVENUECAT_WEBHOOK_SECRET ?? 'rc-test-secret';
  const paymobSecret = process.env.PAYMOB_HMAC_SECRET ?? 'paymob-test-hmac';

  // Reset: expire whatever a previous run left behind.
  await call('/subscription/webhook/revenuecat', {
    method: 'POST',
    headers: { authorization: rcSecret },
    body: JSON.stringify({
      event: {
        type: 'EXPIRATION',
        app_user_id: userId,
        product_id: 'pro_monthly',
        original_transaction_id: 'tx-100',
        expiration_at_ms: Date.now() - 1000,
      },
    }),
  });
  const plans = await api('/subscription/plans');
  check(
    'plans + day passes',
    plans.plans.length === 2 && plans.dayPasses.length === 3,
  );
  let me = await api('/subscription/me', {}, t);
  check(
    'free by default, no providers',
    me.planSlug === 'free' &&
      me.providers.length === 0 &&
      me.capabilities.biggerRooms === false &&
      me.maxPlayers === 8,
  );
  const co = await call(
    '/subscription/checkout',
    {
      method: 'POST',
      body: JSON.stringify({ provider: 'PAYMOB', planSlug: 'pro' }),
    },
    t,
  );
  check(
    'checkout refused while flags off',
    co.status === 403 && co.body.code === 'PAYMENTS_OFF',
    String(co.status),
  );
  const big = await call(
    '/rooms',
    { method: 'POST', body: JSON.stringify({ settings: { maxPlayers: 12 } }) },
    t,
  );
  check(
    '12-player room refused on free',
    big.status === 400 && big.body.code === 'ROOM_SIZE_PLAN',
  );

  // RevenueCat webhook (never flag-gated)
  const rcBody = {
    event: {
      type: 'INITIAL_PURCHASE',
      app_user_id: userId,
      product_id: 'pro_monthly',
      original_transaction_id: 'tx-100',
      expiration_at_ms: Date.now() + 30 * 86400000,
    },
  };
  const bad = await call('/subscription/webhook/revenuecat', {
    method: 'POST',
    headers: { authorization: 'wrong' },
    body: JSON.stringify(rcBody),
  });
  check('rc webhook rejects bad auth', bad.status === 400);
  const ok = await call('/subscription/webhook/revenuecat', {
    method: 'POST',
    headers: { authorization: rcSecret },
    body: JSON.stringify(rcBody),
  });
  check(
    'rc webhook activates pro',
    ok.status === 200 && ok.body.type === 'subscription_activated',
    JSON.stringify(ok.body),
  );
  me = await api('/subscription/me', {}, t);
  check(
    'now pro with capabilities',
    me.planSlug === 'pro' &&
      me.capabilities.biggerRooms &&
      me.capabilities.videoHd &&
      me.maxPlayers === 12 &&
      me.subscription.provider === 'REVENUECAT',
  );
  const room = await api(
    '/rooms',
    { method: 'POST', body: JSON.stringify({ settings: { maxPlayers: 12 } }) },
    t,
  );
  check('12-player room allowed on pro', room.room.settings.maxPlayers === 12);
  const lk = await api(
    `/rooms/${room.room.id}/livekit/token`,
    { method: 'POST' },
    t,
  );
  check(
    'HD video policy on pro',
    lk.policy.maxVideoHeight === 720,
    String(lk.policy.maxVideoHeight),
  );
  const cancelStore = await call('/subscription/cancel', { method: 'POST' }, t);
  check(
    'store subscriptions cancel in store',
    cancelStore.status === 400 && cancelStore.body.code === 'MANAGE_IN_STORE',
  );
  const renew = await call('/subscription/webhook/revenuecat', {
    method: 'POST',
    headers: { authorization: rcSecret },
    body: JSON.stringify({
      event: {
        type: 'RENEWAL',
        app_user_id: userId,
        product_id: 'pro_monthly',
        original_transaction_id: 'tx-100',
        expiration_at_ms: Date.now() + 60 * 86400000,
      },
    }),
  });
  const expire = await call('/subscription/webhook/revenuecat', {
    method: 'POST',
    headers: { authorization: rcSecret },
    body: JSON.stringify({
      event: {
        type: 'EXPIRATION',
        app_user_id: userId,
        product_id: 'pro_monthly',
        original_transaction_id: 'tx-100',
        expiration_at_ms: Date.now() - 1000,
      },
    }),
  });
  me = await api('/subscription/me', {}, t);
  check(
    'renewal then expiration → free',
    renew.status === 200 &&
      expire.status === 200 &&
      me.planSlug === 'free' &&
      me.subscription.status === 'EXPIRED',
  );

  // Paymob one-time pass with a valid HMAC
  const obj: Json = {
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
    payment_key_claims: {
      extra: { userId, passSlug: 'pass-3d', isPass: 'true' },
    },
  };
  const fields = [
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
  const concat = fields
    .map((p) =>
      String(
        p
          .split('.')
          .reduce<any>((a, k) => (a == null ? undefined : a[k]), obj) ?? '',
      ),
    )
    .join('');
  const hmac = createHmac('sha512', paymobSecret).update(concat).digest('hex');
  const pm = await call(`/subscription/webhook/paymob?hmac=${hmac}`, {
    method: 'POST',
    body: JSON.stringify({ type: 'TRANSACTION', obj }),
  });
  me = await api('/subscription/me', {}, t);
  const until = new Date(me.subscription?.currentPeriodEnd ?? 0).getTime();
  check(
    'paymob day pass → pro for ~3 days',
    pm.status === 200 &&
      pm.body.type === 'daypass_paid' &&
      me.planSlug === 'pro' &&
      until > Date.now() + 2.9 * 86400000 &&
      until < Date.now() + 3.1 * 86400000,
    `${pm.status} ${pm.body.type}`,
  );
  const pmBad = await call(`/subscription/webhook/paymob?hmac=deadbeef`, {
    method: 'POST',
    body: JSON.stringify({ type: 'TRANSACTION', obj }),
  });
  check('paymob rejects bad hmac', pmBad.status === 400);
  const cancelled = await api('/subscription/cancel', { method: 'POST' }, t);
  me = await api('/subscription/me', {}, t);
  check(
    'cancel keeps access until period end (grace)',
    cancelled.status === 'CANCELLED' &&
      me.planSlug === 'pro' &&
      me.subscription.status === 'CANCELLED' &&
      me.subscription.paidAccess === true,
  );

  // Admin grant + capability matrix
  const grant = await api(
    `/admin/billing/users/${userId}/grant-days`,
    { method: 'POST', body: JSON.stringify({ days: 7 }) },
    admin,
  );
  me = await api('/subscription/me', {}, t);
  const until2 = new Date(me.subscription.currentPeriodEnd).getTime();
  check(
    'admin grant stacks 7 days',
    grant.status === 'ACTIVE' && until2 > until + 6.9 * 86400000,
    `+${Math.round((until2 - until) / 86400000)}d`,
  );
  const matrix = await api('/admin/billing/capabilities', {}, admin);
  await api(
    '/admin/billing/capabilities/free/creatorAnalytics',
    { method: 'PUT', body: JSON.stringify({ enabled: true }) },
    admin,
  );
  const matrix2 = await api('/admin/billing/capabilities', {}, admin);
  await api(
    '/admin/billing/capabilities/free/creatorAnalytics',
    { method: 'PUT', body: JSON.stringify({ enabled: false }) },
    admin,
  );
  check(
    'capability matrix override',
    matrix.matrix.free.creatorAnalytics === false &&
      matrix2.matrix.free.creatorAnalytics === true,
  );

  // Cleanup: expire the subscription so other smokes see a free user.
  await call('/subscription/webhook/revenuecat', {
    method: 'POST',
    headers: { authorization: rcSecret },
    body: JSON.stringify({
      event: {
        type: 'EXPIRATION',
        app_user_id: userId,
        product_id: 'pro_monthly',
        original_transaction_id: 'tx-100',
        expiration_at_ms: Date.now() - 1000,
      },
    }),
  });
  await api(`/rooms/${room.room.id}/close`, { method: 'POST' }, t);
  console.log(
    failures ? `\n${failures} failure(s)` : '\nPAYMENTS SMOKE PASSED',
  );
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
