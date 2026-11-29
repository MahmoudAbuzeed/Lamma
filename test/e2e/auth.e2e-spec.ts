import { createLocalJWKSet, jwtVerify } from 'jose';
import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import {
  Actor,
  asAdmin,
  client,
  devUser,
  guest,
  login,
  PASSWORD,
  register,
  setFlags,
  signUp,
  uniqueEmail,
  verify,
} from '../kit/actors';
import { fakeIdToken } from '../kit/fakes/identity.fake';
import { emailHash, hashIp } from '../../src/common/utils/hash';

export const COVERS = [
  'DELETE /auth/account',
  'GET /auth/jwks',
  'GET /auth/me',
  'GET /auth/pow/challenge',
  'PATCH /auth/me',
  'POST /auth/apple/mobile',
  'POST /auth/forgot-password',
  'POST /auth/google/mobile',
  'POST /auth/guest',
  'POST /auth/guest/upgrade',
  'POST /auth/guest/upgrade/resend',
  'POST /auth/guest/upgrade/verify',
  'POST /auth/login',
  'POST /auth/logout',
  'POST /auth/refresh',
  'POST /auth/register',
  'POST /auth/resend-otp',
  'POST /auth/reset-password',
  'POST /auth/verify-otp',
  'GET /feature-flags',
];

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const anon = (t: TestApp) => client(t);

/** Public user shape returned by /auth/me and in every session. */
function expectPublicUser(u: Record<string, unknown>) {
  expect(u).toEqual(
    expect.objectContaining({
      id: expect.any(String),
      name: expect.any(String),
      locale: expect.any(String),
      isAdmin: expect.any(Boolean),
      isGuest: expect.any(Boolean),
      isEmailVerified: expect.any(Boolean),
      trustLevel: expect.any(Number),
      xp: expect.any(Number),
      coins: expect.any(Number),
      pushEnabled: expect.any(Boolean),
      leaguesEnabled: expect.any(Boolean),
      createdAt: expect.any(String),
    }),
  );
  expect(u).toHaveProperty('subscription');
  expect(u).not.toHaveProperty('password');
  expect(u).not.toHaveProperty('emailVerificationToken');
  expect(u).not.toHaveProperty('passwordResetToken');
}

function expectSession(body: Record<string, any>) {
  expect(typeof body.accessToken).toBe('string');
  expect(typeof body.refreshToken).toBe('string');
  expectPublicUser(body.user);
}

describe('auth (e2e)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  describe('POST /auth/register', () => {
    it('registers, stores locale and country, and mails a 6-digit OTP', async () => {
      const email = uniqueEmail('reg');
      const res = await anon(t).post('/auth/register', {
        name: 'Smoke',
        email,
        password: PASSWORD,
        locale: 'ar-EG',
        country: 'eg',
        ageConfirmed: true,
      });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        message: expect.any(String),
        email,
        requiresVerification: true,
      });
      expect(await t.mail.lastCode(email, 'otp')).toMatch(/^\d{6}$/);
      expect(t.mail.sent.find((m) => m.to === email)?.locale).toBe('ar-EG');
      const row = await t.prisma.user.findUniqueOrThrow({ where: { email } });
      expect(row).toMatchObject({
        locale: 'ar-EG',
        country: 'EG',
        isEmailVerified: false,
      });
      expect(row.ageConfirmedAt).toBeInstanceOf(Date);
      expect(row.password).not.toBe(PASSWORD);
    });

    it('refuses registration without the age confirmation', async () => {
      const res = await anon(t)
        .post('/auth/register', {
          name: 'Hard',
          email: uniqueEmail(),
          password: PASSWORD,
        })
        .set('Accept-Language', 'en');
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
      expect(res.body.details.join(' ')).toMatch(/13/);
    });

    it('rejects an unknown body field', async () => {
      const res = await anon(t).post('/auth/register', {
        name: 'X',
        email: uniqueEmail(),
        password: PASSWORD,
        ageConfirmed: true,
        isAdmin: true,
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });

    it.each([
      ['short', 'Ab1'],
      ['no digit', 'Password'],
      ['no letter', '12345678'],
    ])('rejects a weak password (%s)', async (_l, password) => {
      const res = await anon(t).post('/auth/register', {
        name: 'Weak',
        email: uniqueEmail(),
        password,
        ageConfirmed: true,
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });

    it('rejects a duplicate email, including a normalized alias', async () => {
      const base = `dup${Date.now()}`;
      const first = await register(t, { email: `${base}@gmail.com` });
      expect(first.res.status).toBe(201);
      const again = await register(t, { email: `${base}@gmail.com` });
      expect(again.res.status).toBe(409);
      expect(again.res.body.code).toBe('EMAIL_ALREADY_REGISTERED');
      const alias = await register(t, { email: `${base}+x@googlemail.com` });
      expect(alias.res.status).toBe(409);
    });

    it('rejects a disposable email', async () => {
      const r = await register(t, { email: `x${Date.now()}@mailinator.com` });
      expect(r.res.status).toBe(400);
      expect(r.res.body.code).toBe('DISPOSABLE_EMAIL');
    });
  });

  describe('GET /auth/pow/challenge', () => {
    it('reports disabled when no PoW secret is configured', async () => {
      const res = await anon(t).get('/auth/pow/challenge');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ enabled: false });
    });
  });

  describe('POST /auth/verify-otp', () => {
    it('verifies with the mailed code and returns a session', async () => {
      const r = await register(t);
      const otp = await t.mail.lastCode(r.email, 'otp');
      const res = await client(t, { ip: r.ip }).post('/auth/verify-otp', {
        email: r.email,
        otp,
      });
      expect(res.status).toBe(201);
      expectSession(res.body);
      expect(res.body.user).toMatchObject({
        email: r.email,
        isEmailVerified: true,
        isGuest: false,
      });
      expect(t.mail.count(r.email, 'welcome')).toBe(1);
      const again = await client(t).post('/auth/verify-otp', {
        email: r.email,
        otp,
      });
      expect(again.status).toBe(400);
      expect(again.body.code).toBe('OTP_INVALID');
    });

    it('locks after five wrong codes, even for the right one', async () => {
      const r = await register(t);
      const otp = await t.mail.lastCode(r.email, 'otp');
      const wrong = otp === '000000' ? '111111' : '000000';
      for (let i = 0; i < 5; i++) {
        const res = await client(t).post('/auth/verify-otp', {
          email: r.email,
          otp: wrong,
        });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('OTP_INVALID');
      }
      const locked = await client(t).post('/auth/verify-otp', {
        email: r.email,
        otp,
      });
      expect(locked.status).toBe(403);
      expect(locked.body).toMatchObject({
        code: 'OTP_LOCKED',
        params: { mins: 15 },
      });
    });

    it('rejects an unknown email, a malformed code and unknown fields', async () => {
      const unknown = await anon(t).post('/auth/verify-otp', {
        email: uniqueEmail(),
        otp: '123456',
      });
      expect(unknown.status).toBe(400);
      expect(unknown.body.code).toBe('OTP_INVALID');
      const short = await anon(t).post('/auth/verify-otp', {
        email: uniqueEmail(),
        otp: '123',
      });
      expect(short.body.code).toBe('VALIDATION');
      const extra = await anon(t).post('/auth/verify-otp', {
        email: uniqueEmail(),
        otp: '123456',
        x: 1,
      });
      expect(extra.status).toBe(400);
      expect(extra.body.code).toBe('VALIDATION');
    });
  });

  describe('POST /auth/resend-otp', () => {
    it('mails a fresh code that verifies', async () => {
      const r = await register(t);
      const before = t.mail.count(r.email, 'otp');
      const res = await anon(t).post('/auth/resend-otp', { email: r.email });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ message: expect.any(String) });
      await wait(50);
      expect(t.mail.count(r.email, 'otp')).toBe(before + 1);
      await expect(verify(t, r.email, r.ip)).resolves.toMatchObject({
        email: r.email,
      });
    });

    it('answers generically for an unknown email, differently once verified', async () => {
      const unknown = await anon(t).post('/auth/resend-otp', {
        email: uniqueEmail(),
      });
      expect(unknown.status).toBe(201);
      const a = await signUp(t);
      const verified = await anon(t).post('/auth/resend-otp', {
        email: a.email,
      });
      expect(verified.status).toBe(201);
      expect(verified.body.message).not.toBe(unknown.body.message);
      expect(t.mail.count(a.email, 'otp')).toBe(1);
    });

    it('rejects an unknown field', async () => {
      const res = await anon(t).post('/auth/resend-otp', {
        email: uniqueEmail(),
        name: 'x',
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });
  });

  describe('POST /auth/login', () => {
    it('logs a dev user in', async () => {
      const res = await anon(t).post('/auth/login', {
        email: 'tester1@dev.local',
        password: PASSWORD,
      });
      expect(res.status).toBe(201);
      expectSession(res.body);
      expect(res.body.user.email).toBe('tester1@dev.local');
    });

    it('rejects a wrong password with 401 INVALID_CREDENTIALS', async () => {
      const res = await anon(t).post('/auth/login', {
        email: 'tester1@dev.local',
        password: 'nope',
      });
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('INVALID_CREDENTIALS');
      // Clear the failed-attempt counter on the shared dev user.
      await login(t, 'tester1@dev.local');
    });

    it('treats an unknown email and a guest placeholder email alike', async () => {
      const g = await guest(t);
      const row = await t.prisma.user.findUniqueOrThrow({
        where: { id: g.id },
      });
      for (const email of [uniqueEmail(), row.email]) {
        const res = await anon(t).post('/auth/login', {
          email,
          password: PASSWORD,
        });
        expect(res.status).toBe(401);
        expect(res.body.code).toBe('INVALID_CREDENTIALS');
      }
    });

    it('is one account whatever the capitals: sign-up, code, login and reset', async () => {
      const lower = uniqueEmail('caps');
      const typed = `  ${lower[0].toUpperCase()}${lower.slice(1).replace('@test.local', '@Test.Local')} `;
      const r = await register(t, { email: typed });
      expect(r.res.status).toBe(201);
      expect(r.res.body.email).toBe(lower);
      const verified = await anon(t).post('/auth/verify-otp', {
        email: typed.toUpperCase(),
        otp: await t.mail.lastCode(lower, 'otp'),
      });
      expect(verified.status).toBe(201);
      expect(verified.body.user.email).toBe(lower);

      for (const email of [lower, typed, lower.toUpperCase()]) {
        const res = await anon(t).post('/auth/login', {
          email,
          password: PASSWORD,
        });
        expect([email, res.status]).toEqual([email, 201]);
        expect(res.body.user.id).toBe(verified.body.user.id);
      }

      const again = await register(t, { email: lower.toUpperCase() });
      expect(again.res.status).toBe(409);
      expect(again.res.body.code).toBe('EMAIL_ALREADY_REGISTERED');

      await anon(t).post('/auth/forgot-password', { email: typed });
      const reset = await anon(t).post('/auth/reset-password', {
        email: lower.toUpperCase(),
        code: await t.mail.lastCode(lower, 'reset'),
        password: 'NewPassw0rd',
      });
      expect(reset.status).toBe(201);
      await expect(login(t, typed, 'NewPassw0rd')).resolves.toMatchObject({
        id: verified.body.user.id,
      });
    });

    it('sends an unverified user back to verification with a new code', async () => {
      const r = await register(t);
      const before = t.mail.count(r.email, 'otp');
      const res = await anon(t).post('/auth/login', {
        email: r.email,
        password: r.password,
      });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        requiresVerification: true,
        email: r.email,
        message: expect.any(String),
      });
      await wait(50);
      expect(t.mail.count(r.email, 'otp')).toBe(before + 1);
    });

    it('locks the account after five wrong passwords and mails the user', async () => {
      const a = await signUp(t);
      for (let i = 0; i < 5; i++) {
        const res = await client(t).post('/auth/login', {
          email: a.email,
          password: 'wrong-pass1',
        });
        expect(res.status).toBe(401);
      }
      const locked = await client(t).post('/auth/login', {
        email: a.email,
        password: PASSWORD,
      });
      expect(locked.status).toBe(403);
      expect(locked.body.code).toBe('ACCOUNT_LOCKED');
      expect(locked.body.params.mins).toBe(15);
      await wait(50);
      expect(t.mail.count(a.email, 'locked')).toBe(1);
    });

    it('refuses a banned user with the suspension error', async () => {
      const a = await signUp(t);
      await t.prisma.user.update({
        where: { id: a.id },
        data: { isBanned: true, banReason: 'cheating' },
      });
      const res = await anon(t).post('/auth/login', {
        email: a.email,
        password: PASSWORD,
      });
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({
        code: 'ACCOUNT_SUSPENDED_REASON',
        params: { reason: 'cheating' },
      });
      expect(res.body.accessToken).toBeUndefined();
      const wrong = await anon(t).post('/auth/login', {
        email: a.email,
        password: 'wrong-pass1',
      });
      expect(wrong.status).toBe(401);
    });

    it('rejects an unknown field and a malformed email', async () => {
      const extra = await anon(t).post('/auth/login', {
        email: 'tester1@dev.local',
        password: PASSWORD,
        remember: true,
      });
      expect(extra.status).toBe(400);
      expect(extra.body.code).toBe('VALIDATION');
      const bad = await anon(t).post('/auth/login', {
        email: 'not-an-email',
        password: PASSWORD,
      });
      expect(bad.body.code).toBe('VALIDATION');
    });
  });

  describe('POST /auth/refresh', () => {
    it('rotates: the used refresh token is rejected', async () => {
      const a = await signUp(t);
      const rot = await anon(t).post('/auth/refresh', {
        refreshToken: a.refreshToken,
      });
      expect(rot.status).toBe(201);
      expectSession(rot.body);
      expect(rot.body.refreshToken).not.toBe(a.refreshToken);
      const reuse = await anon(t).post('/auth/refresh', {
        refreshToken: a.refreshToken,
      });
      expect(reuse.status).toBe(401);
      expect(reuse.body.code).toBe('REFRESH_REVOKED');
      const me = await client(t, { accessToken: rot.body.accessToken }).get(
        '/auth/me',
      );
      expect(me.status).toBe(200);
    });

    it('rejects an access token, garbage, and a banned user', async () => {
      const a = await signUp(t);
      const access = await anon(t).post('/auth/refresh', {
        refreshToken: a.accessToken,
      });
      expect(access.status).toBe(401);
      expect(access.body.code).toBe('REFRESH_NOT_REFRESH');
      const junk = await anon(t).post('/auth/refresh', {
        refreshToken: 'not.a.jwt',
      });
      expect(junk.status).toBe(401);
      expect(junk.body.code).toBe('REFRESH_INVALID');
      await t.prisma.user.update({
        where: { id: a.id },
        data: { isBanned: true },
      });
      const banned = await anon(t).post('/auth/refresh', {
        refreshToken: a.refreshToken,
      });
      expect(banned.status).toBe(401);
      expect(banned.body.code).toBe('UNAUTHORIZED');
    });

    it('requires the refreshToken field and nothing else', async () => {
      const missing = await anon(t).post('/auth/refresh', {});
      expect(missing.status).toBe(400);
      expect(missing.body.code).toBe('VALIDATION');
      const extra = await anon(t).post('/auth/refresh', {
        refreshToken: 'x',
        y: 1,
      });
      expect(extra.body.code).toBe('VALIDATION');
    });
  });

  describe('POST /auth/logout', () => {
    it('revokes the given refresh token', async () => {
      const a = await signUp(t);
      const out = await client(t, a).post('/auth/logout', {
        refreshToken: a.refreshToken,
      });
      expect(out.status).toBe(201);
      expect(out.body).toEqual({ loggedOut: true, everywhere: false });
      const after = await anon(t).post('/auth/refresh', {
        refreshToken: a.refreshToken,
      });
      expect(after.status).toBe(401);
      expect(after.body.code).toBe('REFRESH_REVOKED');
    });

    it('cannot revoke another user’s refresh token', async () => {
      const a = await signUp(t);
      const b = await signUp(t);
      await client(t, a).post('/auth/logout', { refreshToken: b.refreshToken });
      const still = await anon(t).post('/auth/refresh', {
        refreshToken: b.refreshToken,
      });
      expect(still.status).toBe(201);
    });

    it('everywhere: kills older refresh and access tokens; a new login works', async () => {
      const a = await signUp(t);
      await wait(1_100);
      const b = await login(t, a.email);
      const every = await client(t, b).post('/auth/logout', {
        everywhere: true,
      });
      expect(every.status).toBe(201);
      expect(every.body).toEqual({ loggedOut: true, everywhere: true });

      for (const s of [a, b]) {
        const r = await anon(t).post('/auth/refresh', {
          refreshToken: s.refreshToken,
        });
        expect(r.status).toBe(401);
        expect(r.body.code).toBe('SESSION_SIGNED_OUT');
        const me = await client(t, s).get('/auth/me');
        expect(me.status).toBe(401);
        expect(me.body.code).toBe('SESSION_SIGNED_OUT');
      }

      await wait(1_100);
      const c = await login(t, a.email);
      expect((await client(t, c).get('/auth/me')).status).toBe(200);
      const alive = await anon(t).post('/auth/refresh', {
        refreshToken: c.refreshToken,
      });
      expect(alive.status).toBe(201);
    });

    it('requires a token and rejects unknown fields', async () => {
      const none = await anon(t).post('/auth/logout', {});
      expect(none.status).toBe(401);
      const a = await signUp(t);
      const extra = await client(t, a).post('/auth/logout', { all: true });
      expect(extra.status).toBe(400);
      expect(extra.body.code).toBe('VALIDATION');
    });
  });

  describe('GET /auth/me', () => {
    let a: Actor;
    beforeAll(async () => {
      a = await signUp(t, { name: 'Me Myself' });
    });

    it('returns the public profile', async () => {
      const res = await client(t, a).get('/auth/me');
      expect(res.status).toBe(200);
      expectPublicUser(res.body);
      expect(res.body).toMatchObject({
        id: a.id,
        email: a.email,
        name: 'Me Myself',
        isGuest: false,
        subscription: null,
      });
    });

    it('401s without a token, with a garbage token, and with a refresh token', async () => {
      const none = await anon(t).get('/auth/me');
      expect(none.status).toBe(401);
      expect(none.body.code).toBe('UNAUTHORIZED');
      const junk = await client(t, { accessToken: 'abc.def.ghi' }).get(
        '/auth/me',
      );
      expect(junk.status).toBe(401);
      const refresh = await client(t, { accessToken: a.refreshToken }).get(
        '/auth/me',
      );
      expect(refresh.status).toBe(401);
      expect(refresh.body.code).toBe('REFRESH_AS_ACCESS');
    });

    it('403s a live token once the user is banned', async () => {
      const b = await signUp(t);
      await t.prisma.user.update({
        where: { id: b.id },
        data: { isBanned: true },
      });
      const res = await client(t, b).get('/auth/me');
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('ACCOUNT_SUSPENDED');
    });
  });

  describe('PATCH /auth/me', () => {
    it('updates profile fields; legacy ar-SA is stored as ar', async () => {
      const a = await signUp(t);
      const username = `u_${Date.now().toString(36)}`;
      const res = await client(t, a).patch('/auth/me', {
        username,
        bio: 'hi',
        locale: 'ar-SA',
        country: 'sa',
        timezone: 'Asia/Riyadh',
        pushEnabled: false,
        leaguesEnabled: false,
      });
      expect(res.status).toBe(200);
      expectPublicUser(res.body);
      expect(res.body).toMatchObject({
        username,
        bio: 'hi',
        locale: 'ar',
        country: 'SA',
        timezone: 'Asia/Riyadh',
        pushEnabled: false,
        leaguesEnabled: false,
      });
      expect((await client(t, a).get('/auth/me')).body.locale).toBe('ar');
    });

    it('refuses a username someone else has', async () => {
      const a = await signUp(t);
      const b = await signUp(t);
      const username = `t_${Date.now().toString(36)}`;
      await client(t, a).patch('/auth/me', { username });
      const res = await client(t, b).patch('/auth/me', { username });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('USERNAME_TAKEN');
      const own = await client(t, a).patch('/auth/me', { username });
      expect(own.status).toBe(200);
    });

    it('validates fields, rejects unknown ones and requires a token', async () => {
      const a = await signUp(t);
      for (const body of [
        { username: 'Has Spaces' },
        { locale: 'fr' },
        { isAdmin: true },
        { email: 'x@y.z' },
      ]) {
        const res = await client(t, a).patch('/auth/me', body);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION');
      }
      expect((await anon(t).patch('/auth/me', { bio: 'x' })).status).toBe(401);
      const row = await t.prisma.user.findUniqueOrThrow({
        where: { id: a.id },
      });
      expect(row.isAdmin).toBe(false);
    });
  });

  describe('POST /auth/guest', () => {
    it('creates a guest session; /auth/me hides the placeholder email', async () => {
      const res = await anon(t).post('/auth/guest', {
        name: 'ضيف',
        locale: 'ar-EG',
      });
      expect(res.status).toBe(201);
      expectSession(res.body);
      expect(res.body.user).toMatchObject({
        name: 'ضيف',
        locale: 'ar-EG',
        isGuest: true,
        email: null,
      });
      const me = await client(t, { accessToken: res.body.accessToken }).get(
        '/auth/me',
      );
      expect(me.status).toBe(200);
      expect(me.body).toMatchObject({ isGuest: true, email: null });
    });

    it('numbers a guest who sends no name, in the guest’s language', async () => {
      const en = await anon(t).post('/auth/guest', { locale: 'en' });
      expect(en.status).toBe(201);
      expect(en.body.user.name).toMatch(/^Guest [1-9]\d{3}$/);
      const ar = await anon(t).post('/auth/guest', { locale: 'ar' });
      expect(ar.body.user.name).toMatch(/^ضيف [1-9]\d{3}$/);
    });

    it('rejects an unknown field', async () => {
      const res = await anon(t).post('/auth/guest', { name: 'g', admin: 1 });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION');
    });

    it('is refused while guest_play is off', async () => {
      const admin = await asAdmin(t);
      const restore = await setFlags(t, admin, { guest_play: false });
      try {
        await t.flags.refreshCache();
        const res = await anon(t).post('/auth/guest', {});
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('GUEST_PLAY_OFF');
      } finally {
        await restore();
        await t.flags.refreshCache();
      }
      expect((await anon(t).post('/auth/guest', {})).status).toBe(201);
    });
  });

  describe('guest → email account', () => {
    const body = (email: string, over: object = {}) => ({
      name: 'Omar',
      email,
      password: PASSWORD,
      ageConfirmed: true,
      ...over,
    });
    const signups = (ip: string) =>
      t.prisma.signupAttempt.count({ where: { ipHash: hashIp(ip) } });

    it('keeps the id and the progress, and the old tokens keep working', async () => {
      const g = await guest(t, { locale: 'ar-EG' });
      await t.prisma.user.update({ where: { id: g.id }, data: { xp: 70 } });
      const email = uniqueEmail('up');
      const before = await signups(g.ip);

      const asked = await client(t, g).post('/auth/guest/upgrade', body(email));
      expect(asked.status).toBe(201);
      expect(asked.body).toEqual({
        message: expect.any(String),
        email,
        requiresVerification: true,
      });
      // Nothing exists under the email until the code is confirmed.
      expect(await t.prisma.user.findUnique({ where: { email } })).toBeNull();
      expect((await client(t, g).get('/auth/me')).body.isGuest).toBe(true);

      const otp = await t.mail.lastCode(email, 'otp');
      const done = await client(t, g).post('/auth/guest/upgrade/verify', {
        otp,
      });
      expect(done.status).toBe(201);
      expectSession(done.body);
      expect(done.body.user).toMatchObject({
        id: g.id,
        email,
        name: 'Omar',
        isGuest: false,
        isEmailVerified: true,
        xp: 70,
        locale: 'ar-EG',
      });
      const row = await t.prisma.user.findUniqueOrThrow({
        where: { id: g.id },
      });
      expect(row.ageConfirmedAt).toBeInstanceOf(Date);
      // The guest was free; the account it became is what the IP limit counts.
      expect(await signups(g.ip)).toBe(before + 1);
      expect(t.mail.count(email, 'welcome')).toBe(1);

      const old = await client(t, g).get('/auth/me');
      expect(old.status).toBe(200);
      expect(old.body).toMatchObject({ id: g.id, email, isGuest: false });
      expect((await login(t, email)).id).toBe(g.id);

      const again = await client(t, g).post('/auth/guest/upgrade/verify', {
        otp,
      });
      expect([again.status, again.body.code]).toEqual([403, 'NOT_A_GUEST']);
    });

    it('is for guests only and needs the guest session', async () => {
      const email = uniqueEmail('up');
      for (const path of [
        '/auth/guest/upgrade',
        '/auth/guest/upgrade/verify',
        '/auth/guest/upgrade/resend',
      ])
        expect((await anon(t).post(path, body(email))).status).toBe(401);
      const member = await signUp(t);
      const asked = await client(t, member).post(
        '/auth/guest/upgrade',
        body(email),
      );
      expect([asked.status, asked.body.code]).toEqual([403, 'NOT_A_GUEST']);
      const verify = await client(t, member).post(
        '/auth/guest/upgrade/verify',
        {
          otp: '123456',
        },
      );
      expect([verify.status, verify.body.code]).toEqual([403, 'NOT_A_GUEST']);
      const resend = await client(t, member).post('/auth/guest/upgrade/resend');
      expect([resend.status, resend.body.code]).toEqual([403, 'NOT_A_GUEST']);
    });

    it('validates like register and refuses a taken or disposable email', async () => {
      const g = await guest(t);
      const taken = await signUp(t);
      const c = client(t, g);
      for (const bad of [
        body(uniqueEmail(), { password: 'short1' }),
        body(uniqueEmail(), { password: 'nodigitshere' }),
        body(uniqueEmail(), { ageConfirmed: false }),
        body(uniqueEmail(), { name: 'x' }),
        body('not-an-email'),
        body(uniqueEmail(), { turnstileToken: 't' }),
      ]) {
        await resetThrottles(t);
        const res = await c.post('/auth/guest/upgrade', bad);
        expect([res.status, res.body.code]).toEqual([400, 'VALIDATION']);
      }
      await resetThrottles(t);
      const dup = await c.post('/auth/guest/upgrade', body(taken.email));
      expect([dup.status, dup.body.code]).toEqual([
        409,
        'EMAIL_ALREADY_REGISTERED',
      ]);
      const disposable = await c.post(
        '/auth/guest/upgrade',
        body(`x-${Date.now()}@mailinator.com`),
      );
      expect([disposable.status, disposable.body.code]).toEqual([
        400,
        'DISPOSABLE_EMAIL',
      ]);
      const short = await c.post('/auth/guest/upgrade/verify', { otp: '123' });
      expect(short.body.code).toBe('VALIDATION');
    });

    it('a corrected email leaves nothing behind for the mistyped one', async () => {
      const g = await guest(t);
      const typo = uniqueEmail('typo');
      const right = uniqueEmail('right');
      await client(t, g).post('/auth/guest/upgrade', body(typo));
      const stale = await t.mail.lastCode(typo, 'otp');
      await client(t, g).post('/auth/guest/upgrade', body(right));
      const otp = await t.mail.lastCode(right, 'otp');
      if (stale !== otp) {
        const res = await client(t, g).post('/auth/guest/upgrade/verify', {
          otp: stale,
        });
        expect(res.body.code).toBe('OTP_INVALID');
      }
      const done = await client(t, g).post('/auth/guest/upgrade/verify', {
        otp,
      });
      expect(done.body.user).toMatchObject({ id: g.id, email: right });
      expect(
        await t.prisma.user.findUnique({ where: { email: typo } }),
      ).toBeNull();
      // The mistyped address is free for whoever owns it.
      expect((await register(t, { email: typo })).res.status).toBe(201);
    });

    it('resend mails a new code that verifies; without a request it mails nothing', async () => {
      const g = await guest(t);
      const idle = await client(t, g).post('/auth/guest/upgrade/resend');
      expect(idle.status).toBe(201);
      const email = uniqueEmail('up');
      await client(t, g).post('/auth/guest/upgrade', body(email));
      await t.mail.lastCode(email, 'otp');
      const res = await client(t, g).post('/auth/guest/upgrade/resend');
      expect(res.status).toBe(201);
      for (let i = 0; i < 100 && t.mail.count(email, 'otp') < 2; i++)
        await wait(20);
      expect(t.mail.count(email, 'otp')).toBe(2);
      const otp = await t.mail.lastCode(email, 'otp');
      const done = await client(t, g).post('/auth/guest/upgrade/verify', {
        otp,
      });
      expect(done.body.user).toMatchObject({ id: g.id, email });
    });

    it('locks after five wrong codes, even for the right one', async () => {
      const g = await guest(t);
      const email = uniqueEmail('up');
      await client(t, g).post('/auth/guest/upgrade', body(email));
      const otp = await t.mail.lastCode(email, 'otp');
      const wrong = otp === '000000' ? '111111' : '000000';
      for (let i = 0; i < 5; i++) {
        const res = await client(t, g).post('/auth/guest/upgrade/verify', {
          otp: wrong,
        });
        expect([res.status, res.body.code]).toEqual([400, 'OTP_INVALID']);
        await resetThrottles(t);
      }
      const locked = await client(t, g).post('/auth/guest/upgrade/verify', {
        otp,
      });
      expect([locked.status, locked.body.code]).toEqual([403, 'OTP_LOCKED']);
      expect((await client(t, g).get('/auth/me')).body.isGuest).toBe(true);
    });

    it('answers 409 at the code when someone registered the email meanwhile', async () => {
      const g = await guest(t);
      const email = uniqueEmail('race');
      await client(t, g).post('/auth/guest/upgrade', body(email));
      const otp = await t.mail.lastCode(email, 'otp');
      expect((await register(t, { email })).res.status).toBe(201);
      const res = await client(t, g).post('/auth/guest/upgrade/verify', {
        otp,
      });
      expect([res.status, res.body.code]).toEqual([
        409,
        'EMAIL_ALREADY_REGISTERED',
      ]);
      expect((await client(t, g).get('/auth/me')).body.isGuest).toBe(true);
    });

    it('Google after an abandoned email attempt still upgrades the guest in place', async () => {
      const g = await guest(t);
      const email = uniqueEmail('abandon');
      await client(t, g).post('/auth/guest/upgrade', body(email));
      const res = await client(t, g).post('/auth/google/mobile', {
        idToken: fakeIdToken({ sub: `g-ab-${Date.now()}`, email }),
        guestUserId: g.id,
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        isNewUser: true,
        user: { id: g.id, email, isGuest: false },
      });
    });

    it('the open verify-otp route cannot count attempts against a guest', async () => {
      const g = await guest(t);
      const placeholder = `guest+${g.id}@guest.invalid`;
      for (let i = 0; i < 6; i++) {
        const res = await anon(t).post('/auth/verify-otp', {
          email: placeholder,
          otp: '000000',
        });
        expect([res.status, res.body.code]).toEqual([400, 'OTP_INVALID']);
      }
      const row = await t.prisma.user.findUniqueOrThrow({
        where: { id: g.id },
      });
      expect([row.failedOtpAttempts, row.otpLockedUntil]).toEqual([0, null]);
    });
  });

  describe('DELETE /auth/account', () => {
    const confirmation = 'DELETE MY ACCOUNT';

    it('deletes a guest without a tombstone', async () => {
      const g = await guest(t, { name: 'ضيف', locale: 'ar-EG' });
      const res = await client(t, g).delete('/auth/account', { confirmation });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ deleted: true });
      expect(
        await t.prisma.user.findUnique({ where: { id: g.id } }),
      ).toBeNull();
      expect((await client(t, g).get('/auth/me')).status).toBe(401);
    });

    it('deletes a user, records a tombstone and mails them', async () => {
      const a = await signUp(t);
      const res = await client(t, a).delete('/auth/account', { confirmation });
      expect(res.status).toBe(200);
      const stone = await t.prisma.identityTombstone.findUnique({
        where: { emailHash: emailHash(a.email) },
      });
      expect(stone?.deleteCount).toBe(1);
      expect(stone?.lastIpHash).toBeTruthy();
      await wait(50);
      expect(t.mail.count(a.email, 'deleted')).toBe(1);
      const relogin = await anon(t).post('/auth/login', {
        email: a.email,
        password: PASSWORD,
      });
      expect(relogin.status).toBe(401);
    });

    it('needs the exact confirmation, no extra fields, and a token', async () => {
      const a = await signUp(t);
      for (const body of [
        {},
        { confirmation: 'delete my account' },
        { confirmation, now: true },
      ]) {
        const res = await client(t, a).delete('/auth/account', body);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION');
      }
      expect(
        (await anon(t).delete('/auth/account', { confirmation })).status,
      ).toBe(401);
      expect(await t.prisma.user.findUnique({ where: { id: a.id } })).not.toBe(
        null,
      );
    });
  });

  describe('password reset', () => {
    it('forgot-password mails a code; reset-password sets the new password', async () => {
      const a = await signUp(t);
      const res = await anon(t).post('/auth/forgot-password', {
        email: a.email,
      });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ message: expect.any(String) });
      const code = await t.mail.lastCode(a.email, 'reset');
      const reset = await anon(t).post('/auth/reset-password', {
        email: a.email,
        code,
        password: 'NewPassw0rd',
      });
      expect(reset.status).toBe(201);
      expect(reset.body).toEqual({ message: expect.any(String) });
      await wait(50);
      expect(t.mail.count(a.email, 'password-changed')).toBe(1);
      const old = await anon(t).post('/auth/login', {
        email: a.email,
        password: PASSWORD,
      });
      expect(old.status).toBe(401);
      await expect(login(t, a.email, 'NewPassw0rd')).resolves.toMatchObject({
        id: a.id,
      });
      const reuse = await anon(t).post('/auth/reset-password', {
        email: a.email,
        code,
        password: 'OtherPassw0rd',
      });
      expect(reuse.status).toBe(400);
      expect(reuse.body.code).toBe('OTP_INVALID');
    });

    it('forgot-password answers the same for unknown emails and guests', async () => {
      const unknown = await anon(t).post('/auth/forgot-password', {
        email: uniqueEmail(),
      });
      const a = await signUp(t);
      const known = await anon(t).post('/auth/forgot-password', {
        email: a.email,
      });
      expect(unknown.status).toBe(201);
      expect(unknown.body).toEqual(known.body);
      const extra = await anon(t).post('/auth/forgot-password', {
        email: a.email,
        x: 1,
      });
      expect(extra.status).toBe(400);
      expect(extra.body.code).toBe('VALIDATION');
    });

    it('locks reset after five wrong codes so it cannot be brute-forced', async () => {
      const a = await signUp(t);
      await anon(t).post('/auth/forgot-password', { email: a.email });
      const code = await t.mail.lastCode(a.email, 'reset');
      const wrong = code === '000000' ? '111111' : '000000';
      for (let i = 0; i < 5; i++) {
        const res = await client(t).post('/auth/reset-password', {
          email: a.email,
          code: wrong,
          password: 'NewPassw0rd',
        });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('OTP_INVALID');
      }
      const locked = await client(t).post('/auth/reset-password', {
        email: a.email,
        code,
        password: 'NewPassw0rd',
      });
      expect(locked.status).toBe(403);
      expect(locked.body).toMatchObject({
        code: 'OTP_LOCKED',
        params: { mins: 15 },
      });
      await expect(login(t, a.email)).resolves.toMatchObject({ id: a.id });
    });

    it('reset-password validates the body', async () => {
      for (const body of [
        { email: uniqueEmail(), code: '12345', password: 'NewPassw0rd' },
        { email: uniqueEmail(), code: '123456', password: 'short' },
        { email: uniqueEmail(), code: '123456', password: 'NewPassw0rd', x: 1 },
      ]) {
        const res = await anon(t).post('/auth/reset-password', body);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION');
      }
      const unknown = await anon(t).post('/auth/reset-password', {
        email: uniqueEmail(),
        code: '123456',
        password: 'NewPassw0rd',
      });
      expect(unknown.status).toBe(400);
      expect(unknown.body.code).toBe('OTP_INVALID');
    });
  });

  describe('POST /auth/google/mobile', () => {
    const idToken = (p: { sub: string; email: string; name?: string }) =>
      fakeIdToken(p);

    it('creates a verified user, then signs the same user in', async () => {
      const email = uniqueEmail('google');
      const sub = `g-${Date.now()}`;
      const first = await anon(t).post('/auth/google/mobile', {
        idToken: idToken({ sub, email, name: 'Goo Gle' }),
        ageConfirmed: true,
      });
      expect(first.status).toBe(201);
      expectSession(first.body);
      expect(first.body.isNewUser).toBe(true);
      expect(first.body.user).toMatchObject({
        email,
        name: 'Goo Gle',
        isEmailVerified: true,
      });
      const row = await t.prisma.user.findUniqueOrThrow({ where: { email } });
      expect(row.googleId).toBe(sub);
      expect(row.ageConfirmedAt).toBeInstanceOf(Date);
      const second = await anon(t).post('/auth/google/mobile', {
        idToken: idToken({ sub, email }),
      });
      expect(second.status).toBe(201);
      expect(second.body.isNewUser).toBe(false);
      expect(second.body.user.id).toBe(first.body.user.id);
    });

    it('links Google to an existing password account with the same email', async () => {
      const a = await signUp(t);
      const res = await anon(t).post('/auth/google/mobile', {
        idToken: idToken({ sub: `g-link-${Date.now()}`, email: a.email }),
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ isNewUser: false, user: { id: a.id } });
      const relogin = await anon(t).post('/auth/login', {
        email: a.email,
        password: PASSWORD,
      });
      expect(relogin.status).toBe(201);
    });

    it('voids the password of an unconfirmed sign-up with the same email', async () => {
      const r = await register(t);
      expect(r.res.status).toBe(201);
      const res = await anon(t).post('/auth/google/mobile', {
        idToken: idToken({ sub: `g-pre-${Date.now()}`, email: r.email }),
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        isNewUser: false,
        user: { email: r.email, isEmailVerified: true },
      });
      const byPassword = await anon(t).post('/auth/login', {
        email: r.email,
        password: r.password,
      });
      expect([byPassword.status, byPassword.body.code]).toEqual([
        401,
        'INVALID_CREDENTIALS',
      ]);
    });

    it("upgrades a guest in place, with the guest's bearer, so its id is kept", async () => {
      const g = await guest(t);
      const email = uniqueEmail('upgrade');
      const res = await client(t, g).post('/auth/google/mobile', {
        idToken: idToken({ sub: `g-up-${Date.now()}`, email }),
        guestUserId: g.id,
      });
      expect(res.status).toBe(201);
      expect(res.body.user).toMatchObject({
        id: g.id,
        email,
        isGuest: false,
      });
    });

    it('does not take over a guest whose bearer is not on the request', async () => {
      const g = await guest(t);
      const other = await guest(t);
      for (const who of [{}, other, { accessToken: 'not-a-jwt' }]) {
        const email = uniqueEmail('steal');
        const res = await client(t, who).post('/auth/google/mobile', {
          idToken: idToken({ sub: `g-st-${Date.now()}-${email}`, email }),
          guestUserId: g.id,
        });
        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({ isNewUser: true });
        expect(res.body.user.id).not.toBe(g.id);
      }
      const row = await t.prisma.user.findUniqueOrThrow({
        where: { id: g.id },
      });
      expect([row.isGuest, row.googleId]).toEqual([true, null]);
      expect((await client(t, other).get('/auth/me')).body.isGuest).toBe(true);
    });

    it('rejects an invalid or unverified token', async () => {
      const bad = await anon(t).post('/auth/google/mobile', {
        idToken: 'x'.repeat(40),
      });
      expect(bad.status).toBe(401);
      expect(bad.body.code).toBe('GOOGLE_TOKEN_INVALID');
      const unverified = await anon(t).post('/auth/google/mobile', {
        idToken: fakeIdToken({
          sub: 's',
          email: uniqueEmail(),
          emailVerified: false,
        }),
      });
      expect(unverified.status).toBe(401);
      expect(unverified.body.code).toBe('GOOGLE_EMAIL_UNVERIFIED');
    });

    it('refuses a banned user with the suspension error', async () => {
      const email = uniqueEmail('banned');
      const sub = `g-ban-${Date.now()}`;
      const first = await anon(t).post('/auth/google/mobile', {
        idToken: idToken({ sub, email }),
      });
      await t.prisma.user.update({
        where: { id: first.body.user.id },
        data: { isBanned: true, banReason: 'spam' },
      });
      const res = await anon(t).post('/auth/google/mobile', {
        idToken: idToken({ sub, email }),
      });
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({
        code: 'ACCOUNT_SUSPENDED_REASON',
        params: { reason: 'spam' },
      });
      expect(res.body.accessToken).toBeUndefined();
    });

    it('validates the body', async () => {
      for (const body of [
        { idToken: 'short' },
        {
          idToken: idToken({ sub: 's', email: uniqueEmail() }),
          guestUserId: 'x',
        },
        { idToken: idToken({ sub: 's', email: uniqueEmail() }), extra: 1 },
      ]) {
        const res = await anon(t).post('/auth/google/mobile', body);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION');
      }
    });
  });

  describe('POST /auth/apple/mobile', () => {
    it('creates a user named from fullName, then signs the same user in', async () => {
      const email = uniqueEmail('apple');
      const sub = `a-${Date.now()}`;
      const first = await anon(t).post('/auth/apple/mobile', {
        identityToken: fakeIdToken({ sub, email }),
        fullName: '  Ap Ple  ',
      });
      expect(first.status).toBe(201);
      expectSession(first.body);
      expect(first.body).toMatchObject({
        isNewUser: true,
        user: { email, name: 'Ap Ple', isEmailVerified: true },
      });
      const row = await t.prisma.user.findUniqueOrThrow({ where: { email } });
      expect(row.appleId).toBe(sub);
      // Apple sends the name only once; a relay email still finds the user.
      const second = await anon(t).post('/auth/apple/mobile', {
        identityToken: fakeIdToken({ sub, email: uniqueEmail('relay') }),
      });
      expect(second.status).toBe(201);
      expect(second.body).toMatchObject({
        isNewUser: false,
        user: { id: first.body.user.id },
      });
    });

    it("upgrades a guest in place only with the guest's bearer", async () => {
      const g = await guest(t);
      const stranger = await anon(t).post('/auth/apple/mobile', {
        identityToken: fakeIdToken({
          sub: `a-st-${Date.now()}`,
          email: uniqueEmail('apple-steal'),
        }),
        guestUserId: g.id,
      });
      expect(stranger.status).toBe(201);
      expect(stranger.body.user.id).not.toBe(g.id);
      const own = await client(t, g).post('/auth/apple/mobile', {
        identityToken: fakeIdToken({
          sub: `a-up-${Date.now()}`,
          email: uniqueEmail('apple-up'),
        }),
        guestUserId: g.id,
      });
      expect(own.status).toBe(201);
      expect(own.body.user).toMatchObject({ id: g.id, isGuest: false });
    });

    it('names a user from the email when Apple gives no name', async () => {
      const email = uniqueEmail('noname');
      const res = await anon(t).post('/auth/apple/mobile', {
        identityToken: fakeIdToken({ sub: `a-nn-${Date.now()}`, email }),
      });
      expect(res.body.user.name).toBe(email.split('@')[0]);
    });

    it('refuses a banned user', async () => {
      const a = await signUp(t);
      await t.prisma.user.update({
        where: { id: a.id },
        data: { isBanned: true },
      });
      const res = await anon(t).post('/auth/apple/mobile', {
        identityToken: fakeIdToken({
          sub: `a-b-${Date.now()}`,
          email: a.email,
        }),
      });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('ACCOUNT_SUSPENDED');
    });

    it('rejects an invalid token and validates the body', async () => {
      const bad = await anon(t).post('/auth/apple/mobile', {
        identityToken: 'y'.repeat(40),
      });
      expect(bad.status).toBe(401);
      expect(bad.body.code).toBe('APPLE_TOKEN_INVALID');
      for (const body of [
        { identityToken: 'short' },
        { identityToken: 'y'.repeat(40), fullName: 'x'.repeat(201) },
        { identityToken: 'y'.repeat(40), nonce: 'n' },
      ]) {
        const res = await anon(t).post('/auth/apple/mobile', body);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION');
      }
    });
  });

  describe('GET /auth/jwks', () => {
    it('publishes the RS256 key that verifies issued access tokens', async () => {
      const res = await anon(t).get('/auth/jwks');
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('public, max-age=300');
      expect(res.headers['access-control-allow-origin']).toBe('*');
      expect(res.body.keys).toHaveLength(1);
      expect(res.body.keys[0]).toMatchObject({
        kty: 'RSA',
        alg: 'RS256',
        use: 'sig',
        kid: process.env.JWT_KEY_ID,
      });
      expect(res.body.keys[0]).not.toHaveProperty('d');
      const a = await devUser(t, 2);
      const { payload, protectedHeader } = await jwtVerify(
        a.accessToken,
        createLocalJWKSet(res.body),
        { issuer: process.env.OAUTH_ISSUER },
      );
      expect(protectedHeader.kid).toBe(process.env.JWT_KEY_ID);
      expect(payload).toMatchObject({ sub: a.id, typ: 'access' });
    });
  });

  describe('GET /feature-flags', () => {
    it('lists every flag publicly with key, enabled, label, category', async () => {
      const res = await anon(t).get('/feature-flags');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBeGreaterThan(10);
      for (const f of res.body) {
        expect(Object.keys(f).sort()).toEqual([
          'category',
          'enabled',
          'key',
          'label',
        ]);
        expect(typeof f.enabled).toBe('boolean');
      }
      expect(res.body.find((f: any) => f.key === 'guest_play')).toMatchObject({
        enabled: true,
      });
      // Computed: the test app has a LiveKit configured.
      expect(res.body.filter((f: any) => f.key === 'voice_calls')).toEqual([
        {
          key: 'voice_calls',
          enabled: true,
          label: 'Voice and video calls (LiveKit configured)',
          category: 'modules',
        },
      ]);
    });
  });

  describe('OpenAPI document', () => {
    it('serves /docs-json with every auth route', async () => {
      const res = await anon(t).get('/docs-json');
      expect(res.status).toBe(200);
      const paths = Object.keys(res.body.paths);
      expect(paths.length).toBeGreaterThan(100);
      for (const p of [
        '/api/auth/register',
        '/api/auth/login',
        '/api/auth/me',
        '/api/auth/jwks',
        '/api/feature-flags',
      ])
        expect(paths).toContain(p);
    });
  });
});
