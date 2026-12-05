import Redis from 'ioredis';
import { randomInt } from 'crypto';
import { PhoneCodeStore } from '../../src/auth/phone-code.store';

describe('PhoneCodeStore (real Redis)', () => {
  let redis: Redis;
  const used: string[] = [];

  const phone = () => {
    const number = `+2010${randomInt(10_000_000, 100_000_000)}`;
    used.push(number);
    return number;
  };
  const ip = () =>
    `198.51.${randomInt(0, 256)}.${randomInt(0, 256)}-${randomInt(1e9)}`;
  const store = (env: Record<string, unknown> = {}) =>
    new PhoneCodeStore(
      { client: redis } as any,
      {
        get: (key: string, fallback?: unknown) => env[key] ?? fallback,
      } as any,
    );

  beforeAll(() => {
    redis = new Redis(process.env.REDIS_URL!);
  });
  beforeEach(async () => {
    await redis.del(PhoneCodeStore.globalKey());
  });
  afterAll(async () => {
    const keys = [
      ...used.flatMap((number) => Object.values(PhoneCodeStore.keys(number))),
      ...(await redis.keys('auth:phone:ip:*')),
      ...(await redis.keys('auth:pow:used:int-*')),
      PhoneCodeStore.globalKey(),
    ];
    if (keys.length) await redis.del(...keys);
    await redis.quit();
  });

  describe('check', () => {
    it('accepts the right code once', async () => {
      const s = store();
      const number = phone();
      await s.put(number, '482913');
      expect(await s.check(number, '482913')).toEqual({ result: 'ok' });
      expect(await s.check(number, '482913')).toEqual({ result: 'invalid' });
    });

    it('lets only one of two parallel requests with the right code win', async () => {
      const s = store();
      const number = phone();
      await s.put(number, '482913');
      const results = await Promise.all(
        Array.from({ length: 8 }, () => s.check(number, '482913')),
      );
      expect(results.filter((r) => r.result === 'ok')).toHaveLength(1);
      expect(results.filter((r) => r.result === 'invalid')).toHaveLength(7);
    });

    it('does not accept a code sent to another number', async () => {
      const s = store();
      const a = phone();
      const b = phone();
      await s.put(a, '482913');
      expect(await s.check(b, '482913')).toEqual({ result: 'invalid' });
      expect(await s.check(a, '482913')).toEqual({ result: 'ok' });
    });

    it('replaces an earlier code with the newer one', async () => {
      const s = store();
      const number = phone();
      await s.put(number, '111111');
      await s.put(number, '222222');
      expect(await s.check(number, '111111')).toEqual({ result: 'invalid' });
      expect(await s.check(number, '222222')).toEqual({ result: 'ok' });
    });

    it('holds the code for ten minutes', async () => {
      const s = store();
      const number = phone();
      await s.put(number, '482913');
      const ttl = await redis.ttl(PhoneCodeStore.keys(number).code);
      expect(ttl).toBeGreaterThan(590);
      expect(ttl).toBeLessThanOrEqual(600);
    });

    it('locks the number for fifteen minutes on the fifth wrong code and drops the code', async () => {
      const s = store();
      const number = phone();
      const k = PhoneCodeStore.keys(number);
      await s.put(number, '482913');

      for (let i = 0; i < 5; i++) {
        expect(await s.check(number, '000000')).toEqual({ result: 'invalid' });
      }
      const locked = await s.check(number, '482913');
      expect(locked.result).toBe('locked');
      expect((locked as { seconds: number }).seconds).toBeGreaterThan(890);
      expect(await s.lockedForSeconds(number)).toBeGreaterThan(890);
      expect(await redis.exists(k.code)).toBe(0);
      expect(await redis.exists(k.fails)).toBe(0);
    });

    it('still accepts the right code after four wrong ones, and forgets them', async () => {
      const s = store();
      const number = phone();
      const k = PhoneCodeStore.keys(number);
      await s.put(number, '482913');
      for (let i = 0; i < 4; i++) await s.check(number, '000000');
      expect(await redis.get(k.fails)).toBe('4');
      expect(await redis.ttl(k.fails)).toBeGreaterThan(890);

      expect(await s.check(number, '482913')).toEqual({ result: 'ok' });
      expect(await redis.exists(k.fails)).toBe(0);
      expect(await s.lockedForSeconds(number)).toBe(0);
    });

    it('keeps counting wrong codes across a new code', async () => {
      const s = store();
      const number = phone();
      await s.put(number, '111111');
      for (let i = 0; i < 3; i++) await s.check(number, '000000');
      await s.put(number, '222222');
      await s.check(number, '000000');
      await s.check(number, '000000');
      expect((await s.check(number, '222222')).result).toBe('locked');
    });

    // Anyone can call verify for any number: one that asked for no code must
    // not be lockable.
    it('never counts against a number with no code pending', async () => {
      const s = store();
      const number = phone();
      for (let i = 0; i < 12; i++) {
        expect(await s.check(number, '000000')).toEqual({ result: 'invalid' });
      }
      expect(await redis.exists(PhoneCodeStore.keys(number).fails)).toBe(0);
      expect(await s.lockedForSeconds(number)).toBe(0);
    });

    it('is free again when the lock runs out', async () => {
      const s = store();
      const number = phone();
      await s.put(number, '482913');
      for (let i = 0; i < 5; i++) await s.check(number, '000000');
      await redis.del(PhoneCodeStore.keys(number).lock);

      await s.put(number, '654321');
      expect(await s.check(number, '654321')).toEqual({ result: 'ok' });
    });
  });

  describe('reserve', () => {
    it('makes a number wait a minute between codes', async () => {
      const s = store();
      const number = phone();
      const from = ip();
      expect(await s.reserve(number, from)).toEqual({ ok: true });

      const again = await s.reserve(number, from);
      expect(again).toMatchObject({ ok: false, reason: 'cooldown' });
      const seconds = (again as { seconds: number }).seconds;
      expect(seconds).toBeGreaterThan(55);
      expect(seconds).toBeLessThanOrEqual(60);
    });

    it('gives a number five codes in 24 hours', async () => {
      const s = store();
      const number = phone();
      const k = PhoneCodeStore.keys(number);
      for (let i = 0; i < 5; i++) {
        expect(await s.reserve(number, ip())).toEqual({ ok: true });
        await redis.del(k.cooldown);
      }
      expect(await s.reserve(number, ip())).toEqual({
        ok: false,
        reason: 'number',
      });
      expect(await redis.get(k.sent)).toBe('5');
      const ttl = await redis.ttl(k.sent);
      expect(ttl).toBeGreaterThan(86_000);
      expect(ttl).toBeLessThanOrEqual(86_400);
    });

    it('caps what one address may send, whatever the numbers', async () => {
      const s = store({ PHONE_CODE_MAX_PER_IP_24H: 3 });
      const from = ip();
      for (let i = 0; i < 3; i++) {
        expect(await s.reserve(phone(), from)).toEqual({ ok: true });
      }
      expect(await s.reserve(phone(), from)).toEqual({
        ok: false,
        reason: 'ip',
      });
      expect(await s.reserve(phone(), ip())).toEqual({ ok: true });
    });

    it('stops at the ceiling for the day', async () => {
      const s = store({ PHONE_CODE_DAILY_GLOBAL_LIMIT: 2 });
      expect(await s.reserve(phone(), ip())).toEqual({ ok: true });
      expect(await s.reserve(phone(), ip())).toEqual({ ok: true });
      expect(await s.reserve(phone(), ip())).toEqual({
        ok: false,
        reason: 'global',
      });
      const ttl = await redis.ttl(PhoneCodeStore.globalKey());
      expect(ttl).toBeGreaterThan(129_000);
    });

    it('sends nothing when the ceiling is zero', async () => {
      const s = store({ PHONE_CODE_DAILY_GLOBAL_LIMIT: 0 });
      expect(await s.reserve(phone(), ip())).toEqual({
        ok: false,
        reason: 'global',
      });
    });

    it('counts nothing for a request it refuses', async () => {
      const s = store({ PHONE_CODE_DAILY_GLOBAL_LIMIT: 1 });
      await s.reserve(phone(), ip());

      const number = phone();
      const from = ip();
      expect(await s.reserve(number, from)).toMatchObject({ ok: false });
      const k = PhoneCodeStore.keys(number);
      expect(await redis.exists(k.cooldown)).toBe(0);
      expect(await redis.exists(k.sent)).toBe(0);
      expect(await redis.exists(PhoneCodeStore.ipKey(from))).toBe(0);
      expect(await redis.get(PhoneCodeStore.globalKey())).toBe('1');
    });
  });

  describe('release', () => {
    it('gives the send back everywhere and lets the number ask again at once', async () => {
      const s = store();
      const number = phone();
      const from = ip();
      const k = PhoneCodeStore.keys(number);
      await s.reserve(number, from);
      await s.put(number, '482913');

      await s.release(number, from);

      expect(await redis.exists(k.code)).toBe(0);
      expect(await redis.exists(k.cooldown)).toBe(0);
      expect(await redis.get(k.sent)).toBe('0');
      expect(await redis.get(PhoneCodeStore.ipKey(from))).toBe('0');
      expect(await redis.get(PhoneCodeStore.globalKey())).toBe('0');
      expect(await s.reserve(number, from)).toEqual({ ok: true });
    });

    it('never takes a counter below zero', async () => {
      const s = store();
      const number = phone();
      const from = ip();
      await s.release(number, from);
      await s.release(number, from);
      expect(await redis.exists(PhoneCodeStore.keys(number).sent)).toBe(0);
      expect(await redis.exists(PhoneCodeStore.globalKey())).toBe(0);
    });
  });

  it('lets a proof-of-work challenge be claimed once, for three minutes', async () => {
    const s = store();
    const id = `int-${randomInt(1e9)}`;
    expect(await s.claimPow(id)).toBe(true);
    expect(await s.claimPow(id)).toBe(false);
    const ttl = await redis.ttl(`auth:pow:used:${id}`);
    expect(ttl).toBeGreaterThan(170);
    expect(ttl).toBeLessThanOrEqual(180);
  });
});
