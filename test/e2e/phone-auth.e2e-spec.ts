import { createTestApp, resetThrottles, TestApp } from '../kit/app';
import {
  Actor,
  asAdmin,
  client,
  guest,
  nextIp,
  PASSWORD,
  phoneSignIn,
  setFlags,
  skipPhoneCooldown,
  uniquePhone,
} from '../kit/actors';
import { connect } from '../kit/socket';
import { PhoneCodeStore } from '../../src/auth/phone-code.store';
import { phoneHash } from '../../src/common/utils/hash';

export const COVERS = [
  'GET /auth/phone/countries',
  'POST /auth/phone/start',
  'POST /auth/phone/verify',
];

type Json = Record<string, any>;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** `+2010xxxxxxxx` the way it is dialled inside Egypt. */
const national = (e164: string) => `0${e164.slice(3)}`;
const wrongFor = (code: string) => (code === '000000' ? '111111' : '000000');

describe('phone sign-in (e2e)', () => {
  let t: TestApp;
  let admin: Actor;
  let restoreFlags: () => Promise<void>;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await asAdmin(t);
    restoreFlags = await setFlags(t, admin, { phone_auth: true });
  });
  afterEach(() => {
    t.phoneCodes.available = true;
    t.phoneCodes.outcome = 'sent';
    t.phoneCodes.channel = 'sms';
  });
  afterAll(async () => {
    await restoreFlags();
    await t.close();
  });

  // Each call comes from its own address unless a case passes one, so the
  // route throttles (3 and 5 a minute) are met only where a case means to.
  const start = (phone: string, extra: Json = {}, who: Json = {}) =>
    client(t, who).post('/auth/phone/start', { phone, ...extra });
  const verify = (
    phone: string,
    otp: string,
    extra: Json = {},
    who: Json = {},
  ) =>
    client(t, who).post('/auth/phone/verify', {
      phone,
      otp,
      ageConfirmed: true,
      ...extra,
    });
  /** Asks for a code and returns it. */
  const codeFor = async (phone: string) => {
    await skipPhoneCooldown(t, phone);
    const res = await start(phone);
    expect([res.status, res.body.code]).toEqual([201, undefined]);
    return t.phoneCodes.lastCode(phone);
  };
  const rowOf = (id: string) =>
    t.prisma.user.findUniqueOrThrow({ where: { id } });

  describe('a new number', () => {
    it('gets a code and becomes an account with the number and no email', async () => {
      const phone = uniquePhone();
      const sent = await start(national(phone), { locale: 'en' });
      expect(sent.status).toBe(201);
      expect(sent.body).toEqual({
        message: 'We sent you a code by text message.',
        phone,
        channel: 'sms',
        expiresInSeconds: 600,
        resendInSeconds: 60,
      });
      const code = t.phoneCodes.lastCode(phone);
      expect(code).toMatch(/^\d{6}$/);
      expect(JSON.stringify(sent.body)).not.toContain(code);
      expect(t.phoneCodes.last(phone)).toEqual({
        to: phone,
        code,
        locale: 'en',
      });

      const res = await verify(phone, code, {
        name: 'Mona',
        signupSource: 'invite',
      });
      expect(res.status).toBe(201);
      expect(res.body.isNewUser).toBe(true);
      expect(typeof res.body.accessToken).toBe('string');
      expect(typeof res.body.refreshToken).toBe('string');
      expect(res.body.user).toMatchObject({
        name: 'Mona',
        phone,
        email: null,
        country: 'EG',
        isGuest: false,
        isEmailVerified: true,
        subscription: null,
      });

      const row = await rowOf(res.body.user.id);
      expect(row.phone).toBe(phone);
      expect(row.email).toMatch(/^[0-9a-f-]{36}@phone\.invalid$/);
      expect(row.normalizedEmail).toBe(row.email);
      expect(row.signupSource).toBe('invite');
      expect(row.ageConfirmedAt).toBeInstanceOf(Date);
      expect([row.googleId, row.appleId]).toEqual([null, null]);

      const me = await client(t, res.body).get('/auth/me');
      expect(me.status).toBe(200);
      expect(me.body).toMatchObject({
        id: res.body.user.id,
        phone,
        email: null,
      });

      const attempt = await t.prisma.signupAttempt.findFirst({
        where: { normalizedEmail: `phone:${phoneHash(phone)}` },
      });
      expect(attempt?.succeeded).toBe(true);
      await wait(50);
      expect(t.mail.count(`+20******${phone.slice(-4)}`, 'new-user')).toBe(1);
    });

    it.each([
      ['with spaces and a country', (p: string) => `010 ${p.slice(5)}`, 'EG'],
      ['with 00', (p: string) => `00${p.slice(1)}`, undefined],
      [
        'in Arabic digits',
        (p: string) =>
          national(p).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]),
        undefined,
      ],
    ])('is read when typed %s', async (_how, typed, country) => {
      const phone = uniquePhone();
      const res = await start(typed(phone), country ? { country } : {});
      expect([res.status, res.body.phone]).toEqual([201, phone]);
      expect(t.phoneCodes.count(phone)).toBe(1);
    });

    it('is named by a number when it gives no name, in its language', async () => {
      const ar = await phoneSignIn(t);
      expect(ar.name).toMatch(/^لاعب [1-9]\d{3}$/);

      const phone = uniquePhone();
      const code = await codeFor(phone);
      const en = await verify(phone, code).set('Accept-Language', 'en');
      expect(en.body.user.name).toMatch(/^Player [1-9]\d{3}$/);
      expect(en.body.user.locale).toBe('en');
    });

    it('writes the message in the language of the request', async () => {
      const phone = uniquePhone();
      const res = await start(phone).set('Accept-Language', 'ar');
      expect(res.status).toBe(201);
      expect(res.body.message).toBe('أرسلنا إليك رمزًا في رسالة نصية.');
      expect(String(t.phoneCodes.last(phone)?.locale)).toMatch(/^ar/);
    });

    it('can rename itself, refresh its session and open the game socket', async () => {
      const a = await phoneSignIn(t);
      const patched = await client(t, a).patch('/auth/me', { name: 'Sara' });
      expect(patched.status).toBe(200);
      expect(patched.body).toMatchObject({ name: 'Sara', phone: a.phone });

      const refreshed = await client(t).post('/auth/refresh', {
        refreshToken: a.refreshToken,
      });
      expect(refreshed.status).toBe(201);
      expect(typeof refreshed.body.accessToken).toBe('string');

      const socket = await connect(t, a.accessToken);
      try {
        expect(socket.hello.userId).toBe(a.id);
      } finally {
        socket.close();
      }
    });

    it('cannot have its number changed through the profile', async () => {
      const a = await phoneSignIn(t);
      const res = await client(t, a).patch('/auth/me', {
        phone: uniquePhone(),
      });
      expect([res.status, res.body.code]).toEqual([400, 'VALIDATION']);
      expect((await rowOf(a.id)).phone).toBe(a.phone);
    });
  });

  describe('a known number', () => {
    it('signs into the same account and keeps its name', async () => {
      const first = await phoneSignIn(t, { name: 'Mona' });
      expect(first.isNewUser).toBe(true);

      const again = await phoneSignIn(t, { phone: first.phone, name: 'Other' });
      expect(again.isNewUser).toBe(false);
      expect(again.id).toBe(first.id);
      expect(again.name).toBe('Mona');
      expect(await t.prisma.user.count({ where: { phone: first.phone } })).toBe(
        1,
      );
    });

    it('is answered at start exactly as an unknown one is', async () => {
      const known = await phoneSignIn(t);
      await skipPhoneCooldown(t, known.phone);
      const a = await start(known.phone, { locale: 'en' });
      const fresh = uniquePhone();
      const b = await start(fresh, { locale: 'en' });
      expect(a.status).toBe(201);
      expect({ ...a.body, phone: '' }).toEqual({ ...b.body, phone: '' });
    });

    it('is refused at the code when the account is banned, never at start', async () => {
      const a = await phoneSignIn(t);
      await t.prisma.user.update({
        where: { id: a.id },
        data: { isBanned: true, banReason: 'spam' },
      });
      const code = await codeFor(a.phone);
      const res = await verify(a.phone, code);
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({
        code: 'ACCOUNT_SUSPENDED_REASON',
        params: { reason: 'spam' },
      });
      expect(res.body.accessToken).toBeUndefined();
    });
  });

  describe('the code', () => {
    it('works once', async () => {
      const phone = uniquePhone();
      const code = await codeFor(phone);
      expect((await verify(phone, code)).status).toBe(201);
      const again = await verify(phone, code);
      expect([again.status, again.body.code]).toEqual([400, 'OTP_INVALID']);
    });

    it('lets only one of several parallel requests in', async () => {
      const phone = uniquePhone();
      const code = await codeFor(phone);
      const results = await Promise.all(
        Array.from({ length: 5 }, () => verify(phone, code)),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      for (const r of results.filter((r) => r.status !== 201))
        expect([r.status, r.body.code]).toEqual([400, 'OTP_INVALID']);
      expect(await t.prisma.user.count({ where: { phone } })).toBe(1);
    });

    it('opens only the number it was sent to', async () => {
      const [a, b] = [uniquePhone(), uniquePhone()];
      const codeA = await codeFor(a);
      const codeB = await codeFor(b);
      if (codeA !== codeB) {
        const cross = await verify(b, codeA);
        expect([cross.status, cross.body.code]).toEqual([400, 'OTP_INVALID']);
      }
      expect((await verify(a, codeA)).status).toBe(201);
      expect(await t.prisma.user.count({ where: { phone: b } })).toBe(0);
    });

    it('is replaced by a newer one', async () => {
      const phone = uniquePhone();
      const first = await codeFor(phone);
      const second = await codeFor(phone);
      if (first !== second) {
        const old = await verify(phone, first);
        expect([old.status, old.body.code]).toEqual([400, 'OTP_INVALID']);
      }
      expect((await verify(phone, second)).status).toBe(201);
    });

    it('lives ten minutes and is refused once it has run out', async () => {
      const phone = uniquePhone();
      const code = await codeFor(phone);
      const key = PhoneCodeStore.keys(phone).code;
      const ttl = await t.redis.client.ttl(key);
      expect(ttl).toBeGreaterThan(590);
      expect(ttl).toBeLessThanOrEqual(600);
      // Neither the number nor the code is what Redis holds.
      expect(key).not.toContain(phone.slice(1));
      expect(await t.redis.client.get(key)).toMatch(/^[0-9a-f]{64}$/);

      await t.redis.client.del(key);
      const res = await verify(phone, code);
      expect([res.status, res.body.code]).toEqual([400, 'OTP_INVALID']);
    });

    it('locks the number for fifteen minutes after five wrong ones, at both routes', async () => {
      const phone = uniquePhone();
      const code = await codeFor(phone);
      for (let i = 0; i < 5; i++) {
        const res = await verify(phone, wrongFor(code));
        expect([res.status, res.body.code]).toEqual([400, 'OTP_INVALID']);
      }
      const locked = await verify(phone, code);
      expect(locked.status).toBe(403);
      expect(locked.body).toMatchObject({
        code: 'OTP_LOCKED',
        params: { mins: 15 },
      });

      await skipPhoneCooldown(t, phone);
      const before = t.phoneCodes.count(phone);
      const again = await start(phone);
      expect(again.status).toBe(403);
      expect(again.body).toMatchObject({
        code: 'OTP_LOCKED',
        params: { mins: 15 },
      });
      expect(t.phoneCodes.count(phone)).toBe(before);
      expect(await t.prisma.user.count({ where: { phone } })).toBe(0);
    });

    it('cannot be used to lock a number that asked for nothing', async () => {
      const phone = uniquePhone();
      for (let i = 0; i < 7; i++) {
        const res = await verify(phone, '000000');
        expect([res.status, res.body.code]).toEqual([400, 'OTP_INVALID']);
      }
      const code = await codeFor(phone);
      expect((await verify(phone, code)).status).toBe(201);
    });

    it('stays valid when the request around it is refused as malformed', async () => {
      const phone = uniquePhone();
      const code = await codeFor(phone);
      const noAge = await client(t)
        .post('/auth/phone/verify', { phone, otp: code })
        .set('Accept-Language', 'en');
      expect([noAge.status, noAge.body.code]).toEqual([400, 'VALIDATION']);
      expect(noAge.body.details.join(' ')).toMatch(/13/);
      expect((await verify(phone, code)).status).toBe(201);
    });
  });

  describe('what a number may ask for', () => {
    it('one code a minute', async () => {
      const phone = uniquePhone();
      expect((await start(phone)).status).toBe(201);
      const res = await start(phone).set('Accept-Language', 'en');
      expect(res.status).toBe(429);
      expect(res.body.code).toBe('PHONE_CODE_COOLDOWN');
      expect(res.body.params.seconds).toBeGreaterThan(50);
      expect(res.body.params.seconds).toBeLessThanOrEqual(60);
      expect(res.body.message).toContain(String(res.body.params.seconds));
      // The code screen opens on it: the code that was sent still works.
      expect(res.body.params.phone).toBe(phone);
      expect(res.body.params.channel).toBe('sms');
      expect(res.body.message).not.toContain(phone.slice(3));
      expect(t.phoneCodes.count(phone)).toBe(1);
    });

    it('five codes in 24 hours', async () => {
      const phone = uniquePhone();
      for (let i = 0; i < 5; i++) await codeFor(phone);
      await skipPhoneCooldown(t, phone);
      const res = await start(phone);
      expect([res.status, res.body.code]).toEqual([429, 'PHONE_CODE_LIMIT']);
      expect(t.phoneCodes.count(phone)).toBe(5);
      // The last code it did get still works.
      expect((await verify(phone, t.phoneCodes.lastCode(phone))).status).toBe(
        201,
      );
    });

    it('no more than its address may send in a day', async () => {
      const ip = nextIp();
      const key = PhoneCodeStore.ipKey(ip);
      expect((await start(uniquePhone(), {}, { ip })).status).toBe(201);
      expect(await t.redis.client.get(key)).toBe('1');

      await t.redis.client.set(key, '30', 'KEEPTTL');
      const phone = uniquePhone();
      const res = await start(phone, {}, { ip });
      expect([res.status, res.body.code]).toEqual([429, 'PHONE_CODE_LIMIT']);
      expect(t.phoneCodes.count(phone)).toBe(0);
      // The refusal took nothing from the number's own budget.
      expect((await start(phone)).status).toBe(201);
    });

    it('nothing once the day’s ceiling is reached, for anyone', async () => {
      const key = PhoneCodeStore.globalKey();
      const before = await t.redis.client.get(key);
      await t.redis.client.set(key, '500', 'KEEPTTL');
      try {
        const phone = uniquePhone();
        const res = await start(phone);
        expect(res.status).toBe(503);
        expect(res.body.code).toBe('PHONE_AUTH_UNAVAILABLE');
        expect(t.phoneCodes.count(phone)).toBe(0);
      } finally {
        await t.redis.client.set(key, before ?? '0', 'KEEPTTL');
      }
      expect((await start(uniquePhone())).status).toBe(201);
    });

    it.each([
      ['a landline', '+20223456789', 'PHONE_INVALID'],
      ['a number that is too short', '+2010012', 'PHONE_INVALID'],
      ['words', 'my number', 'PHONE_INVALID'],
      ['a Saudi mobile', '+966501234567', 'PHONE_COUNTRY_UNSUPPORTED'],
      ['an American mobile', '+14155552671', 'PHONE_COUNTRY_UNSUPPORTED'],
    ])('no code for %s', async (_what, phone, code) => {
      const sentBefore = t.phoneCodes.sent.length;
      const res = await start(phone);
      expect([res.status, res.body.code]).toEqual([400, code]);
      if (code === 'PHONE_COUNTRY_UNSUPPORTED')
        expect(res.body.params).toEqual({ countries: 'EG' });
      expect(t.phoneCodes.sent.length).toBe(sentBefore);
    });

    it('a national number is read in the country the request names', async () => {
      // 0501234567 is a Saudi mobile; read in Egypt it is no number at all.
      const inEgypt = await start('0501234567');
      expect(inEgypt.body.code).toBe('PHONE_INVALID');
      const inSaudi = await start('0501234567', { country: 'SA' });
      expect(inSaudi.body.code).toBe('PHONE_COUNTRY_UNSUPPORTED');
    });
  });

  describe('the country picker', () => {
    it("lists the open countries with dial codes, named in the caller's language", async () => {
      const en = await client(t)
        .get('/auth/phone/countries')
        .set('Accept-Language', 'en');
      expect(en.status).toBe(200);
      // The test environment opens Egypt only (production opens every country).
      expect(en.body).toEqual({
        defaultCountry: 'EG',
        channel: 'sms',
        countries: [{ code: 'EG', dialCode: '+20', name: 'Egypt' }],
      });
      const ar = await client(t)
        .get('/auth/phone/countries')
        .set('Accept-Language', 'ar-EG');
      expect(ar.body.countries).toEqual([
        { code: 'EG', dialCode: '+20', name: 'مصر' },
      ]);
    });
  });

  describe('a guest', () => {
    it('keeps the id and the progress when the number is new', async () => {
      const g = await guest(t, { name: 'ضيف' });
      await t.prisma.user.update({ where: { id: g.id }, data: { xp: 120 } });
      const before = await rowOf(g.id);

      const a = await phoneSignIn(t, { guest: g });
      expect(a.isNewUser).toBe(true);
      expect(a.id).toBe(g.id);
      expect(a.user).toMatchObject({
        name: 'ضيف',
        phone: a.phone,
        email: null,
        isGuest: false,
        xp: 120,
      });
      const row = await rowOf(g.id);
      expect(row.email).toMatch(/@phone\.invalid$/);
      expect(row.email).not.toBe(before.email);
      expect(row.ageConfirmedAt).toBeInstanceOf(Date);
      // The token the guest already holds is the account's now.
      const me = await client(t, g).get('/auth/me');
      expect(me.body).toMatchObject({ id: g.id, isGuest: false });
    });

    it('takes the name sent with the code over the guest name', async () => {
      const g = await guest(t, { name: 'ضيف' });
      const a = await phoneSignIn(t, { guest: g, name: 'Mona' });
      expect([a.id, a.name]).toEqual([g.id, 'Mona']);
    });

    it('is not taken over by a request without its bearer', async () => {
      const g = await guest(t);
      const other = await guest(t);
      for (const who of [{}, other, { accessToken: 'not-a-jwt' }]) {
        const phone = uniquePhone();
        const code = await codeFor(phone);
        const res = await verify(phone, code, { guestUserId: g.id }, who);
        expect(res.status).toBe(201);
        expect(res.body.isNewUser).toBe(true);
        expect(res.body.user.id).not.toBe(g.id);
      }
      const row = await rowOf(g.id);
      expect([row.isGuest, row.phone]).toEqual([true, null]);
      expect((await client(t, other).get('/auth/me')).body.isGuest).toBe(true);
    });

    it('signs into the account a known number already has, and stays as it was', async () => {
      const owner = await phoneSignIn(t);
      const g = await guest(t);
      const a = await phoneSignIn(t, { phone: owner.phone, guest: g });
      expect(a.isNewUser).toBe(false);
      expect(a.id).toBe(owner.id);
      const row = await rowOf(g.id);
      expect([row.isGuest, row.phone]).toEqual([true, null]);
    });
  });

  describe('the email routes', () => {
    it('all refuse a phone account, and mail nothing to its placeholder', async () => {
      const a = await phoneSignIn(t);
      const { email } = await rowOf(a.id);
      const mailsBefore = t.mail.sent.length;
      const post = (path: string, body: Json) => client(t).post(path, body);

      const login = await post('/auth/login', { email, password: PASSWORD });
      expect([login.status, login.body.code]).toEqual([
        401,
        'INVALID_CREDENTIALS',
      ]);

      for (let i = 0; i < 6; i++) {
        const otp = await post('/auth/verify-otp', { email, otp: '000000' });
        expect([otp.status, otp.body.code]).toEqual([400, 'OTP_INVALID']);
      }

      const unknown = `${a.id}@test.local`;
      const resend = await post('/auth/resend-otp', { email });
      expect(resend.body).toEqual(
        (await post('/auth/resend-otp', { email: unknown })).body,
      );
      const forgot = await post('/auth/forgot-password', { email });
      expect(forgot.status).toBe(201);
      expect(forgot.body).toEqual(
        (await post('/auth/forgot-password', { email: unknown })).body,
      );

      const reset = await post('/auth/reset-password', {
        email,
        code: '000000',
        password: 'N3w-Passw0rd!',
      });
      expect([reset.status, reset.body.code]).toEqual([400, 'OTP_INVALID']);

      await wait(50);
      expect(t.mail.sent.length).toBe(mailsBefore);
      const row = await rowOf(a.id);
      expect([
        row.failedOtpAttempts,
        row.otpLockedUntil,
        row.failedLoginAttempts,
        row.passwordResetToken,
      ]).toEqual([0, null, 0, null]);
    });
  });

  describe('deleting the account', () => {
    it('frees the number, keeps a tombstone of its hash and mails nobody', async () => {
      const a = await phoneSignIn(t);
      const mailsBefore = t.mail.sent.length;
      const res = await client(t, a).delete('/auth/account', {
        confirmation: 'DELETE MY ACCOUNT',
      });
      expect(res.status).toBe(200);
      expect(await t.prisma.user.findUnique({ where: { id: a.id } })).toBe(
        null,
      );
      const stone = await t.prisma.identityTombstone.findUnique({
        where: { emailHash: phoneHash(a.phone) },
      });
      expect(stone?.deleteCount).toBe(1);
      await wait(50);
      expect(t.mail.sent.length).toBe(mailsBefore);

      const back = await phoneSignIn(t, { phone: a.phone });
      expect(back.isNewUser).toBe(true);
      expect(back.id).not.toBe(a.id);
    });
  });

  describe('sign-up velocity', () => {
    let savedLimit: string | undefined;
    beforeAll(() => {
      savedLimit = process.env.MAX_SIGNUPS_PER_IP_24H;
      process.env.MAX_SIGNUPS_PER_IP_24H = '5';
    });
    afterAll(() => {
      process.env.MAX_SIGNUPS_PER_IP_24H = savedLimit;
    });

    it('holds new numbers from one address to the limit, and says so only to who holds the number', async () => {
      const ip = nextIp();
      const signIn = async (phone: string) => {
        await resetThrottles(t);
        await skipPhoneCooldown(t, phone);
        const sent = await start(phone, {}, { ip });
        expect(sent.status).toBe(201);
        return verify(phone, t.phoneCodes.lastCode(phone), {}, { ip });
      };
      const first = uniquePhone();
      expect((await signIn(first)).status).toBe(201);
      for (let i = 0; i < 4; i++)
        expect((await signIn(uniquePhone())).status).toBe(201);

      const sixth = uniquePhone();
      const res = await signIn(sixth);
      expect([res.status, res.body.code]).toEqual([403, 'SIGNUP_VELOCITY']);
      expect(await t.prisma.user.count({ where: { phone: sixth } })).toBe(0);

      // A number that already has an account still gets in from there.
      const known = await signIn(first);
      expect([known.status, known.body.isNewUser]).toEqual([201, false]);
      await resetThrottles(t);
    });
  });

  describe('when a code cannot be sent', () => {
    const budgets = async (phone: string, ip: string) => {
      const k = PhoneCodeStore.keys(phone);
      return {
        code: await t.redis.client.exists(k.code),
        cooldown: await t.redis.client.exists(k.cooldown),
        sent: Number((await t.redis.client.get(k.sent)) ?? 0),
        ip: Number((await t.redis.client.get(PhoneCodeStore.ipKey(ip))) ?? 0),
      };
    };

    it('says the number is unreachable when the provider refuses it, and takes nothing from its budget', async () => {
      const phone = uniquePhone();
      const ip = nextIp();
      t.phoneCodes.failNext('recipient');
      const res = await start(phone, {}, { ip });
      expect([res.status, res.body.code]).toEqual([400, 'PHONE_UNREACHABLE']);
      expect(res.body.params).toEqual({ channel: 'sms' });
      expect(await budgets(phone, ip)).toEqual({
        code: 0,
        cooldown: 0,
        sent: 0,
        ip: 0,
      });
      // No wait before the next try.
      expect((await start(phone, {}, { ip })).status).toBe(201);
    });

    it('answers 503 when the provider fails, and takes nothing from the budget', async () => {
      const phone = uniquePhone();
      const ip = nextIp();
      const global = await t.redis.client.get(PhoneCodeStore.globalKey());
      t.phoneCodes.failNext('provider');
      const res = await start(phone, {}, { ip });
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('PHONE_AUTH_UNAVAILABLE');
      expect(await budgets(phone, ip)).toEqual({
        code: 0,
        cooldown: 0,
        sent: 0,
        ip: 0,
      });
      expect(await t.redis.client.get(PhoneCodeStore.globalKey())).toBe(global);
    });

    // The message may still arrive, and is charged for if it does.
    it('keeps the code and the wait after a request that got no answer', async () => {
      const phone = uniquePhone();
      const ip = nextIp();
      t.phoneCodes.failNext('timeout');
      const res = await start(phone, {}, { ip });
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('PHONE_AUTH_UNAVAILABLE');
      expect(await budgets(phone, ip)).toEqual({
        code: 1,
        cooldown: 1,
        sent: 1,
        ip: 1,
      });
      expect((await start(phone)).body.code).toBe('PHONE_CODE_COOLDOWN');
      expect((await verify(phone, t.phoneCodes.lastCode(phone))).status).toBe(
        201,
      );
    });

    it('answers 503 where no sender is set up, and reserves nothing', async () => {
      t.phoneCodes.available = false;
      const phone = uniquePhone();
      const res = await start(phone);
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('PHONE_AUTH_UNAVAILABLE');
      expect(
        await t.redis.client.exists(PhoneCodeStore.keys(phone).cooldown),
      ).toBe(0);
    });
  });

  describe('the channel', () => {
    it('is named wherever the app words the code: before it asks, in the answer and in a refusal', async () => {
      t.phoneCodes.channel = 'whatsapp';
      const countries = await client(t).get('/auth/phone/countries');
      expect(countries.body.channel).toBe('whatsapp');

      const phone = uniquePhone();
      const sent = await start(phone, { locale: 'en' });
      expect(sent.body).toMatchObject({
        message: 'We sent you a code on WhatsApp.',
        channel: 'whatsapp',
      });
      const again = await start(phone);
      expect([again.body.code, again.body.params.channel]).toEqual([
        'PHONE_CODE_COOLDOWN',
        'whatsapp',
      ]);

      t.phoneCodes.failNext('recipient');
      const refused = await start(uniquePhone());
      expect([refused.body.code, refused.body.params]).toEqual([
        'PHONE_UNREACHABLE',
        { channel: 'whatsapp' },
      ]);
    });
  });

  describe('the flag', () => {
    const publicFlag = async () =>
      (await client(t).get('/feature-flags')).body.filter(
        (f: Json) => f.key === 'phone_auth',
      );

    it('is shown to the app as on only when a code can really be sent', async () => {
      expect(await publicFlag()).toEqual([
        {
          key: 'phone_auth',
          enabled: true,
          label: 'Phone sign-in (code by SMS or WhatsApp)',
          category: 'modules',
        },
      ]);
      t.phoneCodes.available = false;
      expect((await publicFlag())[0].enabled).toBe(false);
    });

    it('closes the routes while it is off, and a pending code with them', async () => {
      const phone = uniquePhone();
      const code = await codeFor(phone);
      const restore = await setFlags(t, admin, { phone_auth: false });
      try {
        expect((await publicFlag())[0].enabled).toBe(false);
        const other = uniquePhone();
        const sent = await start(other);
        expect([sent.status, sent.body.code]).toEqual([403, 'PHONE_AUTH_OFF']);
        expect(t.phoneCodes.count(other)).toBe(0);
        const res = await verify(phone, code);
        expect([res.status, res.body.code]).toEqual([403, 'PHONE_AUTH_OFF']);
        const list = await client(t).get('/auth/phone/countries');
        expect([list.status, list.body.code]).toEqual([403, 'PHONE_AUTH_OFF']);
      } finally {
        await restore();
      }
      // Refused before it was looked at, so it was not spent.
      expect((await verify(phone, code)).status).toBe(201);
    });
  });

  describe('what the team sees', () => {
    const codesSent = async () =>
      (await client(t, admin).get('/admin/analytics/monetization?days=1')).body
        .signIn.phoneCodesSent as number;

    it('counts each paid message, with the country and nothing of the person', async () => {
      const before = await codesSent();
      const phone = uniquePhone();
      await codeFor(phone);
      await wait(100);
      expect(await codesSent()).toBe(before + 1);

      const row = await t.prisma.clientEvent.findFirstOrThrow({
        where: { name: 'srv.phone_code_sent' },
        orderBy: { ts: 'desc' },
      });
      expect(row.userId).toBeNull();
      expect(row.props).toEqual({ channel: 'sms', country: 'EG' });

      // A dry run costs nothing and is not counted.
      t.phoneCodes.outcome = 'logged';
      await codeFor(uniquePhone());
      await wait(100);
      expect(await codesSent()).toBe(before + 1);
    });

    it('finds a player by the number, however it is typed, and shows it', async () => {
      const a = await phoneSignIn(t, { name: 'Mona' });
      for (const search of [
        a.phone,
        national(a.phone),
        `010 ${a.phone.slice(5, 9)} ${a.phone.slice(9)}`,
      ]) {
        const res = await client(t, admin).get(
          `/admin/users?search=${encodeURIComponent(search)}`,
        );
        expect(res.status).toBe(200);
        expect(res.body.items.map((u: Json) => u.id)).toContain(a.id);
        expect(res.body.items.find((u: Json) => u.id === a.id)).toMatchObject({
          phone: a.phone,
          name: 'Mona',
        });
      }
      const shown = await client(t, admin).get(`/admin/users/${a.id}`);
      expect(shown.body.phone).toBe(a.phone);
    });
  });

  describe('request bodies', () => {
    it('start refuses what it does not know', async () => {
      const phone = uniquePhone();
      for (const body of [
        {},
        { phone: '12' },
        { phone: '1'.repeat(33) },
        { phone, country: 'EGY' },
        { phone, locale: 'xx' },
        { phone, otp: '123456' },
      ]) {
        const res = await client(t).post('/auth/phone/start', body);
        expect([res.status, res.body.code]).toEqual([400, 'VALIDATION']);
      }
      expect(t.phoneCodes.count(phone)).toBe(0);
    });

    it('verify refuses what it does not know', async () => {
      const phone = uniquePhone();
      for (const body of [
        { phone, ageConfirmed: true },
        { phone, otp: '12345', ageConfirmed: true },
        { phone, otp: '1234567', ageConfirmed: true },
        { phone, otp: '123456', ageConfirmed: false },
        { phone, otp: '123456', ageConfirmed: true, name: 'A' },
        { phone, otp: '123456', ageConfirmed: true, guestUserId: 'x' },
        { phone, otp: '123456', ageConfirmed: true, isAdmin: true },
      ]) {
        const res = await client(t).post('/auth/phone/verify', body);
        expect([res.status, res.body.code]).toEqual([400, 'VALIDATION']);
      }
    });

    it('verify takes the number only in the international form start returned', async () => {
      const phone = uniquePhone();
      const code = await codeFor(phone);
      const res = await verify(national(phone), code);
      expect([res.status, res.body.code]).toEqual([400, 'PHONE_INVALID']);
      expect((await verify(phone, code)).status).toBe(201);
    });

    it('are in the OpenAPI document', async () => {
      const res = await client(t).get('/docs-json');
      const paths = Object.keys(res.body.paths);
      expect(paths).toContain('/api/auth/phone/start');
      expect(paths).toContain('/api/auth/phone/verify');
    });
  });
});
