import * as crypto from 'crypto';
import { Logger } from '@nestjs/common';
import { SignJWT, jwtVerify } from 'jose';
import { AppleTokenClient } from './apple-token.client';
import { makeConfig } from '../../test/kit/mocks';

const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
  namedCurve: 'P-256',
});
const P8 = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const ENV = {
  APPLE_TEAM_ID: 'TEAM123456',
  APPLE_KEY_ID: 'KEY1234567',
  APPLE_PRIVATE_KEY: P8,
};

const fetchMock = jest.fn();
const answer = (status: number, body: unknown) => ({
  status,
  text: () =>
    Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
});

/** An id token as Apple's token endpoint returns one; nobody checks its signature. */
const idTokenFor = (sub: unknown) =>
  new SignJWT({ sub } as Record<string, unknown>)
    .setProtectedHeader({ alg: 'HS256' })
    .sign(Buffer.from('not-apple'));

async function make(env: Record<string, string> = ENV) {
  const client = new AppleTokenClient(makeConfig(env) as any);
  await client.onModuleInit();
  return client;
}

/** The form of the last call, with its client secret verified and opened. */
async function lastCall() {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  const form = Object.fromEntries(init.body as URLSearchParams);
  const secret = await jwtVerify(form.client_secret, publicKey);
  return { url, init, form, secret };
}

describe('AppleTokenClient', () => {
  const realFetch = global.fetch;
  let logged: jest.SpyInstance[];
  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock;
    logged = [
      jest.spyOn(Logger.prototype, 'error').mockImplementation(),
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(),
    ];
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => {
    global.fetch = realFetch;
  });

  describe('configuration', () => {
    it.each(['APPLE_TEAM_ID', 'APPLE_KEY_ID', 'APPLE_PRIVATE_KEY'])(
      'is off without %s, and calls nobody',
      async (missing) => {
        const client = await make({ ...ENV, [missing]: '' });
        expect(client.configured).toBe(false);
        expect(await client.exchange('code', 'app.id')).toEqual({
          ok: false,
          reason: 'unavailable',
        });
        expect(await client.revoke('token', 'app.id')).toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it('reads the key as a PEM, as base64, and with escaped line breaks', async () => {
      for (const value of [
        P8,
        Buffer.from(P8).toString('base64'),
        P8.trim().replace(/\n/g, '\\n'),
      ]) {
        expect(
          (await make({ ...ENV, APPLE_PRIVATE_KEY: value })).configured,
        ).toBe(true);
      }
    });

    it('is off, and says so, when the key is not a key', async () => {
      const client = await make({ ...ENV, APPLE_PRIVATE_KEY: 'bm90IGEga2V5' });
      expect(client.configured).toBe(false);
      expect(logged[0]).toHaveBeenCalledWith(
        expect.stringContaining('APPLE_PRIVATE_KEY is not a .p8 key'),
      );
    });
  });

  describe('exchange', () => {
    it('posts the code as the app, with a client secret the team key signed', async () => {
      fetchMock.mockResolvedValue(
        answer(200, {
          refresh_token: 'r.refresh',
          id_token: await idTokenFor('apple-sub-1'),
        }),
      );
      const client = await make();
      expect(await client.exchange('c.code', 'app.lamma.lamma')).toEqual({
        ok: true,
        refreshToken: 'r.refresh',
        appleId: 'apple-sub-1',
      });

      const { url, init, form, secret } = await lastCall();
      expect(url).toBe('https://appleid.apple.com/auth/token');
      expect(init.method).toBe('POST');
      expect(init.headers).toEqual({
        'content-type': 'application/x-www-form-urlencoded',
      });
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(form).toMatchObject({
        client_id: 'app.lamma.lamma',
        grant_type: 'authorization_code',
        code: 'c.code',
      });
      expect(secret.protectedHeader).toEqual({
        alg: 'ES256',
        kid: 'KEY1234567',
      });
      expect(secret.payload).toMatchObject({
        iss: 'TEAM123456',
        aud: 'https://appleid.apple.com',
        sub: 'app.lamma.lamma',
      });
      const { iat, exp } = secret.payload as { iat: number; exp: number };
      expect(exp - iat).toBe(300);
    });

    it('reports a code Apple does not accept as refused', async () => {
      fetchMock.mockResolvedValue(answer(400, { error: 'invalid_grant' }));
      expect(await (await make()).exchange('used', 'app.id')).toEqual({
        ok: false,
        reason: 'refused',
      });
      expect(logged[0]).not.toHaveBeenCalled();
    });

    it.each([
      ['a wrong key or client', 400, { error: 'invalid_client' }],
      ['an outage', 503, 'Service Unavailable'],
      ['an answer with no refresh token', 200, { id_token: 'x.y.z' }],
      ['an answer with no readable user', 200, { refresh_token: 'r' }],
    ])('reports %s as unavailable, and logs it', async (_l, status, body) => {
      fetchMock.mockResolvedValue(answer(status, body));
      expect(await (await make()).exchange('code', 'app.id')).toEqual({
        ok: false,
        reason: 'unavailable',
      });
      expect(logged[0]).toHaveBeenCalled();
    });

    it('does not take a user id that is not a string', async () => {
      fetchMock.mockResolvedValue(
        answer(200, { refresh_token: 'r', id_token: await idTokenFor(42) }),
      );
      expect((await (await make()).exchange('code', 'app.id')).ok).toBe(false);
    });

    it('reports no answer as unavailable, naming only the kind of failure', async () => {
      const err = new Error('connect ECONNREFUSED secret-detail');
      err.name = 'TimeoutError';
      fetchMock.mockRejectedValue(err);
      expect(await (await make()).exchange('code', 'app.id')).toEqual({
        ok: false,
        reason: 'unavailable',
      });
      expect(logged[1]).toHaveBeenCalledWith(
        'Apple token did not answer: TimeoutError',
      );
    });

    it('logs Apple’s error only when it looks like one of its codes', async () => {
      fetchMock.mockResolvedValue(
        answer(400, { error: 'c.code leaked <here>' }),
      );
      await (await make()).exchange('c.code', 'app.id');
      expect(logged[0]).toHaveBeenCalledWith(
        'Apple refused a code exchange: 400 unknown',
      );
    });
  });

  describe('revoke', () => {
    it('posts the refresh token, and is done on 200', async () => {
      fetchMock.mockResolvedValue(answer(200, ''));
      expect(await (await make()).revoke('r.refresh', 'app.lamma.lamma')).toBe(
        true,
      );
      const { url, form, secret } = await lastCall();
      expect(url).toBe('https://appleid.apple.com/auth/revoke');
      expect(form).toMatchObject({
        client_id: 'app.lamma.lamma',
        token: 'r.refresh',
        token_type_hint: 'refresh_token',
      });
      expect(secret.payload.sub).toBe('app.lamma.lamma');
    });

    it('is not done on a refusal, which is logged without the token', async () => {
      fetchMock.mockResolvedValue(answer(400, { error: 'invalid_client' }));
      expect(await (await make()).revoke('r.refresh', 'app.id')).toBe(false);
      expect(logged[0]).toHaveBeenCalledWith(
        'Apple refused a revocation: 400 invalid_client',
      );
    });

    it('is not done when Apple does not answer', async () => {
      fetchMock.mockRejectedValue(new TypeError('fetch failed'));
      expect(await (await make()).revoke('r.refresh', 'app.id')).toBe(false);
      expect(logged[1]).toHaveBeenCalledWith(
        'Apple revoke did not answer: TypeError',
      );
    });
  });
});
