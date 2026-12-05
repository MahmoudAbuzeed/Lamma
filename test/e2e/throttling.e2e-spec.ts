import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import {
  asAdmin,
  client,
  nextIp,
  PASSWORD,
  setFlags,
  signUp,
  uniqueEmail,
} from '../kit/actors';
import { fakeIdToken } from '../kit/fakes/identity.fake';

export const COVERS: string[] = [];

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function expectRateLimited(res: { status: number; body: any }) {
  expect(res.status).toBe(429);
  expect(res.body).toMatchObject({
    statusCode: 429,
    code: 'RATE_LIMITED',
    message: expect.any(String),
    locale: expect.any(String),
  });
}

describe('throttling (e2e)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await resetThrottles(t);
    await t.close();
  });

  describe('global throttlers', () => {
    it('short (10/s): a burst gets 429 RATE_LIMITED, and the window expires', async () => {
      const c = client(t);
      const statuses: number[] = [];
      let limited: any;
      for (let i = 0; i < 14; i++) {
        const res = await c.get('/feature-flags');
        statuses.push(res.status);
        if (res.status === 429) limited ??= res;
      }
      expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
      expect(statuses.slice(10).every((s) => s === 429)).toBe(true);
      expectRateLimited(limited);
      expect(limited.headers['retry-after-short']).toBeDefined();

      await wait(1_200);
      const recovered = await c.get('/feature-flags');
      expect(recovered.status).toBe(200);
      expect(recovered.headers['x-ratelimit-limit-short']).toBe('10');
      expect(recovered.headers['x-ratelimit-limit-medium']).toBe('60');
      expect(recovered.headers['x-ratelimit-limit-long']).toBe('300');
    });

    it('localizes the 429 body from Accept-Language', async () => {
      const c = client(t);
      const results: Array<{ status: number; body: any }> = [];
      for (let i = 0; i < 12; i++)
        results.push(
          await c.get('/feature-flags').set('Accept-Language', 'en'),
        );
      const en = results.find((r) => r.status === 429)!;
      expectRateLimited(en);
      expect(en.body.locale).toBe('en');
      const ar = await c.get('/feature-flags').set('Accept-Language', 'ar');
      expectRateLimited(ar);
      expect(ar.body.locale).toBe('ar');
      expect(ar.body.message).not.toBe(en.body.message);
    });

    it('limits per client IP: another IP is unaffected', async () => {
      const a = client(t);
      for (let i = 0; i < 11; i++) await a.get('/feature-flags');
      expect((await a.get('/feature-flags')).status).toBe(429);
      expect((await client(t).get('/feature-flags')).status).toBe(200);
    });

    it('medium (60/10s): pacing under 10/s still trips the 10-second window', async () => {
      const c = client(t);
      let last: any;
      for (let batch = 0; batch < 6; batch++) {
        for (let i = 0; i < 10; i++) {
          last = await c.get('/feature-flags');
          expect(last.status).toBe(200);
        }
        await wait(1_050);
      }
      expect(last.headers['x-ratelimit-remaining-medium']).toBe('0');
      const over = await c.get('/feature-flags');
      expectRateLimited(over);
      expect(over.headers['retry-after-medium']).toBeDefined();
    });

    it('long (300/60s) is counted on every response', async () => {
      const c = client(t);
      const first = await c.get('/feature-flags');
      const second = await c.get('/feature-flags');
      expect(first.headers['x-ratelimit-limit-long']).toBe('300');
      expect(Number(first.headers['x-ratelimit-remaining-long'])).toBe(299);
      expect(Number(second.headers['x-ratelimit-remaining-long'])).toBe(298);
    });

    it('does not throttle GET /auth/jwks (SkipThrottle)', async () => {
      const c = client(t);
      for (let i = 0; i < 15; i++)
        expect((await c.get('/auth/jwks')).status).toBe(200);
    });
  });

  describe('per-route @Throttle limits', () => {
    // An invalid body still counts: the guard runs before validation, so no
    // user is created while the limit is exercised.
    const cases: Array<[string, string, number, object?]> = [
      ['POST', '/auth/register', 3],
      ['POST', '/auth/login', 5],
      ['POST', '/auth/verify-otp', 5],
      ['POST', '/auth/resend-otp', 2],
      ['POST', '/auth/guest', 20],
      ['POST', '/auth/google/mobile', 5],
      ['POST', '/auth/apple/mobile', 5],
      ['POST', '/auth/phone/start', 3],
      ['POST', '/auth/phone/verify', 5],
      ['POST', '/auth/forgot-password', 2],
      ['POST', '/auth/reset-password', 5],
    ];

    it.each(cases)(
      '%s %s allows %i per window, then 429',
      async (_m, path, limit) => {
        const c = client(t);
        for (let i = 0; i < limit; i++) {
          const res = await c.post(path, { bogus: 1 });
          expect(res.status).toBe(400);
          expect(res.headers['x-ratelimit-limit-short']).toBe(String(limit));
        }
        expectRateLimited(await c.post(path, { bogus: 1 }));
        // The global limit for other routes is untouched.
        expect((await c.get('/feature-flags')).status).toBe(200);
      },
    );

    it('GET /auth/pow/challenge carries its hourly limit', async () => {
      const res = await client(t).get('/auth/pow/challenge');
      expect(res.status).toBe(200);
      expect(res.headers['x-ratelimit-limit-long']).toBe('60');
      expect(res.headers['x-ratelimit-limit-short']).toBe('10');
    });

    it('a blocked login stays blocked even with valid credentials', async () => {
      const c = client(t);
      for (let i = 0; i < 5; i++)
        await c.post('/auth/login', {
          email: 'nobody@test.local',
          password: 'x',
        });
      const res = await c.post('/auth/login', {
        email: 'tester1@dev.local',
        password: PASSWORD,
      });
      expectRateLimited(res);
      expect(res.body.accessToken).toBeUndefined();
    });
  });

  describe('tracking: per user when signed in, per IP otherwise', () => {
    // 5 per 10 s; an invalid body still counts, so no pack is needed.
    const FEEDBACK = '/packs/ai/00000000-0000-0000-0000-000000000000/feedback';

    it('one user rotating IPs shares a single per-route limit', async () => {
      const user = await signUp(t);
      for (let i = 0; i < 5; i++) {
        const c = client(t, { accessToken: user.accessToken });
        const res = await c.post(FEEDBACK, { bogus: 1 });
        expect(res.status).toBe(400);
        expect(res.headers['x-ratelimit-remaining-short']).toBe(String(4 - i));
      }
      const fresh = client(t, { accessToken: user.accessToken });
      expectRateLimited(await fresh.post(FEEDBACK, { bogus: 1 }));
      // The IP itself is not blocked: an anonymous call from it reaches auth.
      expect((await client(t, { ip: fresh.ip }).post(FEEDBACK)).status).toBe(
        401,
      );
    });

    it('two users behind one IP do not share a limit', async () => {
      const ip = nextIp();
      const [a, b] = [await signUp(t), await signUp(t)];
      const ca = client(t, { accessToken: a.accessToken, ip });
      for (let i = 0; i < 5; i++)
        expect((await ca.post(FEEDBACK, { bogus: 1 })).status).toBe(400);
      expectRateLimited(await ca.post(FEEDBACK, { bogus: 1 }));

      const cb = client(t, { accessToken: b.accessToken, ip });
      const res = await cb.post(FEEDBACK, { bogus: 1 });
      expect(res.status).toBe(400);
      expect(res.headers['x-ratelimit-remaining-short']).toBe('4');
    });

    it('a refresh or forged bearer token is tracked by IP, not by its subject', async () => {
      const user = await signUp(t);
      const ca = client(t, { accessToken: user.accessToken });
      for (let i = 0; i < 5; i++) await ca.post(FEEDBACK, { bogus: 1 });
      expectRateLimited(await ca.post(FEEDBACK, { bogus: 1 }));

      const refresh = await client(t, {
        accessToken: user.refreshToken,
      }).post(FEEDBACK, { bogus: 1 });
      expect(refresh.status).toBe(401);
      expect(refresh.headers['x-ratelimit-remaining-short']).toBe('4');

      const [h, p] = user.accessToken.split('.');
      const forged = await client(t, {
        accessToken: `${h}.${p}.${'A'.repeat(43)}`,
      }).post(FEEDBACK, { bogus: 1 });
      expect(forged.status).toBe(401);
      expect(forged.headers['x-ratelimit-remaining-short']).toBe('4');
    });
  });

  describe('signup velocity (accounts per IP per 24 h)', () => {
    // Pinned to the small number the cases below count up to.
    let savedLimit: string | undefined;
    beforeAll(() => {
      savedLimit = process.env.MAX_SIGNUPS_PER_IP_24H;
      process.env.MAX_SIGNUPS_PER_IP_24H = '5';
    });
    afterAll(() => {
      process.env.MAX_SIGNUPS_PER_IP_24H = savedLimit;
    });

    // The route throttles (three registrations per 10 s from one client) are
    // not what these cases measure, so they are cleared before each call.
    const registerFrom = async (c: ReturnType<typeof client>) => {
      await resetThrottles(t);
      return c.post('/auth/register', {
        name: 'Velo',
        email: uniqueEmail('velo'),
        password: PASSWORD,
        ageConfirmed: true,
      });
    };

    it('counts registrations and social sign-ups from one IP, never guests', async () => {
      const ip = nextIp();
      const c = client(t, { ip });
      for (let i = 0; i < 3; i++)
        expect((await registerFrom(c)).status).toBe(201);
      for (let i = 0; i < 2; i++) {
        const res = await c.post('/auth/google/mobile', {
          idToken: fakeIdToken({
            sub: `velo-${i}-${Date.now()}`,
            email: uniqueEmail(),
          }),
        });
        expect(res.status).toBe(201);
      }

      const sixth = await registerFrom(c);
      expect(sixth.status).toBe(403);
      expect(sixth.body.code).toBe('SIGNUP_VELOCITY');

      // A table of friends on this Wi-Fi can still all open the app.
      await resetThrottles(t);
      for (let i = 0; i < 8; i++)
        expect((await c.post('/auth/guest', {})).status).toBe(201);

      // Another IP is unaffected.
      expect((await registerFrom(client(t))).status).toBe(201);

      // An existing account can still sign in from the saturated IP.
      await resetThrottles(t);
      const login = await c.post('/auth/login', {
        email: 'tester2@dev.local',
        password: PASSWORD,
      });
      expect(login.status).toBe(201);
    });

    it('holds a guest to the limit when it becomes an account, by email or by Google', async () => {
      const ip = nextIp();
      const c = client(t, { ip });
      for (let i = 0; i < 5; i++)
        expect((await registerFrom(c)).status).toBe(201);
      const g = await c.post('/auth/guest', {});
      expect(g.status).toBe(201);
      const asGuest = client(t, { ip, accessToken: g.body.accessToken });

      const byEmail = await asGuest.post('/auth/guest/upgrade', {
        name: 'Velo',
        email: uniqueEmail('velo-up'),
        password: PASSWORD,
        ageConfirmed: true,
      });
      expect(byEmail.status).toBe(403);
      expect(byEmail.body.code).toBe('SIGNUP_VELOCITY');

      await resetThrottles(t);
      const byGoogle = await asGuest.post('/auth/google/mobile', {
        idToken: fakeIdToken({
          sub: `velo-guest-${Date.now()}`,
          email: uniqueEmail(),
        }),
        guestUserId: g.body.user.id,
      });
      expect(byGoogle.status).toBe(403);
      expect(byGoogle.body.code).toBe('SIGNUP_VELOCITY');
      expect((await asGuest.get('/auth/me')).body.isGuest).toBe(true);
    });

    it('is lifted while signup_ip_velocity is off', async () => {
      const ip = nextIp();
      const c = client(t, { ip });
      for (let i = 0; i < 5; i++)
        expect((await registerFrom(c)).status).toBe(201);
      expect((await registerFrom(c)).body.code).toBe('SIGNUP_VELOCITY');
      const admin = await asAdmin(t);
      const restore = await setFlags(t, admin, { signup_ip_velocity: false });
      try {
        expect((await registerFrom(c)).status).toBe(201);
      } finally {
        await restore();
      }
      expect((await registerFrom(c)).body.code).toBe('SIGNUP_VELOCITY');
    });
  });
});
