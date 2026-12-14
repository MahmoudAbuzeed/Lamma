import { HttpException, Logger } from '@nestjs/common';
import { PhoneAuthService } from './phone-auth.service';
import { PhoneCodeDeliveryError } from '../phone-code/transports/phone-code-transport';
import { makeConfig, makeFlags, makePrisma } from '../../test/kit/mocks';

type Row = Record<string, any>;

/** The coded body of a thrown HttpException, plus its status. */
async function failure(p: Promise<unknown>): Promise<Row> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException)
      return { status: e.getStatus(), ...(e.getResponse() as Row) };
    throw e;
  }
  throw new Error('expected a rejection');
}

describe('PhoneAuthService', () => {
  const PHONE = '+201001234567';
  let error: jest.SpyInstance;
  beforeEach(() => {
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  function setup(
    opts: {
      flags?: Record<string, boolean>;
      env?: Row;
      canSend?: boolean;
      channel?: 'sms' | 'whatsapp';
    } = {},
  ) {
    const auth = {
      phoneLogin: jest.fn().mockResolvedValue({
        user: { id: 'u1' },
        accessToken: 'a',
        refreshToken: 'r',
        isNewUser: true,
      }),
    };
    const store = {
      lockedForSeconds: jest.fn().mockResolvedValue(0),
      reserve: jest.fn().mockResolvedValue({ ok: true }),
      put: jest.fn().mockResolvedValue(undefined),
      release: jest.fn().mockResolvedValue(undefined),
      check: jest.fn().mockResolvedValue({ result: 'ok' }),
      claimPow: jest.fn().mockResolvedValue(true),
    };
    const codes = {
      channel: opts.channel ?? 'sms',
      canSend: jest.fn().mockReturnValue(opts.canSend ?? true),
      send: jest.fn().mockResolvedValue('sent'),
    };
    const flags = makeFlags(opts.flags ?? { phone_auth: true });
    const pow = {
      verify: jest.fn().mockReturnValue(true),
      challengeId: jest.fn().mockReturnValue(null),
    };
    const turnstile = { verify: jest.fn().mockResolvedValue(true) };
    const prisma = makePrisma();
    const service = new PhoneAuthService(
      auth as any,
      store as any,
      codes as any,
      flags as any,
      pow as any,
      turnstile as any,
      prisma as any,
      makeConfig(opts.env ?? {}) as any,
    );
    return { service, auth, store, codes, flags, pow, turnstile, prisma };
  }

  describe('start', () => {
    it('sends a fresh six-digit code and says where, and for how long', async () => {
      const { service, store, codes, prisma } = setup();
      const res = await service.start(
        { phone: '0100 123 4567', country: 'EG', locale: 'en' },
        { ip: '1.1.1.1' },
      );

      expect(res).toEqual({
        message: 'We sent you a code by text message.',
        phone: PHONE,
        channel: 'sms',
        expiresInSeconds: 600,
        resendInSeconds: 60,
      });
      expect(store.reserve).toHaveBeenCalledWith(PHONE, '1.1.1.1');
      const [, code] = store.put.mock.calls[0];
      expect(code).toMatch(/^\d{6}$/);
      expect(store.put).toHaveBeenCalledWith(PHONE, code);
      expect(codes.send).toHaveBeenCalledWith({
        to: PHONE,
        code,
        locale: 'en',
      });
      expect(JSON.stringify(res)).not.toContain(code);
      // One row per paid message, with nothing that names the person.
      expect(prisma.clientEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          name: 'srv.phone_code_sent',
          userId: null,
          props: { channel: 'sms', country: 'EG' },
        }),
      });
    });

    it('names WhatsApp when that is where the code went', async () => {
      const { service, prisma } = setup({ channel: 'whatsapp' });
      expect(
        await service.start({ phone: PHONE, locale: 'ar-EG' }),
      ).toMatchObject({
        message: 'بعتنا لك كود على واتساب.',
        channel: 'whatsapp',
      });
      expect(prisma.clientEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          props: { channel: 'whatsapp', country: 'EG' },
        }),
      });
    });

    it('reads a number without a country in the first allowed one', async () => {
      const { service } = setup({ env: { PHONE_AUTH_COUNTRIES: 'SA,EG' } });
      const res = await service.start({ phone: '0501234567' });
      expect(res.phone).toBe('+966501234567');
    });

    it('takes a number of any country when every country is open', async () => {
      const { service } = setup({ env: { PHONE_AUTH_COUNTRIES: '*' } });
      expect((await service.start({ phone: '+966501234567' })).phone).toBe(
        '+966501234567',
      );
      // Typed without its code, a number is read in the picked country, else Egypt.
      expect(
        (await service.start({ phone: '0501234567', country: 'SA' })).phone,
      ).toBe('+966501234567');
      expect((await service.start({ phone: '01001234567' })).phone).toBe(PHONE);
    });

    it('writes in the language of the request when the body names none', async () => {
      const { service, codes } = setup();
      const res = await service.start({ phone: PHONE }, { locale: 'ar' });
      expect(codes.send.mock.calls[0][0].locale).toBe('ar');
      expect(res.message).toBe('أرسلنا إليك رمزًا في رسالة نصية.');
    });

    it('counts nothing as spent for a code that was only logged', async () => {
      const { service, codes, prisma } = setup();
      codes.send.mockResolvedValue('logged');
      await service.start({ phone: PHONE });
      expect(prisma.clientEvent.create).not.toHaveBeenCalled();
    });

    it.each([
      ['missing', {}],
      ['off', { phone_auth: false }],
    ])('is off while the flag is %s', async (_what, flags) => {
      const { service, store, codes } = setup({ flags });
      expect(await failure(service.start({ phone: PHONE }))).toMatchObject({
        status: 403,
        code: 'PHONE_AUTH_OFF',
      });
      expect(store.reserve).not.toHaveBeenCalled();
      expect(codes.send).not.toHaveBeenCalled();
    });

    it('answers 503 where no code could go anywhere', async () => {
      const { service, store } = setup({ canSend: false });
      expect(await failure(service.start({ phone: PHONE }))).toMatchObject({
        status: 503,
        code: 'PHONE_AUTH_UNAVAILABLE',
      });
      expect(store.reserve).not.toHaveBeenCalled();
    });

    it.each([
      ['a landline', '+20223456789'],
      ['letters', 'call me'],
      ['a national number that is not Egyptian', '0501234567'],
    ])('refuses %s', async (_what, phone) => {
      const { service, store } = setup();
      expect(await failure(service.start({ phone }))).toMatchObject({
        status: 400,
        code: 'PHONE_INVALID',
      });
      expect(store.reserve).not.toHaveBeenCalled();
    });

    it('refuses a valid number from a country that is not allowed, and names the allowed ones', async () => {
      const { service, store } = setup({
        env: { PHONE_AUTH_COUNTRIES: 'EG, sa' },
      });
      expect(
        await failure(service.start({ phone: '+14155552671' })),
      ).toMatchObject({
        status: 400,
        code: 'PHONE_COUNTRY_UNSUPPORTED',
        params: { countries: 'EG,SA' },
      });
      expect(store.reserve).not.toHaveBeenCalled();
    });

    it('allows only Egypt when the setting is empty or unreadable', async () => {
      for (const PHONE_AUTH_COUNTRIES of [undefined, '', 'nowhere']) {
        const { service } = setup({ env: { PHONE_AUTH_COUNTRIES } });
        await expect(service.start({ phone: PHONE })).resolves.toBeDefined();
        expect(
          (await failure(service.start({ phone: '+966501234567' }))).code,
        ).toBe('PHONE_COUNTRY_UNSUPPORTED');
      }
    });

    describe('anti-bot checks', () => {
      it('refuses an unsolved proof of work before anything is reserved', async () => {
        const { service, pow, store } = setup();
        pow.verify.mockReturnValue(false);
        expect(
          await failure(service.start({ phone: PHONE, powSolution: 'x' })),
        ).toMatchObject({ status: 400, code: 'POW_FAILED' });
        expect(pow.verify).toHaveBeenCalledWith('x');
        expect(store.reserve).not.toHaveBeenCalled();
      });

      it('lets a solved challenge buy one code', async () => {
        const { service, pow, store, codes } = setup();
        pow.challengeId.mockReturnValue('sig-1');
        await service.start({ phone: PHONE, powSolution: 'solved' });
        expect(store.claimPow).toHaveBeenCalledWith('sig-1');

        store.claimPow.mockResolvedValue(false);
        expect(
          await failure(service.start({ phone: PHONE, powSolution: 'solved' })),
        ).toMatchObject({ status: 400, code: 'POW_FAILED' });
        expect(codes.send).toHaveBeenCalledTimes(1);
      });

      it('claims nothing while proof of work is off', async () => {
        const { service, store } = setup();
        await service.start({ phone: PHONE });
        expect(store.claimPow).not.toHaveBeenCalled();
      });

      it('refuses a failed captcha', async () => {
        const { service, turnstile, store } = setup();
        turnstile.verify.mockResolvedValue(false);
        expect(
          await failure(
            service.start(
              { phone: PHONE, turnstileToken: 'tok' },
              { ip: '1.1.1.1' },
            ),
          ),
        ).toMatchObject({ status: 400, code: 'CAPTCHA_FAILED' });
        expect(turnstile.verify).toHaveBeenCalledWith('tok', '1.1.1.1');
        expect(store.reserve).not.toHaveBeenCalled();
      });
    });

    it('sends nothing to a number locked by wrong codes, and says for how long', async () => {
      const { service, store, codes } = setup();
      store.lockedForSeconds.mockResolvedValue(601);
      expect(await failure(service.start({ phone: PHONE }))).toMatchObject({
        status: 403,
        code: 'OTP_LOCKED',
        params: { mins: 11 },
      });
      expect(store.reserve).not.toHaveBeenCalled();
      expect(codes.send).not.toHaveBeenCalled();
    });

    it('makes a number wait between codes', async () => {
      const { service, store, codes } = setup();
      store.reserve.mockResolvedValue({
        ok: false,
        reason: 'cooldown',
        seconds: 42,
      });
      const res = await failure(service.start({ phone: '0100 123 4567' }));
      // The number as the code screen needs it, outside the message that is logged.
      expect(res).toMatchObject({
        status: 429,
        code: 'PHONE_CODE_COOLDOWN',
        params: { seconds: 42, phone: PHONE, channel: 'sms' },
      });
      expect(res.message).not.toContain('1001234567');
      expect(store.put).not.toHaveBeenCalled();
      expect(codes.send).not.toHaveBeenCalled();
    });

    it.each(['number', 'ip'] as const)(
      'refuses past the daily cap of the %s',
      async (reason) => {
        const { service, store, codes } = setup();
        store.reserve.mockResolvedValue({ ok: false, reason });
        expect(await failure(service.start({ phone: PHONE }))).toMatchObject({
          status: 429,
          code: 'PHONE_CODE_LIMIT',
        });
        expect(codes.send).not.toHaveBeenCalled();
      },
    );

    it("answers 503 and says so in the log when the day's ceiling is reached", async () => {
      const { service, store, codes } = setup();
      store.reserve.mockResolvedValue({ ok: false, reason: 'global' });
      expect(await failure(service.start({ phone: PHONE }))).toMatchObject({
        status: 503,
        code: 'PHONE_AUTH_UNAVAILABLE',
      });
      expect(codes.send).not.toHaveBeenCalled();
      expect(String(error.mock.calls[0][0])).toContain(
        'PHONE_CODE_DAILY_GLOBAL_LIMIT',
      );
    });

    describe('when the provider does not take the message', () => {
      it('tells the person the number cannot be reached, and gives the send back', async () => {
        const { service, store, codes, prisma } = setup();
        codes.send.mockRejectedValue(
          new PhoneCodeDeliveryError('recipient', 'WhatsApp 400 #131026 x'),
        );
        expect(
          await failure(service.start({ phone: PHONE }, { ip: '1.1.1.1' })),
        ).toMatchObject({
          status: 400,
          code: 'PHONE_UNREACHABLE',
          params: { channel: 'sms' },
        });
        expect(store.release).toHaveBeenCalledWith(PHONE, '1.1.1.1');
        expect(prisma.clientEvent.create).not.toHaveBeenCalled();
      });

      it('answers 503 for a provider failure, and gives the send back', async () => {
        const { service, store, codes } = setup();
        codes.send.mockRejectedValue(
          new PhoneCodeDeliveryError('provider', 'WhatsApp 401 #190 expired'),
        );
        expect(
          await failure(service.start({ phone: PHONE }, { ip: '1.1.1.1' })),
        ).toMatchObject({ status: 503, code: 'PHONE_AUTH_UNAVAILABLE' });
        expect(store.release).toHaveBeenCalledWith(PHONE, '1.1.1.1');
      });

      // The message may still arrive and be charged for.
      it('keeps the code and the reservation after a request that got no answer', async () => {
        const { service, store, codes } = setup();
        codes.send.mockRejectedValue(
          new PhoneCodeDeliveryError('timeout', 'WhatsApp gave no answer'),
        );
        expect(await failure(service.start({ phone: PHONE }))).toMatchObject({
          status: 503,
          code: 'PHONE_AUTH_UNAVAILABLE',
        });
        expect(store.release).not.toHaveBeenCalled();
      });

      it('treats an unexpected error as a provider failure', async () => {
        const { service, store, codes } = setup();
        codes.send.mockRejectedValue(new Error('boom'));
        expect((await failure(service.start({ phone: PHONE }))).status).toBe(
          503,
        );
        expect(store.release).toHaveBeenCalled();
      });

      it('logs why, with the number masked and no code', async () => {
        const { service, store, codes } = setup();
        codes.send.mockRejectedValue(
          new PhoneCodeDeliveryError('provider', 'WhatsApp 401 #190 expired'),
        );
        await failure(service.start({ phone: PHONE }));
        const line = String(error.mock.calls[0][0]);
        expect(line).toBe(
          'Code for +20******4567 not sent (provider): WhatsApp 401 #190 expired',
        );
        expect(line).not.toContain(store.put.mock.calls[0][1]);
      });
    });
  });

  describe('countryList', () => {
    it('lists the open countries for the picker, the default first in its own field', () => {
      const { service } = setup({ env: { PHONE_AUTH_COUNTRIES: 'SA,EG' } });
      expect(service.countryList('en')).toEqual({
        defaultCountry: 'SA',
        channel: 'sms',
        countries: [
          { code: 'EG', dialCode: '+20', name: 'Egypt' },
          { code: 'SA', dialCode: '+966', name: 'Saudi Arabia' },
        ],
      });
      expect(service.countryList('ar').countries.map((c) => c.name)).toEqual([
        expect.stringContaining('السعودية'),
        'مصر',
      ]);
    });

    it('lists every country for *, read in Egypt by default', () => {
      const { service } = setup({ env: { PHONE_AUTH_COUNTRIES: '*' } });
      const list = service.countryList('en');
      expect(list.defaultCountry).toBe('EG');
      expect(list.countries.length).toBeGreaterThan(200);
      expect(list.countries).toContainEqual({
        code: 'US',
        dialCode: '+1',
        name: 'United States',
      });
    });

    it('is off with the flag', async () => {
      const { service } = setup({ flags: {} });
      expect(
        await failure(Promise.resolve().then(() => service.countryList('en'))),
      ).toMatchObject({ status: 403, code: 'PHONE_AUTH_OFF' });
    });
  });

  describe('verify', () => {
    const body = { phone: PHONE, otp: '482913', ageConfirmed: true };

    it('hands a proven number to the account side, with its country', async () => {
      const { service, store, auth } = setup();
      const ctx = { ip: '1.1.1.1', locale: 'en' as const };
      const res = await service.verify(
        { ...body, name: 'Mona', signupSource: 'invite' },
        ctx,
        'guest-1',
      );

      expect(store.check).toHaveBeenCalledWith(PHONE, '482913');
      expect(auth.phoneLogin).toHaveBeenCalledWith(
        { phone: PHONE, country: 'EG', name: 'Mona', signupSource: 'invite' },
        ctx,
        'guest-1',
      );
      expect(res).toMatchObject({ isNewUser: true, accessToken: 'a' });
    });

    it('accepts the number with spaces in it', async () => {
      const { service, store } = setup();
      await service.verify({ ...body, phone: '+20 100 123 4567' });
      expect(store.check).toHaveBeenCalledWith(PHONE, '482913');
    });

    it.each([
      ['missing', {}],
      ['off', { phone_auth: false }],
    ])(
      'is off while the flag is %s, so a pending code stops working too',
      async (_what, flags) => {
        const { service, store } = setup({ flags });
        expect(await failure(service.verify(body))).toMatchObject({
          status: 403,
          code: 'PHONE_AUTH_OFF',
        });
        expect(store.check).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['a national number', '01001234567'],
      ['a landline', '+20223456789'],
      ['nonsense', 'abc'],
    ])('refuses %s without touching a code', async (_what, phone) => {
      const { service, store } = setup();
      expect(await failure(service.verify({ ...body, phone }))).toMatchObject({
        status: 400,
        code: 'PHONE_INVALID',
      });
      expect(store.check).not.toHaveBeenCalled();
    });

    it('refuses a wrong code and signs nobody in', async () => {
      const { service, store, auth } = setup();
      store.check.mockResolvedValue({ result: 'invalid' });
      expect(await failure(service.verify(body))).toMatchObject({
        status: 400,
        code: 'OTP_INVALID',
      });
      expect(auth.phoneLogin).not.toHaveBeenCalled();
    });

    it('says how long a locked number has to wait', async () => {
      const { service, store, auth } = setup();
      store.check.mockResolvedValue({ result: 'locked', seconds: 899 });
      expect(await failure(service.verify(body))).toMatchObject({
        status: 403,
        code: 'OTP_LOCKED',
        params: { mins: 15 },
      });
      expect(auth.phoneLogin).not.toHaveBeenCalled();
    });

    it('passes on what the account side refuses', async () => {
      const { service, auth } = setup();
      auth.phoneLogin.mockRejectedValue(
        new HttpException({ code: 'ACCOUNT_SUSPENDED', message: 'x' }, 403),
      );
      expect(await failure(service.verify(body))).toMatchObject({
        status: 403,
        code: 'ACCOUNT_SUSPENDED',
      });
    });
  });
});
