import { TurnstileService } from './turnstile.service';
import { makeConfig, makeFlags } from '../../../test/kit/mocks';

describe('TurnstileService', () => {
  const fetchMock = jest.fn();
  const realFetch = global.fetch;
  beforeAll(() => {
    global.fetch = fetchMock;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });
  beforeEach(() => fetchMock.mockReset());

  const make = (
    env: Record<string, string> = { TURNSTILE_SECRET: 's3cret' },
    flags: Record<string, boolean> = {},
  ) => new TurnstileService(makeConfig(env) as any, makeFlags(flags) as any);

  const reply = (body: unknown) =>
    fetchMock.mockResolvedValue({ json: () => Promise.resolve(body) });

  it('skips when the signup_captcha flag is off', async () => {
    await expect(
      make(undefined, { signup_captcha: false }).verify(undefined),
    ).resolves.toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips when no secret is configured', async () => {
    await expect(make({}).verify(undefined)).resolves.toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a missing token once configured', async () => {
    await expect(make().verify(undefined)).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts secret, token and remote IP to Cloudflare', async () => {
    reply({ success: true });
    await expect(make().verify('tok', '9.9.9.9')).resolves.toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
    );
    expect(init.method).toBe('POST');
    const body = init.body as URLSearchParams;
    expect(body.get('secret')).toBe('s3cret');
    expect(body.get('response')).toBe('tok');
    expect(body.get('remoteip')).toBe('9.9.9.9');
  });

  it('omits remoteip when unknown', async () => {
    reply({ success: true });
    await make().verify('tok');
    expect(
      (fetchMock.mock.calls[0][1].body as URLSearchParams).has('remoteip'),
    ).toBe(false);
  });

  it.each([[{ success: false }], [{}], [{ success: 'true' }]])(
    'refuses a non-success answer %p',
    async (body) => {
      reply(body);
      await expect(make().verify('tok')).resolves.toBe(false);
    },
  );

  it('fails open on a network error', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNRESET'));
    await expect(make().verify('tok')).resolves.toBe(true);
  });
});
