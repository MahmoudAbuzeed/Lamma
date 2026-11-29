import { makePrisma } from '../../test/kit/mocks';
import {
  launchPerkKeys,
  seedLaunchPerks,
} from '../../prisma/seed-launch-perks';

describe('launch perks seed', () => {
  const saved = process.env.LAUNCH_PERKS;
  afterEach(() => {
    if (saved === undefined) delete process.env.LAUNCH_PERKS;
    else process.env.LAUNCH_PERKS = saved;
  });

  it('reads a comma list, trimmed and without repeats', () => {
    expect(launchPerkKeys(undefined)).toEqual([]);
    expect(launchPerkKeys('')).toEqual([]);
    expect(
      launchPerkKeys(' biggerRooms, creatorAnalytics ,biggerRooms,'),
    ).toEqual(['biggerRooms', 'creatorAnalytics']);
  });

  it('refuses a key that is not a capability', () => {
    expect(() => launchPerkKeys('biggerRooms,teleport')).toThrow(
      'LAUNCH_PERKS names unknown capabilities: teleport',
    );
  });

  it('creates each free-plan row once and never changes an existing one', async () => {
    const prisma = makePrisma();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    process.env.LAUNCH_PERKS = 'biggerRooms,creatorAnalytics';
    await seedLaunchPerks(prisma as never);
    expect(prisma.planCapability.upsert.mock.calls.map((c) => c[0])).toEqual([
      {
        where: {
          planSlug_capabilityKey: {
            planSlug: 'free',
            capabilityKey: 'biggerRooms',
          },
        },
        update: {},
        create: {
          planSlug: 'free',
          capabilityKey: 'biggerRooms',
          enabled: true,
        },
      },
      expect.objectContaining({
        update: {},
        create: {
          planSlug: 'free',
          capabilityKey: 'creatorAnalytics',
          enabled: true,
        },
      }),
    ]);
  });

  it('does nothing when no perk is named', async () => {
    const prisma = makePrisma();
    delete process.env.LAUNCH_PERKS;
    await seedLaunchPerks(prisma as never);
    expect(prisma.planCapability.upsert).not.toHaveBeenCalled();
  });
});
