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
});
