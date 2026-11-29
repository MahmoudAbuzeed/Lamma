import { ResendTransport } from './resend.transport';
import type { OutgoingMail } from './mail-transport';

describe('ResendTransport', () => {
  const fetchMock = jest.fn();
  const realFetch = global.fetch;
  beforeAll(() => {
    global.fetch = fetchMock;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });
  beforeEach(() => fetchMock.mockReset());

  const KEY = 're_test_key_123';
  const mail: OutgoingMail = {
    from: '"Lamma" <no-reply@lamma.game>',
    to: 'player@gmail.com',
    subject: 'Your code',
    html: '<p>123456</p>',
    text: '123456',
  };

  const reply = (
    status: number,
    body: unknown = { id: 'email_1' },
    headers: Record<string, string> = {},
  ) => ({
    ok: status >= 200 && status < 300,
    status,
    statusText: 'status text',
    headers: new Headers(headers),
    json: () => Promise.resolve(body),
  });

  const make = () => {
    const sleep = jest.fn((_ms: number) => Promise.resolve());
    return { transport: new ResendTransport(KEY, sleep), sleep };
  };

  it('posts the message with the bearer key and an idempotency key', async () => {
    fetchMock.mockResolvedValue(reply(200));
    await make().transport.deliver({ ...mail, replyTo: 'team@lamma.game' });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.method).toBe('POST');
    expect(init.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(init.headers['content-type']).toBe('application/json');
    expect(init.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(init.body)).toEqual({
      from: mail.from,
      to: [mail.to],
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      reply_to: 'team@lamma.game',
    });
  });

  it('leaves out empty optional fields', async () => {
    fetchMock.mockResolvedValue(reply(200));
    await make().transport.deliver({ ...mail, text: undefined });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).not.toHaveProperty('text');
    expect(body).not.toHaveProperty('reply_to');
  });

  it('gives each message its own idempotency key', async () => {
    fetchMock.mockResolvedValue(reply(200));
    const { transport } = make();
    await transport.deliver(mail);
    await transport.deliver(mail);
    const [a, b] = fetchMock.mock.calls.map(
      ([, init]) => init.headers['idempotency-key'],
    );
    expect(a).not.toBe(b);
  });

  it('retries a 429 after Retry-After with the same idempotency key', async () => {
    fetchMock
      .mockResolvedValueOnce(
        reply(429, { name: 'rate_limit_exceeded' }, { 'retry-after': '2' }),
      )
      .mockResolvedValueOnce(reply(200));
    const { transport, sleep } = make();
    await transport.deliver(mail);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(2000);
    const keys = fetchMock.mock.calls.map(
      ([, init]) => init.headers['idempotency-key'],
    );
    expect(keys[0]).toBe(keys[1]);
  });

  it('caps a long Retry-After', async () => {
    fetchMock
      .mockResolvedValueOnce(reply(429, {}, { 'retry-after': '3600' }))
      .mockResolvedValueOnce(reply(200));
    const { transport, sleep } = make();
    await transport.deliver(mail);
    expect(sleep).toHaveBeenCalledWith(10_000);
  });

  it('backs off 1 s then 3 s on server errors, then gives up', async () => {
    fetchMock.mockResolvedValue(
      reply(503, { name: 'internal_server_error', message: 'down' }),
    );
    const { transport, sleep } = make();
    await expect(transport.deliver(mail)).rejects.toThrow(
      'Resend 503 internal_server_error: down',
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1000, 3000]);
  });

  it('retries a timeout or network failure', async () => {
    fetchMock
      .mockRejectedValueOnce(
        new DOMException('The operation timed out.', 'TimeoutError'),
      )
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(reply(200));
    await make().transport.deliver(mail);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('retries a 409 while the first request with that key is in flight', async () => {
    fetchMock
      .mockResolvedValueOnce(
        reply(409, { name: 'concurrent_idempotent_requests' }),
      )
      .mockResolvedValueOnce(reply(200));
    await make().transport.deliver(mail);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fails at once on a refusal such as an unverified domain', async () => {
    fetchMock.mockResolvedValue(
      reply(403, {
        statusCode: 403,
        name: 'validation_error',
        message: 'The lamma.game domain is not verified.',
      }),
    );
    const { transport, sleep } = make();
    const error = await transport.deliver(mail).catch((e: Error) => e);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      'Resend 403 validation_error: The lamma.game domain is not verified.',
    );
    expect((error as Error).message).not.toContain(KEY);
    expect((error as Error).message).not.toContain(mail.to);
  });

  it('falls back to the status text when the error body is not JSON', async () => {
    fetchMock.mockResolvedValue({
      ...reply(401),
      json: () => Promise.reject(new SyntaxError('not json')),
    });
    await expect(make().transport.deliver(mail)).rejects.toThrow(
      'Resend 401 status text',
    );
  });
});
