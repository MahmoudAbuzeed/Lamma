import { PhoneCodeStore } from './phone-code.store';
import { makeConfig, makeRedis } from '../../test/kit/mocks';

// What the scripts do is checked against a real Redis in
// test/integration/phone-code-store.int-spec.ts; this covers what is sent to
// them and how their answers are read.
describe('PhoneCodeStore', () => {
  const PHONE = '+201001234567';
  const DIGITS = '201001234567';

  const make = (env: Record<string, unknown> = {}) => {
    const redis = makeRedis();
    const evalMock = jest.fn();
    redis.client.eval = evalMock;
    const store = new PhoneCodeStore(redis as any, makeConfig(env) as any);
    return { store, redis, evalMock };
  };

  it('never puts the number, or the code, into Redis', async () => {
    const { store, redis, evalMock } = make();
    evalMock.mockResolvedValue(['ok', 0]);

    await store.put(PHONE, '482913');
    await store.reserve(PHONE, '203.0.113.7');
    await store.check(PHONE, '482913');
    await store.release(PHONE, '203.0.113.7');
    await store.lockedForSeconds(PHONE);

    const written = JSON.stringify([
      redis.client.set.mock.calls,
      redis.client.ttl.mock.calls,
      evalMock.mock.calls.map(([, , ...rest]) => rest),
    ]);
    expect(written).not.toContain(DIGITS);
    expect(written).not.toContain('482913');
    expect(written).not.toContain('203.0.113.7');
  });

  it('keys everything about a number by one hash of it', () => {
    const k = PhoneCodeStore.keys(PHONE);
    const hash = k.code.replace('auth:phone:code:', '');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(k).toEqual({
      code: `auth:phone:code:${hash}`,
      fails: `auth:phone:fails:${hash}`,
      lock: `auth:phone:lock:${hash}`,
      cooldown: `auth:phone:cooldown:${hash}`,
      sent: `auth:phone:sent:${hash}`,
    });
    expect(PhoneCodeStore.keys('+201001234568').code).not.toBe(k.code);
  });

  it('counts the day in UTC', () => {
    expect(PhoneCodeStore.globalKey(new Date('2026-12-05T23:59:59Z'))).toBe(
      'quota:phone-code:global:2026-12-05',
    );
  });

  it('holds the code for ten minutes', async () => {
    const { store, redis } = make();
    await store.put(PHONE, '482913');
    const [key, value, mode, seconds] = redis.client.set.mock.calls[0];
    expect(key).toBe(PhoneCodeStore.keys(PHONE).code);
    expect(value).toMatch(/^[0-9a-f]{64}$/);
    expect([mode, seconds]).toEqual(['EX', 600]);
  });

  describe('reserve', () => {
    it('sends the limits to the script: 60 s, 5 a number, the address and day caps', async () => {
      const { store, evalMock } = make({
        PHONE_CODE_MAX_PER_IP_24H: 7,
        PHONE_CODE_DAILY_GLOBAL_LIMIT: 90,
      });
      evalMock.mockResolvedValue(['ok', 0]);
      await expect(store.reserve(PHONE, '203.0.113.7')).resolves.toEqual({
        ok: true,
      });

      const [, keyCount, ...rest] = evalMock.mock.calls[0];
      const k = PhoneCodeStore.keys(PHONE);
      expect(keyCount).toBe(4);
      expect(rest.slice(0, 4)).toEqual([
        k.cooldown,
        k.sent,
        PhoneCodeStore.ipKey('203.0.113.7'),
        PhoneCodeStore.globalKey(),
      ]);
      expect(rest.slice(4)).toEqual(['60', '5', '7', '90', '86400', '129600']);
    });

    it('defaults to 30 an address and 500 a day', async () => {
      const { store, evalMock } = make();
      evalMock.mockResolvedValue(['ok', 0]);
      await store.reserve(PHONE, undefined);
      const args = evalMock.mock.calls[0].slice(6);
      expect(args.slice(2, 4)).toEqual(['30', '500']);
    });

    it('says how long is left of the wait', async () => {
      const { store, evalMock } = make();
      evalMock.mockResolvedValue(['cooldown', 42]);
      await expect(store.reserve(PHONE, '203.0.113.7')).resolves.toEqual({
        ok: false,
        reason: 'cooldown',
        seconds: 42,
      });
    });

    it.each(['number', 'ip', 'global'] as const)(
      'names the %s cap when it refuses',
      async (reason) => {
        const { store, evalMock } = make();
        evalMock.mockResolvedValue([reason, 0]);
        await expect(store.reserve(PHONE, '203.0.113.7')).resolves.toEqual({
          ok: false,
          reason,
        });
      },
    );
  });

  describe('check', () => {
    it('sends the digest with five attempts and a fifteen minute lock', async () => {
      const { store, evalMock } = make();
      evalMock.mockResolvedValue(['ok', 0]);
      await expect(store.check(PHONE, '482913')).resolves.toEqual({
        result: 'ok',
      });

      const [, keyCount, ...rest] = evalMock.mock.calls[0];
      const k = PhoneCodeStore.keys(PHONE);
      expect(keyCount).toBe(3);
      expect(rest.slice(0, 3)).toEqual([k.code, k.fails, k.lock]);
      expect(rest[3]).toMatch(/^[0-9a-f]{64}$/);
      expect(rest.slice(4)).toEqual(['5', '900']);
    });

    it('reads a wrong code and a lock', async () => {
      const { store, evalMock } = make();
      evalMock.mockResolvedValueOnce(['invalid', 0]);
      await expect(store.check(PHONE, '000000')).resolves.toEqual({
        result: 'invalid',
      });
      evalMock.mockResolvedValueOnce(['locked', 871]);
      await expect(store.check(PHONE, '000000')).resolves.toEqual({
        result: 'locked',
        seconds: 871,
      });
    });

    it('binds the digest to the number', async () => {
      const { store, evalMock } = make();
      evalMock.mockResolvedValue(['invalid', 0]);
      await store.check(PHONE, '482913');
      await store.check('+201001234568', '482913');
      expect(evalMock.mock.calls[0][5]).not.toBe(evalMock.mock.calls[1][5]);
    });
  });

  it('gives a send back to all three counters and drops the code and the wait', async () => {
    const { store, evalMock } = make();
    evalMock.mockResolvedValue(1);
    await store.release(PHONE, '203.0.113.7');
    const [, keyCount, ...keys] = evalMock.mock.calls[0];
    const k = PhoneCodeStore.keys(PHONE);
    expect(keyCount).toBe(5);
    expect(keys).toEqual([
      k.code,
      k.cooldown,
      k.sent,
      PhoneCodeStore.ipKey('203.0.113.7'),
      PhoneCodeStore.globalKey(),
    ]);
  });

  it('reports no lock as zero seconds', async () => {
    const { store, redis } = make();
    redis.client.ttl.mockResolvedValueOnce(-2);
    await expect(store.lockedForSeconds(PHONE)).resolves.toBe(0);
    redis.client.ttl.mockResolvedValueOnce(640);
    await expect(store.lockedForSeconds(PHONE)).resolves.toBe(640);
  });

  it('lets a solved proof-of-work challenge be claimed once', async () => {
    const { store, redis } = make();
    await expect(store.claimPow('sig-1')).resolves.toBe(true);
    await expect(store.claimPow('sig-1')).resolves.toBe(false);
    await expect(store.claimPow('sig-2')).resolves.toBe(true);
    expect(redis.client.set.mock.calls[0]).toEqual([
      'auth:pow:used:sig-1',
      '1',
      'EX',
      180,
      'NX',
    ]);
  });
});
