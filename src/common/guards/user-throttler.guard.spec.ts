import { ExecutionContext, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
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

async function makeGuard(limit = 2) {
  const storage = memoryStorage();
  const guard = new UserThrottlerGuard(
    { throttlers: [{ name: 'short', ttl: 1000, limit }] },
    storage,
    new Reflector(),
  );
  await guard.onModuleInit();
  return { guard, storage };
}

const tracker = (guard: UserThrottlerGuard, req: object) =>
  (guard as unknown as { getTracker(r: object): Promise<string> }).getTracker(
    req,
  );

describe('UserThrottlerGuard', () => {
  it('tracks a signed-in request by user id', async () => {
    const { guard } = await makeGuard();
    await expect(
      tracker(guard, { user: { id: 'u1' }, ip: '1.1.1.1' }),
    ).resolves.toBe('u1');
  });

  it('falls back to req.ip, then the socket address, then unknown', async () => {
    const { guard } = await makeGuard();
    await expect(tracker(guard, { ip: '1.1.1.1', socket: {} })).resolves.toBe(
      '1.1.1.1',
    );
    await expect(
      tracker(guard, { socket: { remoteAddress: '2.2.2.2' } }),
    ).resolves.toBe('2.2.2.2');
    await expect(tracker(guard, { socket: {} })).resolves.toBe('unknown');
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
});
