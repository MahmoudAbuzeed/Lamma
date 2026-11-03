import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Subscription, SubscriptionStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import {
  CAPABILITY_CATALOG,
  CAPABILITY_KEYS,
  CapabilityKey,
  PLANS,
  PlanConfig,
  getPlanBySlug,
} from './plans.config';

/**
 * Which plan a user is on and what it grants. Paid = ACTIVE, or CANCELLED /
 * PAST_DUE while the current period has not ended (grace), so a user who turns
 * off auto-renew is not shown upgrade prompts mid-period. Admin overrides per
 * plan/capability live in PlanCapability and are cached like feature flags.
 */
@Injectable()
export class EntitlementService implements OnModuleInit {
  private readonly logger = new Logger(EntitlementService.name);
  private cache = new Map<string, boolean>();
  private lastLoadedAt = 0;
  private static readonly TTL_MS = 30_000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
  ) {}

  async onModuleInit() {
    await this.refresh();
  }

  async refresh() {
    const rows = await this.prisma.planCapability.findMany();
    this.cache = new Map(
      rows.map((r) => [`${r.planSlug}:${r.capabilityKey}`, r.enabled]),
    );
    this.lastLoadedAt = Date.now();
  }

  private maybeRefresh() {
    if (Date.now() - this.lastLoadedAt > EntitlementService.TTL_MS) {
      this.lastLoadedAt = Date.now();
      void this.refresh().catch((err: Error) => this.logger.warn(err.message));
    }
  }

  static subscriptionEntitlesPaid(
    sub: Pick<Subscription, 'status' | 'currentPeriodEnd'> | null,
  ): boolean {
    if (!sub) return false;
    if (sub.status === SubscriptionStatus.ACTIVE) return true;
    if (
      (sub.status === SubscriptionStatus.CANCELLED ||
        sub.status === SubscriptionStatus.PAST_DUE) &&
      sub.currentPeriodEnd > new Date()
    )
      return true;
    return false;
  }

  async planOf(
    userId: string,
  ): Promise<{ plan: PlanConfig; subscription: Subscription | null }> {
    const sub = await this.prisma.subscription.findUnique({
      where: { userId },
    });
    const paid = EntitlementService.subscriptionEntitlesPaid(sub);
    const plan =
      (paid && sub ? getPlanBySlug(sub.planSlug) : undefined) ?? PLANS[0];
    return { plan, subscription: sub };
  }

  isAssigned(planSlug: string, key: CapabilityKey): boolean {
    this.maybeRefresh();
    const stored = this.cache.get(`${planSlug}:${key}`);
    if (stored !== undefined) return stored;
    return Boolean(getPlanBySlug(planSlug)?.limits[key]);
  }

  isGranted(planSlug: string, key: CapabilityKey): boolean {
    if (!this.isAssigned(planSlug, key)) return false;
    const def = CAPABILITY_CATALOG.find((c) => c.key === key);
    return def?.featureFlagKey
      ? this.flags.isEnabled(def.featureFlagKey)
      : true;
  }

  async has(userId: string, key: CapabilityKey): Promise<boolean> {
    const { plan } = await this.planOf(userId);
    return this.isGranted(plan.slug, key);
  }

  async limitsFor(userId: string) {
    const { plan, subscription } = await this.planOf(userId);
    const capabilities = Object.fromEntries(
      CAPABILITY_KEYS.map((k) => [k, this.isGranted(plan.slug, k)]),
    ) as Record<CapabilityKey, boolean>;
    return {
      planSlug: plan.slug,
      maxPlayers: plan.limits.maxPlayers,
      aiDraftsPerDay: plan.limits.aiDraftsPerDay,
      maxVideoHeight: plan.limits.maxVideoHeight,
      capabilities,
      subscription,
    };
  }

  effectivePlans() {
    return PLANS.map((p) => ({
      ...p,
      limits: {
        ...p.limits,
        ...Object.fromEntries(
          CAPABILITY_KEYS.map((k) => [k, this.isGranted(p.slug, k)]),
        ),
      },
    }));
  }

  async setCapability(planSlug: string, key: CapabilityKey, enabled: boolean) {
    if (!CAPABILITY_KEYS.includes(key))
      throw new Error(`Unknown capability ${key}`);
    if (!getPlanBySlug(planSlug)) throw new Error(`Unknown plan ${planSlug}`);
    const row = await this.prisma.planCapability.upsert({
      where: { planSlug_capabilityKey: { planSlug, capabilityKey: key } },
      update: { enabled },
      create: { planSlug, capabilityKey: key, enabled },
    });
    this.cache.set(`${planSlug}:${key}`, enabled);
    return row;
  }

  matrix() {
    return {
      plans: PLANS.map((p) => ({ slug: p.slug, name: p.name })),
      capabilities: CAPABILITY_CATALOG,
      matrix: Object.fromEntries(
        PLANS.map((p) => [
          p.slug,
          Object.fromEntries(
            CAPABILITY_KEYS.map((k) => [k, this.isAssigned(p.slug, k)]),
          ),
        ]),
      ),
    };
  }
}
