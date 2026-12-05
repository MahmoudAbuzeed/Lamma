import { PhoneCodeDeliveryError } from './phone-code-transport';
import { WhatsAppCloudTransport } from './whatsapp-cloud.transport';

describe('WhatsAppCloudTransport', () => {
  const fetchMock = jest.fn();
  const realFetch = global.fetch;
  beforeAll(() => {
    global.fetch = fetchMock;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });
  beforeEach(() => fetchMock.mockReset());

  const TOKEN = 'EAAG-test-token';
  const message = {
    to: '+201001234567',
    code: '482913',
    locale: 'ar-EG' as const,
  };

  const reply = (status: number, body: unknown = { messages: [{}] }) => ({
    ok: status >= 200 && status < 300,
    status,
    statusText: 'status text',
    headers: new Headers(),
    json: () => Promise.resolve(body),
  });
  const metaError = (code: number, details = 'why', message = 'what') => ({
    error: {
      message,
      type: 'OAuthException',
      code,
      error_data: { messaging_product: 'whatsapp', details },
      fbtrace_id: 'TRACE1',
    },
  });

  const make = () => {
    const sleep = jest.fn((_ms: number) => Promise.resolve());
    const transport = new WhatsAppCloudTransport(
      {
        accessToken: TOKEN,
        phoneNumberId: '1098765',
        template: 'lamma_code',
        languages: { ar: 'ar', en: 'en_US' },
        graphVersion: 'v26.0',
      },
      sleep,
    );
    return { transport, sleep };
  };

  const failure = async (
    promise: Promise<void>,
  ): Promise<PhoneCodeDeliveryError> => {
    const err: unknown = await promise.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(PhoneCodeDeliveryError);
    return err as PhoneCodeDeliveryError;
  };

  it('posts the authentication template with the code in the body and in the button', async () => {
    fetchMock.mockResolvedValue(reply(200));
    await make().transport.deliver(message);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://graph.facebook.com/v26.0/1098765/messages');
    expect(init.method).toBe('POST');
    expect(init.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(init.headers['content-type']).toBe('application/json');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(init.body)).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '201001234567',
      type: 'template',
      template: {
        name: 'lamma_code',
        language: { code: 'ar' },
        components: [
          { type: 'body', parameters: [{ type: 'text', text: '482913' }] },
          {
            type: 'button',
            sub_type: 'url',
            index: '0',
            parameters: [{ type: 'text', text: '482913' }],
          },
        ],
      },
    });
  });

  it.each([
    ['ar-EG', 'ar'],
    ['ar', 'ar'],
    ['en', 'en_US'],
  ] as const)(
    'writes to a %s player in the %s template',
    async (locale, code) => {
      fetchMock.mockResolvedValue(reply(200));
      await make().transport.deliver({ ...message, locale });
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body.template.language.code).toBe(code);
    },
  );

  it.each([131026, 131021])(
    'reports Meta code %i as a number that cannot be reached, without retrying',
    async (code) => {
      fetchMock.mockResolvedValue(reply(400, metaError(code)));
      const { transport, sleep } = make();
      const err = await failure(transport.deliver(message));
      expect(err.kind).toBe('recipient');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    },
  );

  it.each([190, 132001, 131042, 131056, 100])(
    'reports Meta code %i as a provider failure, without retrying',
    async (code) => {
      fetchMock.mockResolvedValue(reply(400, metaError(code)));
      const err = await failure(make().transport.deliver(message));
      expect(err.kind).toBe('provider');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([130429, 131016, 131000, 80007, 4])(
    'tries once more after the temporary Meta code %i',
    async (code) => {
      fetchMock
        .mockResolvedValueOnce(reply(400, metaError(code)))
        .mockResolvedValueOnce(reply(200));
      const { transport, sleep } = make();
      await transport.deliver(message);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(sleep).toHaveBeenCalledWith(500);
    },
  );

  it('gives up after the second refusal', async () => {
    fetchMock.mockResolvedValue(reply(400, metaError(130429)));
    const err = await failure(make().transport.deliver(message));
    expect(err.kind).toBe('provider');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([429, 500, 503])(
    'goes by the status when a %i carries no Meta error',
    async (status) => {
      fetchMock
        .mockResolvedValueOnce({
          ...reply(status),
          json: () => Promise.reject(new Error('not json')),
        })
        .mockResolvedValueOnce(reply(200));
      await make().transport.deliver(message);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it('does not retry a plain 400 that carries no Meta error', async () => {
    fetchMock.mockResolvedValue(reply(400, {}));
    const err = await failure(make().transport.deliver(message));
    expect(err.kind).toBe('provider');
    expect(err.message).toBe('WhatsApp 400 status text');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // A request that got no answer may still have been accepted and charged.
  it.each([
    ['a timeout', new DOMException('The operation timed out.', 'TimeoutError')],
    ['a dropped connection', new TypeError('fetch failed')],
  ])('never repeats a request after %s', async (_what, thrown) => {
    fetchMock.mockRejectedValue(thrown);
    const { transport, sleep } = make();
    const err = await failure(transport.deliver(message));
    expect(err.kind).toBe('timeout');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('names the Meta code and trace, and neither the token nor the full number', async () => {
    fetchMock.mockResolvedValue(
      reply(400, metaError(131026, 'Message to 201001234567 is undeliverable')),
    );
    const err = await failure(make().transport.deliver(message));
    expect(err.message).toBe(
      'WhatsApp 400 #131026 Message to +20******4567 is undeliverable (trace TRACE1)',
    );
    expect(err.message).not.toContain(TOKEN);
    expect(err.message).not.toContain('201001234567');
  });

  it('falls back to the message when Meta gives no details', async () => {
    fetchMock.mockResolvedValue(
      reply(401, {
        error: { message: 'Error validating access token', code: 190 },
      }),
    );
    const err = await failure(make().transport.deliver(message));
    expect(err.message).toBe('WhatsApp 401 #190 Error validating access token');
  });
});
