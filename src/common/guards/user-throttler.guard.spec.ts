import { generateKeyPairSync } from 'crypto';
import { ExecutionContext, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { ThrottlerStorage } from '@nestjs/throttler';
import { UserThrottlerGuard } from './user-throttler.guard';

/** Counts hits per key in memory; blocks once the limit is exceeded. */
function memoryStorage(): ThrottlerStorage & { keys: Set<string> } {
  const hits = new Map<string, number>();
  const keys = new Set<string>();
  return {
    keys,
    increment(key, _ttl, limit) {
      keys.add(key);
      const n = (hits.get(key) ?? 0) + 1;
      hits.set(key, n);
      return Promise.resolve({
        totalHits: n,
        timeToExpire: 1,
        isBlocked: n > limit,
        timeToBlockExpire: n > limit ? 1 : 0,
      });
    },
  };
}

class Ctl {
  handler() {
    return undefined;
  }
}

function contextFor(req: Record<string, unknown>) {
  const headers: Record<string, unknown> = {};
  const res = { header: (k: string, v: unknown) => (headers[k] = v) };
  const ctx = {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    getHandler: () => Ctl.prototype.handler,
    getClass: () => Ctl,
  } as unknown as ExecutionContext;
  return { ctx, headers };
}

const ISSUER = 'https://lamma.test';
const rsa = () =>
  generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
const appKeys = rsa();
const otherKeys = rsa();

function jwtFor(
  keys: { privateKey: string; publicKey: string },
  issuer = ISSUER,
) {
  return new JwtService({
    privateKey: keys.privateKey,
    publicKey: keys.publicKey,
    signOptions: { algorithm: 'RS256', expiresIn: '6h', issuer },
    verifyOptions: { algorithms: ['RS256'], issuer: ISSUER },
  });
}
const appJwt = jwtFor(appKeys);

async function makeGuard(limit = 2) {
  const storage = memoryStorage();
  const guard = new UserThrottlerGuard(
    { throttlers: [{ name: 'short', ttl: 1000, limit }] },
    storage,
    new Reflector(),
    appJwt,
  );
  await guard.onModuleInit();
  return { guard, storage };
}

const tracker = (guard: UserThrottlerGuard, req: object) =>
  (guard as unknown as { getTracker(r: object): Promise<string> }).getTracker(
    req,
  );

const bearer = (token: string, ip = '1.1.1.1') => ({
  ip,
  headers: { authorization: `Bearer ${token}` },
});

describe('UserThrottlerGuard', () => {
  describe('tracker', () => {
    it('keys a verified access token by its subject', async () => {
      const { guard } = await makeGuard();
      const token = appJwt.sign({ sub: 'u1', email: 'a@x', typ: 'access' });
      await expect(tracker(guard, bearer(token))).resolves.toBe('user:u1');
      await expect(
        tracker(guard, {
          ip: '9.9.9.9',
          headers: { authorization: `bearer ${token}` },
        }),
      ).resolves.toBe('user:u1');
    });

    it.each<[string, () => string]>([
      [
        'a refresh token',
        () => appJwt.sign({ sub: 'u1', email: 'a@x', typ: 'refresh' }),
      ],
      [
        'an expired token',
        () =>
          appJwt.sign(
            { sub: 'u1', email: 'a@x', typ: 'access' },
            { expiresIn: -10 },
          ),
      ],
      [
        'a token signed with another key',
        () =>
          jwtFor(otherKeys).sign({ sub: 'u1', email: 'a@x', typ: 'access' }),
      ],
      [
        'a token from another issuer',
        () =>
          jwtFor(appKeys, 'https://evil.test').sign({
            sub: 'u1',
            typ: 'access',
          }),
      ],
      [
        'an HS256 token',
        () =>
          new JwtService({ secret: 'shh' }).sign(
            { sub: 'u1', typ: 'access' },
            { issuer: ISSUER },
          ),
      ],
      [
        'an unsigned (alg none) token',
        () =>
          [
            Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url'),
            Buffer.from(
              JSON.stringify({ sub: 'u1', typ: 'access', iss: ISSUER }),
            ).toString('base64url'),
            '',
          ].join('.'),
      ],
      ['garbage', () => 'not-a-jwt'],
      ['a token with no subject', () => appJwt.sign({ typ: 'access' })],
    ])('falls back to the IP for %s', async (_label, token) => {
      const { guard } = await makeGuard();
      await expect(tracker(guard, bearer(token()))).resolves.toBe('ip:1.1.1.1');
    });

    it('falls back to the IP without a bearer header', async () => {
      const { guard } = await makeGuard();
      await expect(
        tracker(guard, { ip: '1.1.1.1', headers: {} }),
      ).resolves.toBe('ip:1.1.1.1');
      await expect(
        tracker(guard, {
          ip: '1.1.1.1',
          headers: { authorization: 'Basic dXNlcjpwdw==' },
        }),
      ).resolves.toBe('ip:1.1.1.1');
    });

    it('ignores a user object set before the guard', async () => {
      const { guard } = await makeGuard();
      await expect(
        tracker(guard, { user: { id: 'u1' }, ip: '1.1.1.1', headers: {} }),
      ).resolves.toBe('ip:1.1.1.1');
    });

    it('falls back to req.ip, then the socket address, then unknown', async () => {
      const { guard } = await makeGuard();
      await expect(tracker(guard, { ip: '1.1.1.1', socket: {} })).resolves.toBe(
        'ip:1.1.1.1',
      );
      await expect(
        tracker(guard, { socket: { remoteAddress: '2.2.2.2' } }),
      ).resolves.toBe('ip:2.2.2.2');
      await expect(tracker(guard, { socket: {} })).resolves.toBe('ip:unknown');
    });

    it('groups IPv6 clients by /64 and unwraps IPv4-mapped addresses', async () => {
      const { guard } = await makeGuard();
      await expect(
        tracker(guard, { ip: '2001:db8:1:2:aaaa::1' }),
      ).resolves.toBe('ip:2001:db8:1:2::/64');
      await expect(
        tracker(guard, { ip: '2001:db8:1:2:bbbb::9' }),
      ).resolves.toBe('ip:2001:db8:1:2::/64');
      await expect(tracker(guard, { ip: '::ffff:1.2.3.4' })).resolves.toBe(
        'ip:1.2.3.4',
      );
    });
  });

  it('answers 429 with the coded RATE_LIMITED body past the limit', async () => {
    const { guard } = await makeGuard(2);
    const { ctx, headers } = contextFor({ ip: '3.3.3.3', headers: {} });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(headers['X-RateLimit-Limit-short']).toBe(2);
    expect(headers['X-RateLimit-Remaining-short']).toBe(0);
    const err = (await guard
      .canActivate(ctx)
      .catch((e: unknown) => e)) as HttpException;
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(429);
    expect(err.getResponse()).toMatchObject({ code: 'RATE_LIMITED' });
    expect(headers['Retry-After-short']).toBe(1);
  });

  it('keeps separate counters per tracker', async () => {
    const { guard, storage } = await makeGuard(1);
    await guard.canActivate(contextFor({ ip: '4.4.4.4', headers: {} }).ctx);
    await expect(
      guard.canActivate(contextFor({ ip: '5.5.5.5', headers: {} }).ctx),
    ).resolves.toBe(true);
    expect(storage.keys.size).toBe(2);
  });

  it('shares one counter for a user across IPs, separate from other users on one IP', async () => {
    const { guard } = await makeGuard(1);
    const u1 = appJwt.sign({ sub: 'u1', typ: 'access' });
    const u2 = appJwt.sign({ sub: 'u2', typ: 'access' });
    await expect(
      guard.canActivate(contextFor(bearer(u1, '6.6.6.1')).ctx),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(contextFor(bearer(u1, '6.6.6.2')).ctx),
    ).rejects.toBeInstanceOf(HttpException);
    await expect(
      guard.canActivate(contextFor(bearer(u2, '6.6.6.1')).ctx),
    ).resolves.toBe(true);
  });
});
