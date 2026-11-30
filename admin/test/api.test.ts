import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
});

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];
let respond: (call: Call) => Response | Promise<Response> = () => new Response(null, { status: 204 });
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  const call = { url, init };
  calls.push(call);
  return respond(call);
}) as typeof fetch;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

const { api, get, getToken, onSessionEnded, setSession, signOut } = await import('../src/api');

beforeEach(() => {
  store.clear();
  calls = [];
});

test('a 502 HTML page becomes a readable error, not a JSON parse error', async () => {
  setSession({ accessToken: 'a1', refreshToken: 'r1' });
  respond = () => new Response('<html>502 Bad Gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } });
  await assert.rejects(get('/admin/stats'), { message: 'Server error (502)', statusCode: 502 });
  assert.equal(getToken(), 'a1', 'a server error keeps the session');
});

test('a 401 clears the session and tells the app once, however many requests were in flight', async () => {
  setSession({ accessToken: 'a1', refreshToken: 'r1' });
  const ended: string[] = [];
  const off = onSessionEnded((reason) => ended.push(reason));
  respond = () => json(401, { statusCode: 401, message: 'Sign in to continue.', code: 'UNAUTHORIZED' });
  const results = await Promise.allSettled([get('/admin/stats'), get('/admin/ai-usage'), get('/admin/users')]);
  off();
  assert.ok(results.every((r) => r.status === 'rejected'));
  assert.deepEqual(ended, ['expired']);
  assert.equal(getToken(), null);
  assert.equal(store.size, 0, 'the refresh token goes too');
});

test('losing admin rights ends the session as well', async () => {
  setSession({ accessToken: 'a1' });
  const ended: string[] = [];
  const off = onSessionEnded((reason) => ended.push(reason));
  respond = () => json(403, { message: 'Admin access required.', code: 'ADMIN_REQUIRED' });
  await assert.rejects(get('/admin/stats'));
  off();
  assert.deepEqual(ended, ['not_admin']);
});

test('a wrong password at sign-in does not count as an ended session', async () => {
  const ended: string[] = [];
  const off = onSessionEnded((reason) => ended.push(reason));
  respond = () => json(401, { message: 'Wrong email or password.', code: 'INVALID_CREDENTIALS' });
  await assert.rejects(api('/auth/login', { method: 'POST', body: '{}' }), { message: 'Wrong email or password.' });
  off();
  assert.deepEqual(ended, []);
});

test('sign out revokes the refresh token with the access token, then forgets both', async () => {
  setSession({ accessToken: 'a1', refreshToken: 'r1' });
  respond = () => json(201, { loggedOut: true, everywhere: false });
  await signOut();
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/auth\/logout$/);
  assert.equal((calls[0].init.headers as Record<string, string>).authorization, 'Bearer a1');
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { refreshToken: 'r1' });
  assert.equal(getToken(), null);
});

test('an unreachable server says so', async () => {
  respond = () => {
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(get('/admin/stats'), { statusCode: 0, message: /Cannot reach the server/ });
});
