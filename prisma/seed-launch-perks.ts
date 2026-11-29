/**
 * Perks open to everyone while nothing is sold: one `free` × capability row
 * per key named in LAUNCH_PERKS (comma separated). A row is created once and
 * never updated, so a perk an admin later turns off stays off across re-seeds.
 * Unset in tests and by default locally, where the free plan keeps its limits.
 */
import { PrismaClient } from '@prisma/client';
import {
  CAPABILITY_KEYS,
  CapabilityKey,
  PLANS,
} from '../src/subscription/plans.config';

export function launchPerkKeys(raw: string | undefined): CapabilityKey[] {
  const asked = (raw ?? '')
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
  const unknown = asked.filter(
    (k) => !CAPABILITY_KEYS.includes(k as CapabilityKey),
  );
  if (unknown.length)
    throw new Error(
      `LAUNCH_PERKS names unknown capabilities: ${unknown.join(', ')} (known: ${CAPABILITY_KEYS.join(', ')})`,
    );
  return [...new Set(asked)] as CapabilityKey[];
}

export async function seedLaunchPerks(prisma: PrismaClient): Promise<void> {
  const keys = launchPerkKeys(process.env.LAUNCH_PERKS);
  const planSlug = PLANS[0].slug;
  for (const capabilityKey of keys) {
    await prisma.planCapability.upsert({
      where: { planSlug_capabilityKey: { planSlug, capabilityKey } },
      update: {},
      create: { planSlug, capabilityKey, enabled: true },
    });
  }
  if (keys.length) console.log(`Seeded launch perks: ${keys.join(', ')}`);
}
