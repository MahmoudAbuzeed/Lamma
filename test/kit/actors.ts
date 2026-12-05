import { randomBytes, randomInt } from 'crypto';
import type { Test } from 'supertest';
import type { TestApp } from './app';
import { PhoneCodeStore } from '../../src/auth/phone-code.store';

export const PASSWORD = 'Passw0rd!';
export const DEV_PASSWORD = 'Passw0rd!';

export interface Actor {
  id: string;
  email: string;
  name: string;
  accessToken: string;
  refreshToken: string;
  /** Sent as X-Forwarded-For; trust proxy makes it req.ip. */
  ip: string;
  user: Record<string, any>;
}

const usedIps = new Set<string>();
/** A fresh client IP, so per-IP throttles and the signup limit see a new client. */
export function nextIp(): string {
  for (;;) {
    const b = randomBytes(3);
    const ip = `10.${b[0]}.${b[1]}.${(b[2] % 250) + 2}`;
    if (!usedIps.has(ip)) {
      usedIps.add(ip);
      return ip;
    }
  }
}

let seq = 0;
export function uniqueEmail(prefix = 'user'): string {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq}-${randomBytes(2).toString('hex')}@test.local`;
}

const usedPhones = new Set<string>();
/** A fresh Egyptian mobile number in E.164. */
export function uniquePhone(): string {
  for (;;) {
    const phone = `+2010${randomInt(10_000_000, 100_000_000)}`;
    if (!usedPhones.has(phone)) {
      usedPhones.add(phone);
      return phone;
    }
  }
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

export interface Client {
  ip: string;
  token?: string;
  get(path: string): Test;
  delete(path: string, body?: object): Test;
  post(path: string, body?: object): Test;
  put(path: string, body?: object): Test;
  patch(path: string, body?: object): Test;
}

/**
 * Request helper bound to one client identity. Paths are relative to `/api`.
 * Pass an Actor for an authenticated client, `{}` for an anonymous one.
 */
export function client(
  t: TestApp,
  who: { accessToken?: string; ip?: string } = {},
): Client {
  const ip = who.ip ?? nextIp();
  const make = (method: Method, path: string, body?: object): Test => {
    let r = t.http[method](`/api${path}`).set('X-Forwarded-For', ip);
    if (who.accessToken)
      r = r.set('Authorization', `Bearer ${who.accessToken}`);
    if (body !== undefined) r = r.send(body);
    return r;
  };
  return {
    ip,
    token: who.accessToken,
    get: (p) => make('get', p),
    delete: (p, b) => make('delete', p, b),
    post: (p, b) => make('post', p, b ?? {}),
    put: (p, b) => make('put', p, b ?? {}),
    patch: (p, b) => make('patch', p, b ?? {}),
  };
}

function toActor(body: any, ip: string): Actor {
  if (!body?.accessToken)
    throw new Error(
      `no session in response: ${JSON.stringify(body).slice(0, 300)}`,
    );
  return {
    id: body.user.id,
    email: body.user.email,
    name: body.user.name,
    accessToken: body.accessToken,
    refreshToken: body.refreshToken,
    ip,
    user: body.user,
  };
}

export interface RegisterInput {
  name?: string;
  email?: string;
  password?: string;
  locale?: string;
  country?: string;
  ip?: string;
}

/** POST /auth/register; returns the raw response plus the inputs used. */
export async function register(t: TestApp, input: RegisterInput = {}) {
  const email = input.email ?? uniqueEmail();
  const password = input.password ?? PASSWORD;
  const ip = input.ip ?? nextIp();
  const res = await client(t, { ip }).post('/auth/register', {
    name: input.name ?? 'Test User',
    email,
    password,
    ageConfirmed: true,
    ...(input.locale && { locale: input.locale }),
    ...(input.country && { country: input.country }),
  });
  return { res, email, password, ip };
}

/** Reads the mailed OTP and calls /auth/verify-otp. */
export async function verify(
  t: TestApp,
  email: string,
  ip: string,
): Promise<Actor> {
  const otp = await t.mail.lastCode(email, 'otp');
  const res = await client(t, { ip }).post('/auth/verify-otp', { email, otp });
  if (res.status !== 200 && res.status !== 201)
    throw new Error(`verify-otp ${res.status}: ${JSON.stringify(res.body)}`);
  return toActor(res.body, ip);
}

/** A brand-new verified user with its own IP. */
export async function signUp(
  t: TestApp,
  input: RegisterInput = {},
): Promise<Actor> {
  const r = await register(t, input);
  if (r.res.status !== 201)
    throw new Error(`register ${r.res.status}: ${JSON.stringify(r.res.body)}`);
  return verify(t, r.email, r.ip);
}

export async function login(
  t: TestApp,
  email: string,
  password = PASSWORD,
  ip = nextIp(),
): Promise<Actor> {
  const res = await client(t, { ip }).post('/auth/login', { email, password });
  if (res.status !== 200 && res.status !== 201)
    throw new Error(
      `login ${email} ${res.status}: ${JSON.stringify(res.body)}`,
    );
  return toActor(res.body, ip);
}

export async function guest(
  t: TestApp,
  body: { name?: string; locale?: string; country?: string } = {},
): Promise<Actor> {
  const ip = nextIp();
  const res = await client(t, { ip }).post('/auth/guest', body);
  if (res.status !== 200 && res.status !== 201)
    throw new Error(`guest ${res.status}: ${JSON.stringify(res.body)}`);
  return toActor(res.body, ip);
}

export interface PhoneSignInInput {
  /** E.164; a fresh number when omitted. */
  phone?: string;
  name?: string;
  ip?: string;
  /** A guest to carry over: its bearer and id go on the verify call. */
  guest?: Actor;
}

/** Lets a number ask for its next code without the 60-second wait. */
export async function skipPhoneCooldown(
  t: TestApp,
  phone: string,
): Promise<void> {
  await t.redis.client.del(PhoneCodeStore.keys(phone).cooldown);
}

/**
 * Signs in with a phone number: asks for a code, reads it from the fake
 * sender and confirms it. A new number becomes an account, a known one logs
 * in. The suite turns `phone_auth` on first.
 */
export async function phoneSignIn(
  t: TestApp,
  input: PhoneSignInInput = {},
): Promise<Actor & { phone: string; isNewUser: boolean }> {
  const phone = input.phone ?? uniquePhone();
  const ip = input.ip ?? input.guest?.ip ?? nextIp();
  await skipPhoneCooldown(t, phone);
  const start = await client(t, { ip }).post('/auth/phone/start', { phone });
  if (start.status !== 201)
    throw new Error(
      `phone/start ${start.status}: ${JSON.stringify(start.body)}`,
    );
  const res = await client(t, {
    ip,
    accessToken: input.guest?.accessToken,
  }).post('/auth/phone/verify', {
    phone: start.body.phone,
    otp: t.phoneCodes.lastCode(start.body.phone),
    ageConfirmed: true,
    ...(input.name && { name: input.name }),
    ...(input.guest && { guestUserId: input.guest.id }),
  });
  if (res.status !== 201)
    throw new Error(`phone/verify ${res.status}: ${JSON.stringify(res.body)}`);
  return { ...toActor(res.body, ip), phone, isNewUser: res.body.isNewUser };
}

/** The seeded admin (admin@dev.local). */
export const asAdmin = (t: TestApp) =>
  login(t, 'admin@dev.local', DEV_PASSWORD);

/** A seeded dev user: tester1..tester3. */
export const devUser = (t: TestApp, n: 1 | 2 | 3) =>
  login(t, `tester${n}@dev.local`, DEV_PASSWORD);

/**
 * Sets feature flags through the admin API and returns a restore function.
 * Call the restore in afterAll so later suites see the seeded defaults.
 */
export async function setFlags(
  t: TestApp,
  admin: Actor,
  flags: Record<string, boolean>,
): Promise<() => Promise<void>> {
  const before = new Map<string, boolean>();
  for (const f of await t.prisma.featureFlag.findMany({
    where: { key: { in: Object.keys(flags) } },
  }))
    before.set(f.key, f.enabled);
  const c = client(t, admin);
  for (const [key, enabled] of Object.entries(flags)) {
    const res = await c.put(`/admin/feature-flags/${key}`, { enabled });
    if (res.status >= 300)
      throw new Error(`flag ${key} ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return async () => {
    for (const [key, enabled] of before) {
      await c.put(`/admin/feature-flags/${key}`, { enabled });
    }
  };
}
