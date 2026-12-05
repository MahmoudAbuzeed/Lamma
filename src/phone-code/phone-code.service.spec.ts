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

  describe('with no provider', () => {
    it('logs the code outside production, in a line a script can read', async () => {
      const service = make({ NODE_ENV: 'development' });
      expect(service.canSend()).toBe(true);
      expect(service.channel).toBe('whatsapp');

      await expect(service.send(message)).resolves.toBe('logged');

      expect(fetchMock).not.toHaveBeenCalled();
      expect(logged(log)).toContain(
        '[PHONE-DRY] To: +201001234567 | channel=whatsapp | code=482913',
      );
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

  it('does not warn about WhatsApp when none of its settings is there', () => {
    make({ NODE_ENV: 'development' });
    expect(logged(warn)).not.toContain('WhatsApp codes are off');
  });
});
