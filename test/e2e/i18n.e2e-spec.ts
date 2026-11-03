import { createTestApp, TestApp } from '../kit/app';
import { Actor, client, signUp, uniqueEmail } from '../kit/actors';
import { connect, GameClient } from '../kit/socket';

// Locale behaviour only; every route here is owned by its own suite.
export const COVERS: string[] = [];

const ARABIC = /[؀-ۿ]/;

describe('i18n (e2e)', () => {
  let t: TestApp;
  let ar: Actor; // Egyptian Arabic
  let en: Actor; // English
  let switcher: Actor; // switches locales during the catalogue checks
  const sockets: GameClient[] = [];

  const setLocale = async (a: Actor, locale: string): Promise<string> => {
    const res = await client(t, a).patch('/auth/me', { locale });
    expect(res.status).toBe(200);
    return res.body.locale as string;
  };

  beforeAll(async () => {
    t = await createTestApp();
    [ar, en, switcher] = await Promise.all([
      signUp(t, { locale: 'ar-EG' }),
      signUp(t, { locale: 'en' }),
      signUp(t, { locale: 'ar' }),
    ]);
  });
  afterAll(async () => {
    for (const s of sockets) s.close();
    await t.close();
  });

  describe('before sign-in the Accept-Language header decides', () => {
    const badLogin = (lang: string) =>
      client(t)
        .post('/auth/login', { email: uniqueEmail(), password: 'nope' })
        .set('Accept-Language', lang);

    it('English', async () => {
      const res = await badLogin('en');
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({
        code: 'INVALID_CREDENTIALS',
        locale: 'en',
      });
      expect(res.body.message).not.toMatch(ARABIC);
    });

    it('Egyptian Arabic', async () => {
      const res = await badLogin('ar-EG');
      expect(res.status).toBe(401);
      expect(res.body.locale).toBe('ar-EG');
      expect(res.body.message).toMatch(ARABIC);
    });

    it('legacy ar-SA resolves to fusha, which differs from Egyptian', async () => {
      const eg = await badLogin('ar-EG');
      const res = await badLogin('ar-SA,en;q=0.5');
      expect(res.body.locale).toBe('ar');
      expect(res.body.message).toMatch(ARABIC);
      expect(res.body.message).not.toBe(eg.body.message);
    });

    it('falls back to the default locale without a header', async () => {
      const res = await client(t).post('/auth/login', {
        email: uniqueEmail(),
        password: 'nope',
      });
      expect(res.body.locale).toBe('ar-EG');
      expect(res.body.message).toMatch(ARABIC);
    });
  });

  describe('after sign-in the saved preference wins', () => {
    const tooBig = (a: Actor, lang?: string) => {
      const req = client(t, a).post('/rooms', {
        settings: { maxPlayers: 12 },
      });
      return lang ? req.set('Accept-Language', lang) : req;
    };

    it('plan limit error in English, with params', async () => {
      const res = await tooBig(en);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        code: 'ROOM_SIZE_PLAN',
        params: { max: 8 },
        locale: 'en',
      });
      expect(res.body.message).toMatch(/8 players/);
    });

    it('saved Egyptian locale beats an English header', async () => {
      const res = await tooBig(ar, 'en');
      expect(res.body.code).toBe('ROOM_SIZE_PLAN');
      expect(res.body.locale).toBe('ar-EG');
      expect(res.body.message).toMatch(ARABIC);
    });

    it('PATCH /auth/me { locale: ar-SA } is stored as ar', async () => {
      expect(await setLocale(switcher, 'ar-SA')).toBe('ar');
    });
  });

  describe('catalogue fields resolve to the user locale', () => {
    const snapshot = async (a: Actor) => {
      const c = client(t, a);
      const [cats, daily, modes, badges, plans] = await Promise.all([
        c.get('/categories'),
        c.get('/daily'),
        c.get('/modes'),
        c.get('/me/badges'),
        c.get('/subscription/plans'),
      ]);
      for (const r of [cats, daily, modes, badges, plans])
        expect(r.status).toBe(200);
      return {
        cat: cats.body[0],
        dailyLang: daily.body.lang as string,
        mission: (daily.body.missions ?? [])[0],
        classic: (modes.body as any[]).find((m) => m.slug === 'classic'),
        badge: badges.body[0],
        plan: plans.body.plans[0],
      };
    };

    it('English', async () => {
      await setLocale(switcher, 'en');
      const s = await snapshot(switcher);
      expect(s.cat.name).toBe(s.cat.nameEn);
      expect(s.cat.subcategories?.[0]?.name).toBe(
        s.cat.subcategories?.[0]?.nameEn,
      );
      expect(s.dailyLang).toBe('en');
      expect(s.classic?.name).toBe('Classic');
      expect(s.badge.name).toBe(s.badge.nameEn);
      expect(s.plan.name).toBe('Free');
      if (s.mission) expect(s.mission.title).toBe(s.mission.titleEn);
    });

    it('fusha', async () => {
      await setLocale(switcher, 'ar');
      const s = await snapshot(switcher);
      expect(s.cat.name).toBe(s.cat.nameAr);
      expect(s.badge.name).toBe(s.badge.nameAr);
      if (s.mission) expect(s.mission.title).toBe(s.mission.titleAr);
      expect(s.dailyLang).toBe('ar');
      expect(s.classic?.name).toBe('كلاسيكي');
      expect(s.classic?.description ?? '').toMatch(ARABIC);
    });

    it('an explicit ?lang= beats the user locale; legacy ar-SA reads as ar', async () => {
      await setLocale(switcher, 'ar');
      const c = client(t, switcher);
      const explicit = await c.get('/daily?lang=ar-EG');
      const legacy = await c.get('/daily?lang=ar-SA');
      expect(explicit.body.lang).toBe('ar-EG');
      expect(legacy.body.lang).toBe('ar');
    });
  });

  describe('socket acks follow the socket user’s locale', () => {
    const missing = { roomId: '00000000-0000-0000-0000-000000000000' };

    it('English for the English user, Arabic for the Egyptian user', async () => {
      const cEn = await connect(t, en.accessToken);
      const cAr = await connect(t, ar.accessToken);
      sockets.push(cEn, cAr);
      const ackEn = await cEn.emit('room:join', missing);
      const ackAr = await cAr.emit('room:join', missing);
      expect(ackEn.ok).toBe(false);
      expect(typeof ackEn.error?.code).toBe('string');
      expect(ackEn.error?.message ?? '').not.toMatch(ARABIC);
      expect(ackAr.ok).toBe(false);
      expect(ackAr.error?.code).toBe(ackEn.error?.code);
      expect(ackAr.error?.message ?? '').toMatch(ARABIC);
    });
  });

  describe('push is rendered in the recipient’s locale', () => {
    it('an online English user gets an English friend-request notify from an Arabic sender', async () => {
      const recipient = await signUp(t, { locale: 'en' });
      const sender = await signUp(t, { locale: 'ar-EG' });
      const c = await connect(t, recipient.accessToken);
      sockets.push(c);
      const req = await client(t, sender).post('/social/requests', {
        userId: recipient.id,
      });
      expect(req.status).toBeLessThan(300);
      const notify = await c.waitFor(
        'notify',
        (p) => p.kind === 'friend_request',
        8_000,
      );
      expect(notify.title).toMatch(/wants to be your friend/);
      expect(notify.body).toBe('Open the app to respond');
    });
  });
});
