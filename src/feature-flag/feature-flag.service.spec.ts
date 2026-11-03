import { Test, TestingModule } from '@nestjs/testing';
import { FeatureFlagService } from './feature-flag.service';
import { PrismaService } from '../prisma/prisma.service';

describe('FeatureFlagService', () => {
  let service: FeatureFlagService;
  let prisma: {
    featureFlag: {
      findMany: jest.Mock;
      update: jest.Mock;
    };
  };

  beforeEach(async () => {
    prisma = {
      featureFlag: {
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn(),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FeatureFlagService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    service = module.get<FeatureFlagService>(FeatureFlagService);
  });

  describe('onModuleInit', () => {
    it('should refresh the cache on module init', async () => {
      const flags = [
        { key: 'feature-a', enabled: true },
        { key: 'feature-b', enabled: false },
      ];
      prisma.featureFlag.findMany.mockResolvedValue(flags);

      await service.onModuleInit();

      expect(prisma.featureFlag.findMany).toHaveBeenCalled();
      expect(service.isEnabled('feature-a')).toBe(true);
      expect(service.isEnabled('feature-b')).toBe(false);
    });
  });

  describe('getAll', () => {
    it('should return all feature flags ordered by category and key', async () => {
      const flags = [
        { key: 'a-flag', enabled: true, category: 'core' },
        { key: 'b-flag', enabled: false, category: 'ui' },
      ];
      prisma.featureFlag.findMany.mockResolvedValue(flags);

      const result = await service.getAll();

      expect(result).toEqual(flags);
      expect(prisma.featureFlag.findMany).toHaveBeenCalledWith({
        orderBy: [{ category: 'asc' }, { key: 'asc' }],
      });
    });

    it('should return empty array when no flags exist', async () => {
      prisma.featureFlag.findMany.mockResolvedValue([]);

      const result = await service.getAll();

      expect(result).toEqual([]);
    });
  });

  describe('update', () => {
    it('should update a flag in the database and cache', async () => {
      const updatedFlag = { key: 'feature-x', enabled: true, category: 'core' };
      prisma.featureFlag.update.mockResolvedValue(updatedFlag);

      const result = await service.update('feature-x', true);

      expect(result).toEqual(updatedFlag);
      expect(prisma.featureFlag.update).toHaveBeenCalledWith({
        where: { key: 'feature-x' },
        data: { enabled: true },
      });
      expect(service.isEnabled('feature-x')).toBe(true);
    });

    it('should update cache to false when disabling a flag', async () => {
      prisma.featureFlag.update.mockResolvedValue({
        key: 'feature-x',
        enabled: false,
      });

      await service.update('feature-x', false);

      expect(service.isEnabled('feature-x')).toBe(false);
    });

    it('should propagate database errors', async () => {
      prisma.featureFlag.update.mockRejectedValue(
        new Error('Record not found'),
      );

      await expect(service.update('nonexistent', true)).rejects.toThrow(
        'Record not found',
      );
    });
  });

  describe('isEnabled', () => {
    it('should return true for an enabled flag in cache', async () => {
      const flags = [{ key: 'enabled-flag', enabled: true }];
      prisma.featureFlag.findMany.mockResolvedValue(flags);
      await service.refreshCache();

      expect(service.isEnabled('enabled-flag')).toBe(true);
    });

    it('should return false for a disabled flag in cache', async () => {
      const flags = [{ key: 'disabled-flag', enabled: false }];
      prisma.featureFlag.findMany.mockResolvedValue(flags);
      await service.refreshCache();

      expect(service.isEnabled('disabled-flag')).toBe(false);
    });

    it('should return true (default) for unknown flags', () => {
      expect(service.isEnabled('unknown-flag')).toBe(true);
    });
  });

  describe('refreshCache', () => {
    it('should clear and repopulate the cache from database', async () => {
      // First populate cache
      prisma.featureFlag.findMany.mockResolvedValue([
        { key: 'old-flag', enabled: true },
      ]);
      await service.refreshCache();
      expect(service.isEnabled('old-flag')).toBe(true);

      // Now refresh with different data
      prisma.featureFlag.findMany.mockResolvedValue([
        { key: 'new-flag', enabled: false },
      ]);
      await service.refreshCache();

      // Old flag should default to true (not in cache)
      expect(service.isEnabled('old-flag')).toBe(true);
      expect(service.isEnabled('new-flag')).toBe(false);
    });

    it('should handle empty flags list', async () => {
      prisma.featureFlag.findMany.mockResolvedValue([]);

      await service.refreshCache();

      // All unknown flags default to true
      expect(service.isEnabled('any-flag')).toBe(true);
    });
  });

  describe('isExplicitlyEnabled', () => {
    it('is true only for a flag that exists and is on', async () => {
      prisma.featureFlag.findMany.mockResolvedValue([
        { key: 'payments', enabled: true },
        { key: 'gifting', enabled: false },
      ]);
      await service.refreshCache();

      expect(service.isExplicitlyEnabled('payments')).toBe(true);
      expect(service.isExplicitlyEnabled('gifting')).toBe(false);
      expect(service.isExplicitlyEnabled('missing')).toBe(false);
      expect(service.isEnabled('missing')).toBe(true);
    });

    it('follows update() immediately', async () => {
      prisma.featureFlag.update.mockResolvedValue({});
      await service.update('payments', true);
      expect(service.isExplicitlyEnabled('payments')).toBe(true);
      await service.update('payments', false);
      expect(service.isExplicitlyEnabled('payments')).toBe(false);
    });
  });

  describe('TTL refresh', () => {
    let now: number;
    let nowSpy: jest.SpyInstance<number, []>;
    const flush = () => new Promise((r) => setImmediate(r));

    beforeEach(async () => {
      now = 1_800_000_000_000;
      nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);
      prisma.featureFlag.findMany.mockResolvedValue([
        { key: 'rooms', enabled: true },
      ]);
      await service.refreshCache();
      prisma.featureFlag.findMany.mockClear();
    });
    afterEach(() => nowSpy.mockRestore());

    it('does not re-read within 30 s', () => {
      now += 29_999;
      service.isEnabled('rooms');
      service.isExplicitlyEnabled('rooms');
      expect(prisma.featureFlag.findMany).not.toHaveBeenCalled();
    });

    it('re-reads once after 30 s without blocking the read', async () => {
      now += 30_000;
      prisma.featureFlag.findMany.mockResolvedValue([
        { key: 'rooms', enabled: false },
      ]);
      expect(service.isEnabled('rooms')).toBe(true);
      expect(service.isExplicitlyEnabled('rooms')).toBe(true);
      expect(prisma.featureFlag.findMany).toHaveBeenCalledTimes(1);
      await flush();
      expect(service.isEnabled('rooms')).toBe(false);
      expect(prisma.featureFlag.findMany).toHaveBeenCalledTimes(1);
    });

    it('converges on a change made by another instance', async () => {
      now += 31_000;
      prisma.featureFlag.findMany.mockResolvedValue([
        { key: 'rooms', enabled: false },
        { key: 'payments', enabled: true },
      ]);
      service.isExplicitlyEnabled('payments');
      await flush();
      expect(service.isExplicitlyEnabled('payments')).toBe(true);
      expect(service.isEnabled('rooms')).toBe(false);
    });

    it('lets a later read retry after a failed refresh', async () => {
      const finallySpy = jest.spyOn(Promise.prototype, 'finally');
      try {
        now += 30_000;
        prisma.featureFlag.findMany.mockRejectedValueOnce(new Error('db blip'));
        expect(service.isEnabled('rooms')).toBe(true);
        const background = finallySpy.mock.results[0].value as Promise<void>;
        await background.catch(() => undefined);
      } finally {
        finallySpy.mockRestore();
      }
      prisma.featureFlag.findMany.mockResolvedValue([]);
      service.isEnabled('rooms');
      expect(prisma.featureFlag.findMany).toHaveBeenCalledTimes(2);
      expect(service.isEnabled('rooms')).toBe(true);
    });
  });
});
