import { makeConfig, makePrisma, makeRedis } from '../../test/kit/mocks';
import { PackLimitsService } from './pack-limits.service';
import { PACK_INFLIGHT_TTL_SEC, PACK_UNLIMITED_DAILY } from './pack.constants';

function setup(
  opts: { env?: Record<string, unknown>; unlimited?: boolean } = {},
) {
  const prisma = makePrisma();
  const redis = makeRedis();
  const kv = redis.store.kv;
  redis.client.decr = jest.fn((k: string) => {
    const n = Number(kv.get(k) ?? 0) - 1;
    kv.set(k, String(n));
    return Promise.resolve(n);
  });
  const entitlements = {
    limitsFor: jest.fn().mockResolvedValue({
      capabilities: { unlimitedAiDrafts: opts.unlimited ?? false },
    }),
  };
  const service = new PackLimitsService(
    prisma as any,
    redis as any,
    entitlements as any,
    makeConfig(opts.env ?? {}) as any,
  );
  return { service, prisma, redis, kv, entitlements };
}

const today = () => new Date().toISOString().slice(0, 10);

describe('PackLimitsService', () => {
  it('reads the global limit and TTL from config with defaults', () => {
    expect(setup().service.globalDailyLimit).toBe(200);
    expect(setup().service.ttlDays).toBe(7);
    const s = setup({
      env: { AI_PACK_DAILY_GLOBAL_LIMIT: '3', AI_PACK_TTL_DAYS: '2' },
    }).service;
    expect(s.globalDailyLimit).toBe(3);
    expect(s.ttlDays).toBe(2);
  });

  it('systemAuthorId looks the AI user up once and caches it', async () => {
    const { service, prisma } = setup();
    prisma.user.findUnique.mockResolvedValue({ id: 'ai' });
    expect(await service.systemAuthorId()).toBe('ai');
    expect(await service.systemAuthorId()).toBe('ai');
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.user.findUnique.mock.calls[0][0].where).toEqual({
      email: 'lamma-ai@system.invalid',
    });
  });

  it('systemAuthorId fails loudly when the seed is missing', async () => {
    const { service, prisma } = setup();
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(service.systemAuthorId()).rejects.toThrow(/run the seed/);
  });

  it('dayKey is the UTC date', () => {
    expect(PackLimitsService.dayKey(new Date('2026-03-05T23:30:00Z'))).toBe(
      '2026-03-05',
    );
  });

  describe('dailyLimit', () => {
    it('is unlimited for admins without asking the plan', async () => {
      const { service, entitlements } = setup();
      expect(
        await service.dailyLimit('u', { isAdmin: true, trustLevel: 0 }),
      ).toBe(Infinity);
      expect(entitlements.limitsFor).not.toHaveBeenCalled();
    });

    it('uses the plan cap when the plan has unlimited drafts', async () => {
      const { service } = setup({ unlimited: true });
      expect(
        await service.dailyLimit('u', { isAdmin: false, trustLevel: 0 }),
      ).toBe(PACK_UNLIMITED_DAILY);
    });

    it.each([
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 10],
      [7, 10],
    ])('trust level %i allows %i per day', async (trustLevel, limit) => {
      const { service } = setup();
      expect(
        await service.dailyLimit('u', { isAdmin: false, trustLevel }),
      ).toBe(limit);
    });
  });

  describe('user quota', () => {
    const user = { isAdmin: false, trustLevel: 1 };

    it('reserves up to the limit, sets a TTL once and gives back the overflow', async () => {
      const { service, redis, kv } = setup();
      const key = `quota:ai-pack:u1:${today()}`;
      expect(await service.reserveUserQuota('u1', user)).toBe(true);
      expect(await service.reserveUserQuota('u1', user)).toBe(true);
      expect(await service.reserveUserQuota('u1', user)).toBe(false);
      expect(kv.get(key)).toBe('2');
      expect(redis.client.expire).toHaveBeenCalledTimes(1);
      expect(redis.client.expire).toHaveBeenCalledWith(key, 36 * 3600);
    });

    it('refund decrements the day the quota was reserved on', async () => {
      const { service, kv } = setup();
      const at = new Date('2026-01-02T10:00:00Z');
      kv.set('quota:ai-pack:u1:2026-01-02', '2');
      await service.refundUserQuota('u1', at);
      expect(kv.get('quota:ai-pack:u1:2026-01-02')).toBe('1');
    });

    it('refund never leaves a negative counter behind', async () => {
      const { service, kv, redis } = setup();
      await service.refundUserQuota('u1', new Date('2026-01-02T00:00:00Z'));
      expect(redis.client.del).toHaveBeenCalledWith(
        'quota:ai-pack:u1:2026-01-02',
      );
      expect(kv.has('quota:ai-pack:u1:2026-01-02')).toBe(false);
    });
  });

  describe('in-flight lock', () => {
    it('is held by one request at a time with a TTL', async () => {
      const { service, redis } = setup();
      expect(await service.acquireInflight('u1')).toBe(true);
      expect(await service.acquireInflight('u1')).toBe(false);
      expect(redis.client.set).toHaveBeenCalledWith(
        'pack:inflight:u1',
        '1',
        'EX',
        PACK_INFLIGHT_TTL_SEC,
        'NX',
      );
      await service.releaseInflight('u1');
      expect(await service.acquireInflight('u1')).toBe(true);
    });
  });

  describe('global budget', () => {
    it('stops at the configured cap and gives slots back', async () => {
      const { service, kv } = setup({
        env: { AI_PACK_DAILY_GLOBAL_LIMIT: 2 },
      });
      const key = `quota:ai-pack:global:${today()}`;
      expect(await service.reserveGlobal()).toBe(true);
      expect(await service.reserveGlobal()).toBe(true);
      expect(await service.reserveGlobal()).toBe(false);
      expect(kv.get(key)).toBe('2');
      await service.releaseGlobal();
      expect(kv.get(key)).toBe('1');
      expect(await service.reserveGlobal()).toBe(true);
    });

    it('release on an empty counter deletes it', async () => {
      const { service, kv } = setup();
      await service.releaseGlobal();
      expect(kv.has(`quota:ai-pack:global:${today()}`)).toBe(false);
    });
  });
});
