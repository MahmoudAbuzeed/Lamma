import { Logger } from '@nestjs/common';
import { PhoneCodeService } from './phone-code.service';
import { PhoneCodeDeliveryError } from './transports/phone-code-transport';
import { makeConfig } from '../../test/kit/mocks';

describe('PhoneCodeService', () => {
  const fetchMock = jest.fn();
  const realFetch = global.fetch;
  let log: jest.SpyInstance;
  let warn: jest.SpyInstance;
  beforeAll(() => {
    global.fetch = fetchMock;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });
  beforeEach(() => {
    fetchMock.mockReset().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: () => Promise.resolve({ messages: [{ id: 'wamid.1' }] }),
    });
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  const WHATSAPP = {
    WHATSAPP_ACCESS_TOKEN: 'EAAG-test-token',
    WHATSAPP_PHONE_NUMBER_ID: '1098765',
    WHATSAPP_OTP_TEMPLATE: 'lamma_code',
  };
  const TWILIO = {
    TWILIO_ACCOUNT_SID: 'ACtest',
    TWILIO_AUTH_TOKEN: 'twilio-test-token',
    TWILIO_SMS_FROM: 'Lamma',
  };
  const TWILIO_URL =
    'https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages.json';
  const WHATSAPP_URL = 'https://graph.facebook.com/v26.0/1098765/messages';
  const make = (env: Record<string, unknown> = {}) =>
    new PhoneCodeService(makeConfig(env) as any);
  const message = {
    to: '+201001234567',
    code: '482913',
    locale: 'en' as const,
  };
  const logged = (spy: jest.SpyInstance) =>
    spy.mock.calls.map(([line]) => String(line)).join('\n');

  describe('with WhatsApp configured', () => {
    it('sends through the Cloud API and says so without the number or the code', async () => {
      const service = make({ ...WHATSAPP, NODE_ENV: 'production' });
      expect(service.canSend()).toBe(true);
      expect(service.channel).toBe('whatsapp');

      await expect(service.send(message)).resolves.toBe('sent');

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('https://graph.facebook.com/v26.0/1098765/messages');
      expect(JSON.parse(init.body).template.language.code).toBe('en');
      expect(logged(log)).toContain('+20******4567');
      expect(logged(log)).not.toContain('201001234567');
      expect(logged(log)).not.toContain('482913');
    });

    it('takes the template languages and the Graph version from the settings', async () => {
      await make({
        ...WHATSAPP,
        WHATSAPP_OTP_LANG_EN: 'en_US',
        WHATSAPP_GRAPH_VERSION: 'v25.0',
      }).send(message);

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('https://graph.facebook.com/v25.0/1098765/messages');
      expect(JSON.parse(init.body).template.language.code).toBe('en_US');
    });

    it('passes a refusal on as it is', async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        headers: new Headers(),
        json: () => Promise.resolve({ error: { code: 131026 } }),
      });
      await expect(make(WHATSAPP).send(message)).rejects.toMatchObject({
        kind: 'recipient',
      });
    });
  });

  describe('with SMS configured', () => {
    it('sends a text through Twilio and says so without the number or the code', async () => {
      const service = make({ ...TWILIO, NODE_ENV: 'production' });
      expect(service.canSend()).toBe(true);
      expect(service.channel).toBe('sms');

      await expect(service.send(message)).resolves.toBe('sent');

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(TWILIO_URL);
      const form = new URLSearchParams(init.body as string);
      expect(form.get('To')).toBe('+201001234567');
      expect(form.get('From')).toBe('Lamma');
      expect(form.get('Body')).toContain('482913');
      expect(logged(log)).toContain('Phone codes go out via sms');
      expect(logged(log)).toContain('Code sent via sms to +20******4567');
      expect(logged(log)).not.toContain('201001234567');
      expect(logged(log)).not.toContain('482913');
    });

    it('passes a refusal on as it is', async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        headers: new Headers(),
        json: () => Promise.resolve({ code: 21614, message: 'not a mobile' }),
      });
      await expect(make(TWILIO).send(message)).rejects.toMatchObject({
        kind: 'recipient',
      });
    });
  });

  describe('with both configured', () => {
    it('sends on WhatsApp, the cheaper one, when no channel is named', async () => {
      const service = make({ ...TWILIO, ...WHATSAPP });
      expect(service.channel).toBe('whatsapp');
      await service.send(message);
      expect(fetchMock.mock.calls[0][0]).toBe(WHATSAPP_URL);
    });

    it.each([
      ['sms', TWILIO_URL],
      ['whatsapp', WHATSAPP_URL],
    ] as const)(
      'sends on %s when it is the one named',
      async (channel, url) => {
        const service = make({
          ...TWILIO,
          ...WHATSAPP,
          PHONE_CODE_CHANNEL: channel,
        });
        expect(service.channel).toBe(channel);
        await service.send(message);
        expect(fetchMock.mock.calls[0][0]).toBe(url);
      },
    );
  });

  describe('with a channel named and its provider not set up', () => {
    it.each([
      ['sms', WHATSAPP],
      ['whatsapp', TWILIO],
    ] as const)(
      'does not send %s codes over the other provider',
      async (channel, other) => {
        const service = make({
          ...other,
          PHONE_CODE_CHANNEL: channel,
          NODE_ENV: 'production',
        });
        expect(service.canSend()).toBe(false);
        expect(service.channel).toBe(channel);
        await expect(service.send(message)).rejects.toMatchObject({
          kind: 'provider',
        });
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );
  });

  describe('with no provider', () => {
    it('logs the code outside production, in a line a script can read', async () => {
      const service = make({ NODE_ENV: 'development' });
      expect(service.canSend()).toBe(true);
      expect(service.channel).toBe('sms');

      await expect(service.send(message)).resolves.toBe('logged');

      expect(fetchMock).not.toHaveBeenCalled();
      expect(logged(log)).toContain(
        '[PHONE-DRY] To: +201001234567 | channel=sms | code=482913',
      );
    });

    it('names the channel the settings name in a dry run', async () => {
      const service = make({ PHONE_CODE_CHANNEL: 'whatsapp' });
      expect(service.channel).toBe('whatsapp');
      await service.send(message);
      expect(logged(log)).toContain('channel=whatsapp | code=482913');
    });

    it('reads a channel it does not know as none named', () => {
      expect(make({ PHONE_CODE_CHANNEL: 'pigeon' }).channel).toBe('sms');
    });

    it('refuses in production and logs no code', async () => {
      const service = make({ NODE_ENV: 'production' });
      expect(service.canSend()).toBe(false);

      const err: unknown = await service.send(message).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(PhoneCodeDeliveryError);
      expect((err as PhoneCodeDeliveryError).kind).toBe('provider');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(logged(log)).not.toContain('482913');
      expect(logged(warn)).toContain('phone sign-in is off');
    });
  });

  it.each([
    ['the token', 'WHATSAPP_ACCESS_TOKEN'],
    ['the number id', 'WHATSAPP_PHONE_NUMBER_ID'],
    ['the template', 'WHATSAPP_OTP_TEMPLATE'],
  ])('stays off, and names what is missing, without %s', (_what, key) => {
    const service = make({
      ...WHATSAPP,
      [key]: '',
      NODE_ENV: 'production',
    });
    expect(service.canSend()).toBe(false);
    expect(logged(warn)).toContain(`WhatsApp codes are off: ${key} not set`);
  });

  it.each([
    ['the account', 'TWILIO_ACCOUNT_SID'],
    ['the token', 'TWILIO_AUTH_TOKEN'],
    ['the sender', 'TWILIO_SMS_FROM'],
  ])(
    'stays off, and names what is missing, without %s of Twilio',
    (_what, key) => {
      const service = make({ ...TWILIO, [key]: '', NODE_ENV: 'production' });
      expect(service.canSend()).toBe(false);
      expect(logged(warn)).toContain(`SMS codes are off: ${key} not set`);
    },
  );

  it('falls back to SMS when WhatsApp is only half set up', () => {
    const service = make({ ...TWILIO, WHATSAPP_OTP_TEMPLATE: 'lamma_code' });
    expect(service.channel).toBe('sms');
    expect(logged(warn)).toContain('WhatsApp codes are off');
  });

  it('does not warn about a provider when none of its settings is there', () => {
    make({ NODE_ENV: 'development' });
    expect(logged(warn)).not.toContain('codes are off');
  });
});
