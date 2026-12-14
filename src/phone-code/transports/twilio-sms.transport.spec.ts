import { PhoneCodeDeliveryError } from './phone-code-transport';
import { TwilioSmsTransport } from './twilio-sms.transport';

describe('TwilioSmsTransport', () => {
  const fetchMock = jest.fn();
  const realFetch = global.fetch;
  beforeAll(() => {
    global.fetch = fetchMock;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });
  beforeEach(() => fetchMock.mockReset());

  const SID = `AC${'0123456789abcdef'.repeat(2)}`;
  const TOKEN = 'twilio-test-token';
  const message = {
    to: '+201001234567',
    code: '482913',
    locale: 'en' as const,
  };

  const reply = (
    status: number,
    body: unknown = { sid: 'SM1', status: 'queued' },
  ) => ({
    ok: status >= 200 && status < 300,
    status,
    statusText: 'status text',
    headers: new Headers(),
    json: () => Promise.resolve(body),
  });
  const twilioError = (code: number, text = 'why', status = 400) => ({
    code,
    message: text,
    more_info: `https://www.twilio.com/docs/errors/${code}`,
    status,
  });

  const make = (from = 'Lamma') => {
    const sleep = jest.fn((_ms: number) => Promise.resolve());
    const transport = new TwilioSmsTransport(
      { accountSid: SID, authToken: TOKEN, from },
      sleep,
    );
    return { transport, sleep };
  };
  const sentForm = (call = 0) =>
    new URLSearchParams(fetchMock.mock.calls[call][1].body as string);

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

  it('is the sms channel', () => {
    expect(make().transport.name).toBe('sms');
  });

  it('posts one text with the code to the account, signed with its token', async () => {
    fetchMock.mockResolvedValue(reply(201));
    await make().transport.deliver(message);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      `https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json`,
    );
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      authorization: `Basic ${Buffer.from(`${SID}:${TOKEN}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(Object.fromEntries(sentForm())).toEqual({
      To: '+201001234567',
      From: 'Lamma',
      Body: 'Lamma: your sign-in code is 482913. It works for 10 minutes. Do not share it.',
    });
  });

  it('writes the text in the language asked for', async () => {
    fetchMock.mockResolvedValue(reply(201));
    await make().transport.deliver({ ...message, locale: 'ar-EG' });
    expect(sentForm().get('Body')).toBe(
      'لمّة: كود الدخول 482913. شغال 10 دقايق. ما تقولوش لحد.',
    );
  });

  it('sends from a Twilio number as it is', async () => {
    fetchMock.mockResolvedValue(reply(201));
    await make('+15005550006').transport.deliver(message);
    expect(sentForm().get('From')).toBe('+15005550006');
    expect(sentForm().has('MessagingServiceSid')).toBe(false);
  });

  it('names a Messaging Service instead of a sender when given its SID', async () => {
    fetchMock.mockResolvedValue(reply(201));
    const service = `MG${'0123456789ABCDEF'.repeat(2)}`;
    await make(service).transport.deliver(message);
    expect(sentForm().get('MessagingServiceSid')).toBe(service);
    expect(sentForm().has('From')).toBe(false);
  });

  it.each([
    [21211, 'an invalid number'],
    [21614, 'a number that is no mobile'],
    [21635, 'a landline'],
    [21610, 'a number that sent STOP'],
  ])('reports #%i (%s) as the recipient, with no retry', async (code) => {
    fetchMock.mockResolvedValue(reply(400, twilioError(code)));
    const { transport, sleep } = make();
    const err = await failure(transport.deliver(message));
    expect(err.kind).toBe('recipient');
    expect(err.message).toBe(`Twilio 400 #${code} why`);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it.each([
    [20003, 401, 'a wrong token'],
    [21408, 400, 'a country the account has not opened'],
    [21612, 400, 'a sender that cannot reach the number'],
    [21606, 400, 'a sender the account does not own'],
    [21608, 400, 'a trial account and an unverified number'],
  ])(
    'reports #%i as the provider, with no retry',
    async (code, status, _what) => {
      fetchMock.mockResolvedValue(
        reply(status, twilioError(code, 'no', status)),
      );
      const { transport, sleep } = make();
      const err = await failure(transport.deliver(message));
      expect(err.kind).toBe('provider');
      expect(err.message).toBe(`Twilio ${status} #${code} no`);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    },
  );

  it.each([
    [429, twilioError(20429, 'Too many requests', 429)],
    [500, twilioError(20500, 'Internal server error', 500)],
    [503, undefined],
  ])('tries once more after a %i, then sends', async (status, body) => {
    fetchMock
      .mockResolvedValueOnce(reply(status, body))
      .mockResolvedValueOnce(reply(201));
    const { transport, sleep } = make();
    await expect(transport.deliver(message)).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(500);
    expect(fetchMock.mock.calls[1][1].body).toBe(
      fetchMock.mock.calls[0][1].body,
    );
  });

  it('gives up after the second refusal', async () => {
    fetchMock.mockResolvedValue(reply(429, twilioError(20429, 'slow', 429)));
    const { transport } = make();
    const err = await failure(transport.deliver(message));
    expect(err.kind).toBe('provider');
    expect(err.message).toBe('Twilio 429 #20429 slow');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never repeats a request that got no answer: it may have been sent', async () => {
    fetchMock.mockRejectedValue(new Error('The operation was aborted'));
    const { transport, sleep } = make();
    const err = await failure(transport.deliver(message));
    expect(err.kind).toBe('timeout');
    expect(err.message).toBe(
      'Twilio gave no answer: The operation was aborted',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('keeps the number out of the error, with or without its plus', async () => {
    fetchMock.mockResolvedValue(
      reply(
        400,
        twilioError(
          21608,
          'The number +201001234567 is unverified (201001234567).',
        ),
      ),
    );
    const err = await failure(make().transport.deliver(message));
    expect(err.message).toBe(
      'Twilio 400 #21608 The number +20******4567 is unverified (+20******4567).',
    );
    expect(err.message).not.toContain('1001234567');
  });

  it.each([
    ['is not JSON', () => Promise.reject(new Error('Unexpected token <'))],
    ['is null', () => Promise.resolve(null)],
    ['has a code that is no number', () => Promise.resolve({ code: 'x' })],
  ])('falls back to the status when the error body %s', async (_what, json) => {
    fetchMock.mockResolvedValue({ ...reply(400), json });
    const err = await failure(make().transport.deliver(message));
    expect(err.kind).toBe('provider');
    expect(err.message).toBe('Twilio 400 status text');
  });
});
