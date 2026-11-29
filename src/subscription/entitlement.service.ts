import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Subscription, SubscriptionStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import {
  CAPABILITY_CATALOG,
  CAPABILITY_KEYS,
  CapabilityKey,
  LIMIT_CAPABILITY,
  PLANS,
  PlanConfig,
  getPlanBySlug,
} from './plans.config';

/** The fields of a subscription row that decide whether it grants paid access. */
export type PaidFields = Pick<Subscription, 'status' | 'currentPeriodEnd'> &
  Partial<Pick<Subscription, 'billingCycle' | 'passUntil'>>;

/**
 * Which plan a user is on and what it grants. Paid = ACTIVE, or CANCELLED /
 * PAST_DUE while the current period has not ended (grace), so a user who turns
 * off auto-renew is not shown upgrade prompts mid-period; or pass days still
 * running beside the subscription (`passUntil`). A renewing subscription stays
 * paid a little past its period end, until its renewal or expiry arrives; a
 * pass (`DAYS`) ends on its end. Admin overrides per plan/capability live in
 * PlanCapability and are cached like feature flags.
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

  /** Whether the row's own period grants access, leaving pass days aside. */
  static periodEntitlesPaid(sub: PaidFields | null): boolean {
    if (!sub) return false;
    const running = sub.currentPeriodEnd > new Date();
    if (sub.status === SubscriptionStatus.ACTIVE)
      return sub.billingCycle === 'DAYS' ? running : true;
    return (
      (sub.status === SubscriptionStatus.CANCELLED ||
        sub.status === SubscriptionStatus.PAST_DUE) &&
      running
    );
  }

  static subscriptionEntitlesPaid(sub: PaidFields | null): boolean {
    if (!sub) return false;
    return (
      EntitlementService.periodEntitlesPaid(sub) ||
      (!!sub.passUntil && sub.passUntil > new Date())
    );
  }

  /** When paid access ends as far as the row knows; null when it grants none. */
  static accessUntil(sub: PaidFields | null): Date | null {
    if (!sub || !EntitlementService.subscriptionEntitlesPaid(sub)) return null;
    const ends = [
      ...(EntitlementService.periodEntitlesPaid(sub)
        ? [sub.currentPeriodEnd]
        : []),
      ...(sub.passUntil && sub.passUntil > new Date() ? [sub.passUntil] : []),
    ];
    return new Date(Math.max(...ends.map((d) => d.getTime())));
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

  /**
   * A number that a capability lifts (`maxPlayers` by `biggerRooms`,
   * `maxVideoHeight` by `videoHd`). An admin override of the capability moves
   * the number with it: the plan takes the figure of the plan that has that
   * setting by default.
   */
  private numberFor<L extends keyof typeof LIMIT_CAPABILITY>(
    plan: PlanConfig,
    limit: L,
  ): PlanConfig['limits'][L] {
    const key = LIMIT_CAPABILITY[limit];
    const assigned = this.isAssigned(plan.slug, key);
    if (assigned === plan.limits[key]) return plan.limits[limit];
    const donor = PLANS.find((p) => p.limits[key] === assigned);
    return (donor ?? plan).limits[limit];
  }

  /**
   * What the free plan grants only because an admin switched it on: the perks
   * that are open to everyone for now and will belong to a paid plan.
   */
  launchPerks(): CapabilityKey[] {
    const free = PLANS[0];
    return CAPABILITY_KEYS.filter(
      (k) => !free.limits[k] && this.isGranted(free.slug, k),
    );
  }

  async limitsFor(userId: string) {
    const { plan, subscription } = await this.planOf(userId);
    const capabilities = Object.fromEntries(
      CAPABILITY_KEYS.map((k) => [k, this.isGranted(plan.slug, k)]),
    ) as Record<CapabilityKey, boolean>;
    return {
      planSlug: plan.slug,
      maxPlayers: this.numberFor(plan, 'maxPlayers'),
      aiDraftsPerDay: plan.limits.aiDraftsPerDay,
      maxVideoHeight: this.numberFor(plan, 'maxVideoHeight'),
      capabilities,
      launchPerks: plan.slug === PLANS[0].slug ? this.launchPerks() : [],
      subscription,
    };
  }

  effectivePlans() {
    return PLANS.map((p) => ({
      ...p,
      limits: {
        ...p.limits,
        maxPlayers: this.numberFor(p, 'maxPlayers'),
        maxVideoHeight: this.numberFor(p, 'maxVideoHeight'),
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
