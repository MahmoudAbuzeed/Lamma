import Redis from 'ioredis';
import { randomUUID } from 'crypto';
import { RedisThrottlerStorage } from '../../src/common/throttler-redis.storage';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('RedisThrottlerStorage (real Redis)', () => {
  let redis: Redis;
  let storage: RedisThrottlerStorage;
  const key = () => `int-${randomUUID()}`;

  beforeAll(() => {
    redis = new Redis(process.env.REDIS_URL!);
    storage = new RedisThrottlerStorage(redis);
  });
  afterAll(async () => {
    const keys = await redis.keys('throttle:*:int-*');
    if (keys.length) await redis.del(...keys);
    await redis.quit();
  });

  it('counts hits under throttle:<name>:<key> and sets the TTL on the first hit', async () => {
    const k = key();
    const first = await storage.increment(k, 5_000, 10, 5_000, 'short');
    expect(first).toEqual({
      totalHits: 1,
      timeToExpire: 5,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
    const pttl = await redis.pttl(`throttle:short:${k}`);
    expect(pttl).toBeGreaterThan(4_000);
    expect(pttl).toBeLessThanOrEqual(5_000);

    await wait(1_100);
    const second = await storage.increment(k, 5_000, 10, 5_000, 'short');
    expect(second.totalHits).toBe(2);
    // The window is fixed from the first hit; later hits do not extend it.
    expect(second.timeToExpire).toBe(4);
    expect(await redis.get(`throttle:short:${k}`)).toBe('2');
  });

  it('keeps throttler names and keys apart', async () => {
    const k = key();
    await storage.increment(k, 5_000, 10, 5_000, 'short');
    await storage.increment(k, 5_000, 10, 5_000, 'short');
    const other = await storage.increment(k, 5_000, 10, 5_000, 'long');
    const otherKey = await storage.increment(key(), 5_000, 10, 5_000, 'short');
    expect(other.totalHits).toBe(1);
    expect(otherKey.totalHits).toBe(1);
  });

  it('does not block at the limit, blocks on the first hit past it', async () => {
    const k = key();
    for (let i = 1; i <= 3; i++) {
      const r = await storage.increment(k, 10_000, 3, 2_000, 'short');
      expect(r.isBlocked).toBe(false);
    }
    expect(await redis.exists(`throttle:short:${k}:block`)).toBe(0);
    const over = await storage.increment(k, 10_000, 3, 2_000, 'short');
    expect(over).toMatchObject({
      totalHits: 4,
      isBlocked: true,
      timeToBlockExpire: 2,
    });
    const blockTtl = await redis.pttl(`throttle:short:${k}:block`);
    expect(blockTtl).toBeGreaterThan(1_500);
    expect(blockTtl).toBeLessThanOrEqual(2_000);
  });

  it('holds the block for blockDuration even after the hit window resets', async () => {
    const k = key();
    // 500 ms hit window, 2 s block: the window lapses long before the block.
    await storage.increment(k, 500, 1, 2_000, 'short');
    const blocked = await storage.increment(k, 500, 1, 2_000, 'short');
    expect(blocked.isBlocked).toBe(true);

    await wait(700);
    expect(await redis.exists(`throttle:short:${k}`)).toBe(0);
    const stillBlocked = await storage.increment(k, 500, 1, 2_000, 'short');
    expect(stillBlocked.totalHits).toBe(1);
    expect(stillBlocked.isBlocked).toBe(true);
    expect(stillBlocked.timeToBlockExpire).toBeGreaterThan(0);
    expect(stillBlocked.timeToBlockExpire).toBeLessThanOrEqual(2);

    // A blocked hit does not restart the block window.
    const blockTtl = await redis.pttl(`throttle:short:${k}:block`);
    expect(blockTtl).toBeLessThan(1_400);

    await wait(blockTtl + 100);
    const free = await storage.increment(k, 500, 1, 2_000, 'short');
    expect(free.isBlocked).toBe(false);
    expect(free.timeToBlockExpire).toBe(0);
  });

  it('never blocks when blockDuration is 0', async () => {
    const k = key();
    await storage.increment(k, 5_000, 1, 0, 'short');
    const over = await storage.increment(k, 5_000, 1, 0, 'short');
    expect(over).toMatchObject({ totalHits: 2, isBlocked: false });
    expect(await redis.exists(`throttle:short:${k}:block`)).toBe(0);
  });

  it('counts concurrent hits atomically', async () => {
    const k = key();
    const results = await Promise.all(
      Array.from({ length: 25 }, () =>
        storage.increment(k, 5_000, 10, 5_000, 'short'),
      ),
    );
    const totals = results.map((r) => r.totalHits).sort((a, b) => a - b);
    expect(totals).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(results.filter((r) => r.isBlocked)).toHaveLength(15);
  });
});
