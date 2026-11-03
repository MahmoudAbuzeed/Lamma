/**
 * Localization: request-locale resolution, localized errors (REST and socket acks),
 * resolved catalogue fields, recipient-locale push.
 *   npx ts-node -P tsconfig.seed.json tools/smoke-i18n.ts --base http://localhost:3100/api
 */
import { io, Socket } from 'socket.io-client';

const BASE = process.argv.includes('--base')
  ? process.argv[process.argv.indexOf('--base') + 1]
  : 'http://localhost:3100/api';
const WS = BASE.replace(/\/api$/, '');
type Json = Record<string, any>;
const ARABIC = /[؀-ۿ]/;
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
  pace = 120,
): Promise<{ status: number; body: Json }> {
  await sleep(pace);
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

async function login(email: string): Promise<{ token: string; id: string }> {
  const { body } = await call('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'Passw0rd!' }),
  });
  return { token: body.accessToken as string, id: body.user.id as string };
}

async function setLocale(token: string, locale: string): Promise<string> {
  const { body } = await call(
    '/auth/me',
    { method: 'PATCH', body: JSON.stringify({ locale }) },
    token,
  );
  return body.locale as string;
}

interface Client {
  socket: Socket;
  events: Array<{ event: string; payload: Json }>;
}
function connect(token: string): Promise<Client> {
  return new Promise((resolveP, reject) => {
    const socket = io(`${WS}/game`, {
      transports: ['websocket'],
      auth: { token },
      reconnection: false,
    });
    const c: Client = { socket, events: [] };
    socket.onAny((event: string, payload: Json) =>
      c.events.push({ event, payload }),
    );
    socket.on('hello', () => resolveP(c));
    socket.on('connect_error', (err) => reject(err));
    setTimeout(() => reject(new Error('socket timeout')), 10_000);
  });
}
const emit = (s: Socket, event: string, body: Json): Promise<Json> =>
  new Promise((r) => s.emit(event, body, (ack: Json) => r(ack)));
async function waitFor(
  c: Client,
  pred: (e: { event: string; payload: Json }) => boolean,
  timeoutMs = 8_000,
): Promise<Json | null> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const found = c.events.find(pred);
    if (found) return found.payload;
    await sleep(50);
  }
  return null;
}

async function main() {
  // 1. Before sign-in the header decides the language of an error.
  const bad = (lang: string) =>
    call('/auth/login', {
      method: 'POST',
      headers: { 'accept-language': lang },
      body: JSON.stringify({ email: 'nobody@example.com', password: 'nope' }),
    });
  const en = await bad('en');
  const eg = await bad('ar-EG');
  const ar = await bad('ar-SA,en;q=0.5');
  check(
    'bad login in English',
    en.status === 401 &&
      en.body.code === 'INVALID_CREDENTIALS' &&
      en.body.locale === 'en' &&
      !ARABIC.test(en.body.message),
    `${en.body.code}: ${en.body.message}`,
  );
  check(
    'bad login in Egyptian Arabic',
    eg.status === 401 &&
      eg.body.locale === 'ar-EG' &&
      ARABIC.test(eg.body.message),
    eg.body.message,
  );
  check(
    'legacy ar-SA header resolves to fusha and differs from Egyptian',
    ar.body.locale === 'ar' &&
      ARABIC.test(ar.body.message) &&
      ar.body.message !== eg.body.message,
    ar.body.message,
  );

  // The login route allows a handful of attempts per window; let it reset.
  await sleep(10_500);
  const t1 = await login('tester1@dev.local');
  const t2 = await login('tester2@dev.local');
  const t3 = await login('tester3@dev.local');
  check('logged in dev users', !!t1.token && !!t2.token && !!t3.token);
  await setLocale(t1.token, 'ar-EG');
  await setLocale(t3.token, 'en');

  // 2. The saved preference wins over the header; params travel with the message.
  const tooBig = (token: string, lang?: string) =>
    call(
      '/rooms',
      {
        method: 'POST',
        headers: lang ? { 'accept-language': lang } : {},
        body: JSON.stringify({ settings: { maxPlayers: 12 } }),
      },
      token,
    );
  const sizeEn = await tooBig(t3.token);
  const sizeAr = await tooBig(t1.token, 'en');
  check(
    'plan limit error in English with params',
    sizeEn.status === 400 &&
      sizeEn.body.code === 'ROOM_SIZE_PLAN' &&
      sizeEn.body.params?.max === 8 &&
      /8 players/.test(sizeEn.body.message),
    `${sizeEn.status} ${sizeEn.body.message}`,
  );
  check(
    'saved Egyptian locale beats an English header',
    sizeAr.body.code === 'ROOM_SIZE_PLAN' &&
      sizeAr.body.locale === 'ar-EG' &&
      ARABIC.test(sizeAr.body.message),
    sizeAr.body.message,
  );

  // 3. Legacy input is folded, switching works, catalogue fields follow the locale.
  const legacy = await setLocale(t2.token, 'ar-SA');
  check(
    'PATCH /auth/me { locale: ar-SA } is stored as ar',
    legacy === 'ar',
    legacy,
  );

  const snapshot = async (token: string) => {
    const [cats, daily, modes, badges, plans] = await Promise.all([
      call('/categories', {}, token),
      call('/daily', {}, token),
      call('/modes', {}, token),
      call('/me/badges', {}, token),
      call('/subscription/plans', {}, token),
    ]);
    const classic = (modes.body as Json[]).find((m) => m.slug === 'classic');
    return {
      cat: cats.body[0] as Json,
      dailyLang: daily.body.lang as string,
      mission: (daily.body.missions ?? [])[0] as Json | undefined,
      classic,
      badge: badges.body[0] as Json,
      plan: plans.body.plans[0] as Json,
    };
  };
  await setLocale(t2.token, 'en');
  const sEn = await snapshot(t2.token);
  check(
    'English: category name resolves to nameEn',
    sEn.cat.name === sEn.cat.nameEn &&
      sEn.cat.subcategories?.[0]?.name === sEn.cat.subcategories?.[0]?.nameEn,
  );
  check('English: /daily defaults to the user locale', sEn.dailyLang === 'en');
  check(
    'English: official mode and badge names',
    sEn.classic?.name === 'Classic' && sEn.badge.name === sEn.badge.nameEn,
    `${sEn.classic?.name} / ${sEn.badge.name}`,
  );
  check('English: plan name', sEn.plan.name === 'Free', sEn.plan.name);
  await setLocale(t2.token, 'ar');
  const sAr = await snapshot(t2.token);
  check(
    'fusha: category, badge and mission fields resolve to Arabic',
    sAr.cat.name === sAr.cat.nameAr &&
      sAr.badge.name === sAr.badge.nameAr &&
      (!sAr.mission || sAr.mission.title === sAr.mission.titleAr),
  );
  check('fusha: /daily defaults to ar', sAr.dailyLang === 'ar', sAr.dailyLang);
  check(
    'fusha: official mode name',
    sAr.classic?.name === 'كلاسيكي' &&
      ARABIC.test(sAr.classic?.description ?? ''),
    sAr.classic?.name,
  );
  const explicit = await call('/daily?lang=ar-EG', {}, t2.token);
  const legacyLang = await call('/daily?lang=ar-SA', {}, t2.token);
  check(
    'explicit ?lang= beats the user locale and legacy ar-SA reads as ar',
    explicit.body.lang === 'ar-EG' && legacyLang.body.lang === 'ar',
    `${explicit.body.lang} / ${legacyLang.body.lang}`,
  );

  // 4. Socket acks follow the socket user's locale.
  const c3 = await connect(t3.token);
  const c1 = await connect(t1.token);
  const missing = { roomId: '00000000-0000-0000-0000-000000000000' };
  const ackEn = await emit(c3.socket, 'room:join', missing);
  const ackAr = await emit(c1.socket, 'room:join', missing);
  check(
    'socket ack error in English for the English user',
    ackEn.ok === false &&
      typeof ackEn.error?.code === 'string' &&
      !ARABIC.test(ackEn.error?.message ?? ''),
    `${ackEn.error?.code}: ${ackEn.error?.message}`,
  );
  check(
    'socket ack error in Arabic for the Egyptian user',
    ackAr.ok === false && ARABIC.test(ackAr.error?.message ?? ''),
    ackAr.error?.message,
  );

  // 5. A push rendered in the recipient's locale (tester3 is online, so it arrives as `notify`).
  const friends = await call('/social/friends', {}, t1.token);
  if ((friends.body as Json[]).some((f) => f.id === t3.id))
    await call(`/social/friends/${t3.id}`, { method: 'DELETE' }, t1.token);
  const pending = await call('/social/requests', {}, t3.token);
  for (const r of (pending.body.incoming ?? []) as Json[])
    if (r.from?.id === t1.id)
      await call(
        `/social/requests/${r.id}/decline`,
        { method: 'POST' },
        t3.token,
      );
  const outgoing = await call('/social/requests', {}, t1.token);
  for (const r of (outgoing.body.outgoing ?? []) as Json[])
    if (r.to?.id === t3.id)
      await call(
        `/social/requests/${r.id}/decline`,
        { method: 'POST' },
        t1.token,
      );
  const req = await call(
    '/social/requests',
    { method: 'POST', body: JSON.stringify({ userId: t3.id }) },
    t1.token,
  );
  const notify = await waitFor(
    c3,
    (e) => e.event === 'notify' && e.payload.kind === 'friend_request',
  );
  check(
    'friend request push rendered in the recipient locale (English)',
    req.status < 300 &&
      !!notify &&
      /wants to be your friend/.test(notify.title) &&
      notify.body === 'Open the app to respond',
    notify
      ? `${notify.title} / ${notify.body}`
      : `status ${req.status}, no notify`,
  );
  const after = await call('/social/requests', {}, t3.token);
  for (const r of (after.body.incoming ?? []) as Json[])
    if (r.from?.id === t1.id)
      await call(
        `/social/requests/${r.id}/decline`,
        { method: 'POST' },
        t3.token,
      );

  c1.socket.disconnect();
  c3.socket.disconnect();
  await setLocale(t2.token, 'ar');

  console.log(failures ? `\n${failures} failure(s)` : '\nI18N SMOKE PASSED');
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
