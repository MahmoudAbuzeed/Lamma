import { makeFlags, makePrisma, PrismaMock } from '../../test/kit/mocks';
import { EntitlementService } from './entitlement.service';
import { CAPABILITY_KEYS } from './plans.config';

const DAY = 86_400_000;
const future = () => new Date(Date.now() + DAY);
const past = () => new Date(Date.now() - DAY);

describe('EntitlementService', () => {
  let prisma: PrismaMock;
  let flags: ReturnType<typeof makeFlags>;
  let svc: EntitlementService;

  const build = async (
    rows: Array<{
      planSlug: string;
      capabilityKey: string;
      enabled: boolean;
    }> = [],
    flagMap: Record<string, boolean> = {},
  ) => {
    prisma = makePrisma();
    prisma.planCapability.findMany.mockResolvedValue(rows);
    prisma.planCapability.upsert.mockImplementation(
      ({ create }: { create: unknown }) => Promise.resolve(create),
    );
    flags = makeFlags(flagMap);
    svc = new EntitlementService(prisma as any, flags as any);
    await svc.onModuleInit();
  };

  beforeEach(() => build());

  describe('subscriptionEntitlesPaid', () => {
    it.each([
      ['no subscription', null, false],
      ['ACTIVE', { status: 'ACTIVE', currentPeriodEnd: past() }, true],
      [
        'CANCELLED in period',
        { status: 'CANCELLED', currentPeriodEnd: future() },
        true,
      ],
      [
        'CANCELLED after period',
        { status: 'CANCELLED', currentPeriodEnd: past() },
        false,
      ],
      [
        'PAST_DUE in period',
        { status: 'PAST_DUE', currentPeriodEnd: future() },
        true,
      ],
      [
        'PAST_DUE after period',
        { status: 'PAST_DUE', currentPeriodEnd: past() },
        false,
      ],
      [
        'EXPIRED in period',
        { status: 'EXPIRED', currentPeriodEnd: future() },
        false,
      ],
      [
        'PAUSED in period',
        { status: 'PAUSED', currentPeriodEnd: future() },
        false,
      ],
    ])('%s → %p', (_label, sub, expected) => {
      expect(EntitlementService.subscriptionEntitlesPaid(sub as any)).toBe(
        expected,
      );
    });
  });

  describe('planOf / limitsFor', () => {
    it('is free without a paid subscription', async () => {
      prisma.subscription.findUnique.mockResolvedValue({
        planSlug: 'pro',
        status: 'EXPIRED',
        currentPeriodEnd: past(),
      });
      const { plan, subscription } = await svc.planOf('u1');
      expect(plan.slug).toBe('free');
      expect(subscription).toMatchObject({ status: 'EXPIRED' });
      const limits = await svc.limitsFor('u1');
      expect(limits).toMatchObject({
        planSlug: 'free',
        maxPlayers: 8,
        aiDraftsPerDay: 3,
        maxVideoHeight: 360,
      });
      expect(Object.values(limits.capabilities).every((v) => !v)).toBe(true);
    });

    it('is pro with every capability while paid', async () => {
      prisma.subscription.findUnique.mockResolvedValue({
        planSlug: 'pro',
        status: 'ACTIVE',
        currentPeriodEnd: future(),
      });
      const limits = await svc.limitsFor('u1');
      expect(limits).toMatchObject({
        planSlug: 'pro',
        maxPlayers: null,
        maxVideoHeight: 720,
      });
      expect(Object.keys(limits.capabilities).sort()).toEqual(
        [...CAPABILITY_KEYS].sort(),
      );
      expect(Object.values(limits.capabilities).every(Boolean)).toBe(true);
      await expect(svc.has('u1', 'biggerRooms')).resolves.toBe(true);
    });

    it('falls back to free for an unknown stored plan', async () => {
      prisma.subscription.findUnique.mockResolvedValue({
        planSlug: 'legacy-gold',
        status: 'ACTIVE',
        currentPeriodEnd: future(),
      });
      expect((await svc.planOf('u1')).plan.slug).toBe('free');
    });
  });

  describe('capabilities', () => {
    it('uses plan defaults when nothing is stored', () => {
      expect(svc.isAssigned('free', 'biggerRooms')).toBe(false);
      expect(svc.isAssigned('pro', 'biggerRooms')).toBe(true);
      expect(svc.isAssigned('nope', 'biggerRooms')).toBe(false);
    });

    it('applies stored overrides both ways', async () => {
      await build([
        { planSlug: 'free', capabilityKey: 'creatorAnalytics', enabled: true },
        { planSlug: 'pro', capabilityKey: 'videoHd', enabled: false },
      ]);
      expect(svc.isAssigned('free', 'creatorAnalytics')).toBe(true);
      expect(svc.isAssigned('pro', 'videoHd')).toBe(false);
    });

    it('a capability behind a feature flag is granted only while the flag is on', async () => {
      await build([], { video_rooms: false, ai_drafts: true });
      expect(svc.isGranted('pro', 'videoHd')).toBe(false);
      expect(svc.isGranted('pro', 'unlimitedAiDrafts')).toBe(true);
      expect(svc.isGranted('pro', 'biggerRooms')).toBe(true);
      expect(svc.isGranted('free', 'unlimitedAiDrafts')).toBe(false);
      expect(flags.isEnabled).toHaveBeenCalledWith('video_rooms');
    });

    it('effectivePlans folds granted capabilities into the limits', async () => {
      await build([], { video_rooms: false });
      const pro = svc.effectivePlans().find((p) => p.slug === 'pro')!;
      expect(pro.limits).toMatchObject({
        maxPlayers: null,
        videoHd: false,
        biggerRooms: true,
      });
    });

    it('setCapability stores the override and updates the cache at once', async () => {
      await svc.setCapability('free', 'creatorAnalytics', true);
      expect(prisma.planCapability.upsert).toHaveBeenCalledWith({
        where: {
          planSlug_capabilityKey: {
            planSlug: 'free',
            capabilityKey: 'creatorAnalytics',
          },
        },
        update: { enabled: true },
        create: {
          planSlug: 'free',
          capabilityKey: 'creatorAnalytics',
          enabled: true,
        },
      });
      expect(svc.matrix().matrix.free.creatorAnalytics).toBe(true);
    });

    it('setCapability rejects unknown keys and plans', async () => {
      await expect(
        svc.setCapability('free', 'teleport' as any, true),
      ).rejects.toThrow('Unknown capability');
      await expect(svc.setCapability('gold', 'videoHd', true)).rejects.toThrow(
        'Unknown plan',
      );
      expect(prisma.planCapability.upsert).not.toHaveBeenCalled();
    });

    it('matrix lists plans, the catalog and assignments ignoring flags', async () => {
      await build([], { video_rooms: false });
      const m = svc.matrix();
      expect(m.plans).toEqual([
        { slug: 'free', name: 'Free' },
        { slug: 'pro', name: 'Pro' },
      ]);
      expect(m.capabilities.map((c) => c.key)).toEqual(CAPABILITY_KEYS);
      expect(m.matrix.pro.videoHd).toBe(true);
      expect(m.matrix.free.videoHd).toBe(false);
    });
  });

  describe('cache refresh', () => {
    afterEach(() => jest.useRealTimers());

    it('reloads overrides in the background after 30 s', async () => {
      jest.useFakeTimers({ now: Date.now() });
      await build();
      expect(prisma.planCapability.findMany).toHaveBeenCalledTimes(1);
      svc.isAssigned('free', 'videoHd');
      expect(prisma.planCapability.findMany).toHaveBeenCalledTimes(1);
      prisma.planCapability.findMany.mockResolvedValue([
        { planSlug: 'free', capabilityKey: 'videoHd', enabled: true },
      ]);
      jest.advanceTimersByTime(30_001);
      expect(svc.isAssigned('free', 'videoHd')).toBe(false);
      expect(prisma.planCapability.findMany).toHaveBeenCalledTimes(2);
      await Promise.resolve();
      await Promise.resolve();
      expect(svc.isAssigned('free', 'videoHd')).toBe(true);
    });

    it('keeps serving the old cache when a reload fails', async () => {
      jest.useFakeTimers({ now: Date.now() });
      await build([
        { planSlug: 'free', capabilityKey: 'videoHd', enabled: true },
      ]);
      prisma.planCapability.findMany.mockRejectedValue(new Error('db down'));
      jest.advanceTimersByTime(30_001);
      svc.isAssigned('free', 'videoHd');
      await Promise.resolve();
      await Promise.resolve();
      expect(svc.isAssigned('free', 'videoHd')).toBe(true);
    });
  });
});
