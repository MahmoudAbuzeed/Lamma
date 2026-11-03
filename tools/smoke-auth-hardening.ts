/**
 * Age gate, refresh rotation, logout (single + everywhere), Redis throttling.
 *   npx ts-node -P tsconfig.seed.json tools/smoke-auth-hardening.ts --base http://localhost:3100/api
 */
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
  pace = 120,
): Promise<{ status: number; body: Json; headers: Headers }> {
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
  return {
    status: res.status,
    body: text ? (JSON.parse(text) as Json) : {},
    headers: res.headers,
  };
}

async function main() {
  const email = `hard${Date.now()}@example.com`;
  const noAge = await call('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ name: 'Hard', email, password: 'Passw0rd!' }),
  });
  check(
    'register without age confirmation → 400',
    noAge.status === 400,
    String(noAge.status),
  );
  const reg = await call('/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Hard',
      email,
      password: 'Passw0rd!',
      ageConfirmed: true,
    }),
  });
  check(
    'register with age confirmation',
    reg.status === 201 && reg.body.requiresVerification === true,
  );

  const s = (
    await call('/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: 'tester3@dev.local',
        password: 'Passw0rd!',
      }),
    })
  ).body;
  const r1 = s.refreshToken as string;
  const rot = await call('/auth/refresh', {
    method: 'POST',
    body: JSON.stringify({ refreshToken: r1 }),
  });
  const reuse = await call('/auth/refresh', {
    method: 'POST',
    body: JSON.stringify({ refreshToken: r1 }),
  });
  check(
    'refresh rotates; the used token is rejected',
    rot.status === 201 && !!rot.body.refreshToken && reuse.status === 401,
    `${rot.status}/${reuse.status}`,
  );
  const r2 = rot.body.refreshToken as string;
  const out = await call(
    '/auth/logout',
    { method: 'POST', body: JSON.stringify({ refreshToken: r2 }) },
    rot.body.accessToken,
  );
  const afterOut = await call('/auth/refresh', {
    method: 'POST',
    body: JSON.stringify({ refreshToken: r2 }),
  });
  check(
    'logout revokes the refresh token',
    out.status === 201 && afterOut.status === 401,
  );

  const a = (
    await call('/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: 'tester3@dev.local',
        password: 'Passw0rd!',
      }),
    })
  ).body;
  await sleep(1100); // a later issue time than the revocation stamp granularity
  const b = (
    await call('/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: 'tester3@dev.local',
        password: 'Passw0rd!',
      }),
    })
  ).body;
  const every = await call(
    '/auth/logout',
    { method: 'POST', body: JSON.stringify({ everywhere: true }) },
    b.accessToken,
  );
  const aDead = await call('/auth/refresh', {
    method: 'POST',
    body: JSON.stringify({ refreshToken: a.refreshToken }),
  });
  const bDead = await call('/auth/refresh', {
    method: 'POST',
    body: JSON.stringify({ refreshToken: b.refreshToken }),
  });
  await sleep(1100);
  const c = (
    await call('/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: 'tester3@dev.local',
        password: 'Passw0rd!',
      }),
    })
  ).body;
  const cAlive = await call('/auth/refresh', {
    method: 'POST',
    body: JSON.stringify({ refreshToken: c.refreshToken }),
  });
  check(
    'logout everywhere kills older sessions, new login works',
    every.status === 201 &&
      aDead.status === 401 &&
      bDead.status === 401 &&
      cAlive.status === 201,
    `${aDead.status}/${bDead.status}/${cAlive.status}`,
  );

  // Throttling through Redis: burst the health endpoint is skipped, so burst feature flags (public, 10/s).
  const statuses: number[] = [];
  for (let i = 0; i < 14; i++)
    statuses.push((await call('/feature-flags', {}, undefined, 0)).status);
  const limited = statuses.filter((x) => x === 429).length;
  check(
    'redis throttler returns 429 on a burst',
    limited > 0,
    `${limited} of ${statuses.length} limited`,
  );
  await sleep(1200);
  const recovered = await call('/feature-flags');
  check(
    'throttle window expires',
    recovered.status === 200 &&
      recovered.headers.get('x-ratelimit-limit-short') === '10',
  );

  console.log(
    failures ? `\n${failures} failure(s)` : '\nAUTH HARDENING SMOKE PASSED',
  );
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
