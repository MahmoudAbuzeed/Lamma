import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import {
  BillingCycle,
  PaymentProvider as PaymentProviderEnum,
  Prisma,
  Subscription,
  SubscriptionStatus,
} from '@prisma/client';
import { PrismaService, CRON_LOCK } from '../prisma/prisma.service';
import { pageWindow } from '../common/pagination';
import type { PaymentEventsQuery } from './dto/subscription.dto';
import { AuditService } from '../audit/audit.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { OCCASION_FLAG } from '../occasion/occasion';
import { RealtimeService } from '../realtime/realtime.service';
import { PaymentProviderRegistry } from './providers/payment-provider.registry';
import { NormalizedSubscriptionEvent } from './providers/payment-provider.interface';
import { EntitlementService } from './entitlement.service';
import {
  RevenueCatClient,
  StoreSubscription,
} from './providers/revenuecat.client';
import {
  DAY_PASSES,
  PRICE_CURRENCY,
  PaymentProviderId,
  getByProviderProductId,
  getDayPassBySlug,
  KITS,
  getKitBySlug,
  getPlanBySlug,
  storesOf,
} from './plans.config';
import { coded, toLocale } from '../i18n';

const DAY_MS = 24 * 3600 * 1000;

/** What a store subscription writes on its owner's row. */
interface StoreSubscriptionData {
  planSlug: string;
  status: SubscriptionStatus;
  provider: PaymentProviderEnum;
  providerSubscriptionId: string;
  providerCustomerId?: string | null;
  providerOrderId?: string | null;
  billingCycle: BillingCycle;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  cancelledAt: Date | null;
}

@Injectable()
export class SubscriptionService {
  private readonly logger = new Logger(SubscriptionService.name);
  private readonly linkBase: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: PaymentProviderRegistry,
    private readonly entitlements: EntitlementService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
    private readonly config: ConfigService,
    private readonly revenueCat: RevenueCatClient,
    private readonly flags: FeatureFlagService,
  ) {
    this.linkBase = (
      config.get<string>('APP_LINK_BASE') || 'https://app.example.com'
    ).replace(/\/$/, '');
  }

  private periodEnd(billing: 'monthly' | 'annual', from = new Date()): Date {
    const d = new Date(from);
    if (billing === 'annual') d.setUTCFullYear(d.getUTCFullYear() + 1);
    else d.setUTCMonth(d.getUTCMonth() + 1);
    return d;
  }

  private readonly env = (key: string) => this.config.get<string>(key);

  async me(userId: string) {
    const limits = await this.entitlements.limitsFor(userId);
    const sub = limits.subscription;
    const account = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { paymentsPreview: true },
    });
    return {
      planSlug: limits.planSlug,
      capabilities: limits.capabilities,
      maxPlayers: limits.maxPlayers,
      aiDraftsPerDay: limits.aiDraftsPerDay,
      maxVideoHeight: limits.maxVideoHeight,
      launchPerks: limits.launchPerks,
      subscription: sub
        ? {
            planSlug: sub.planSlug,
            status: sub.status,
            provider: sub.provider,
            billingCycle: sub.billingCycle,
            currentPeriodEnd: sub.currentPeriodEnd,
            cancelledAt: sub.cancelledAt,
            passUntil: sub.passUntil,
            paidAccess: EntitlementService.subscriptionEntitlesPaid(sub),
            accessUntil: EntitlementService.accessUntil(sub),
          }
        : null,
      providers: this.registry.providersFor(account?.paymentsPreview === true),
    };
  }

  plans(locale?: unknown) {
    const en = toLocale(locale) === 'en';
    return {
      currency: PRICE_CURRENCY,
      plans: this.entitlements.effectivePlans().map((p) => ({
        ...p,
        name: en ? p.name : p.nameAr,
        nameEn: p.name,
        description: en ? p.description : p.descriptionAr,
        features: en ? p.features : p.featuresAr,
        store: storesOf(p, this.env),
      })),
      dayPasses: DAY_PASSES.map((d) => ({
        ...d,
        name: en ? d.name : d.nameAr,
        nameEn: d.name,
        store: storesOf(d, this.env),
      })),
      // Listed once its switch is on, so no app asks a store for it before.
      kits: (this.flags.isExplicitlyEnabled(OCCASION_FLAG) ? KITS : []).map(
        (k) => ({
          slug: k.slug,
          name: en ? k.name : k.nameAr,
          nameEn: k.name,
          nameAr: k.nameAr,
          price: k.price,
          store: storesOf(k, this.env),
        }),
      ),
    };
  }

  // ─── Checkout (flag-gated) ────────────────────────────────────────

  private async customer(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, phone: true, name: true, isGuest: true },
    });
    if (!user) throw new NotFoundException(coded('USER_NOT_FOUND'));
    if (user.isGuest)
      throw new ForbiddenException({
        message: 'Sign in to subscribe',
        code: 'GUEST_RESTRICTED',
      });
    return user;
  }

  async checkout(
    userId: string,
    provider: PaymentProviderId,
    planSlug: string,
    billing: 'monthly' | 'annual',
  ) {
    if (!this.registry.isProviderEnabled(provider))
      throw new ForbiddenException({
        message: 'Payments are not available',
        code: 'PAYMENTS_OFF',
      });
    if (!getPlanBySlug(planSlug) || planSlug === 'free')
      throw new BadRequestException(coded('PLAN_NOT_FOUND'));
    const user = await this.customer(userId);
    const res = await this.registry.get(provider).createSubscriptionCheckout({
      userId,
      email: user.email,
      phone: user.phone ?? undefined,
      name: user.name,
      planSlug,
      billing,
      redirectUrl: `${this.linkBase}/billing/return`,
    });
    return { checkoutUrl: res.url, checkoutId: res.checkoutId };
  }

  async checkoutDayPass(
    userId: string,
    provider: PaymentProviderId,
    passSlug: string,
  ) {
    if (!this.registry.isProviderEnabled(provider))
      throw new ForbiddenException({
        message: 'Payments are not available',
        code: 'PAYMENTS_OFF',
      });
    if (!getDayPassBySlug(passSlug))
      throw new BadRequestException(coded('PASS_NOT_FOUND'));
    const user = await this.customer(userId);
    const res = await this.registry.get(provider).createDayPassCheckout({
      userId,
      email: user.email,
      phone: user.phone ?? undefined,
      name: user.name,
      passSlug,
      redirectUrl: `${this.linkBase}/billing/return`,
    });
    return { checkoutUrl: res.url, checkoutId: res.checkoutId };
  }

  async cancel(userId: string) {
    const sub = await this.prisma.subscription.findUnique({
      where: { userId },
    });
    if (!sub || !EntitlementService.subscriptionEntitlesPaid(sub))
      throw new NotFoundException(coded('NO_ACTIVE_SUBSCRIPTION'));
    if (sub.provider === 'REVENUECAT')
      throw new BadRequestException({
        message:
          'Manage store subscriptions in your App Store or Play Store settings',
        code: 'MANAGE_IN_STORE',
      });
    await this.prisma.subscription.update({
      where: { userId },
      data: { status: 'CANCELLED', cancelledAt: new Date() },
    });
    await this.audit.log({
      userId,
      action: 'subscription.cancel',
      resource: 'subscription',
      resourceId: sub.id,
    });
    return { status: 'CANCELLED', accessUntil: sub.currentPeriodEnd };
  }

  // ─── Webhooks (never flag-gated) ──────────────────────────────────

  /**
   * Applies one provider event and records it. The answer is what was done:
   * `applied`, `duplicate`, `ignored`, or `skipped:<why>` for an event that
   * names a user or product this server does not know.
   */
  async handleProviderWebhook(
    event: NormalizedSubscriptionEvent,
  ): Promise<string> {
    this.logger.log(`webhook ${event.provider} → ${event.type}`);
    let outcome: string;
    try {
      outcome = await this.applyOnce(event);
    } catch (err) {
      await this.logPayment(
        event,
        `failed:${(err as Error).message}`.slice(0, 200),
      );
      throw err;
    }
    await this.logPayment(event, outcome);
    return outcome;
  }

  private applyOnce(event: NormalizedSubscriptionEvent): Promise<string> {
    if (event.type === 'unhandled') return Promise.resolve('ignored');
    // A provider retries an event under the same id. One-time purchases grant
    // time counted from now, so the purchase itself is claimed too: it must
    // not be granted again when it arrives as another event.
    const purchase =
      event.type === 'daypass_paid' ||
      event.type === 'kit_paid' ||
      event.type === 'subscription_activated';
    const keys = [
      ...(event.eventId ? [`evt-${event.eventId}`] : []),
      ...(purchase && event.providerOrderId
        ? [`order-${event.providerOrderId}`]
        : []),
      ...((event.type === 'daypass_refunded' ||
        event.type === 'kit_refunded') &&
      event.providerOrderId
        ? [`refund-${event.providerOrderId}`]
        : []),
    ];
    return this.once(event.provider, keys, () => this.dispatch(event));
  }

  /**
   * Runs `fn` for the first delivery of each key. The claims are released
   * unless the event was applied, so a provider retry, or a resend after a
   * missing product id was configured, can still apply it.
   */
  private async once(
    provider: PaymentProviderId,
    eventKeys: string[],
    fn: () => Promise<string>,
  ): Promise<string> {
    const claimed: string[] = [];
    const release = () =>
      Promise.all(
        claimed.map((eventKey) =>
          this.prisma.processedPaymentEvent
            .delete({ where: { provider_eventKey: { provider, eventKey } } })
            .catch(() => undefined),
        ),
      );
    for (const eventKey of eventKeys) {
      try {
        await this.prisma.processedPaymentEvent.create({
          data: { provider, eventKey },
        });
        claimed.push(eventKey);
      } catch (err) {
        await release();
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002'
        ) {
          this.logger.warn(`webhook ${provider} ${eventKey} already applied`);
          return 'duplicate';
        }
        throw err;
      }
    }
    let outcome: string;
    try {
      outcome = await fn();
    } catch (err) {
      await release();
      throw err;
    }
    if (outcome !== 'applied') await release();
    return outcome;
  }

  private async logPayment(
    event: NormalizedSubscriptionEvent,
    outcome: string,
  ) {
    const userId =
      event.userId ?? event.transferredTo?.[0] ?? event.transferredFrom?.[0];
    await this.prisma.paymentEventLog
      .create({
        data: {
          provider: event.provider,
          eventId: event.eventId ?? null,
          rawType: event.rawType ?? null,
          type: event.type,
          userId: userId ?? null,
          productId: event.productId ?? null,
          environment: event.environment ?? null,
          price: event.price ?? null,
          currency: event.currency ?? null,
          outcome,
          payload: event.raw ?? {},
        },
      })
      .catch((err: Error) =>
        this.logger.error(`payment event not logged: ${err.message}`),
      );
  }

  private dispatch(event: NormalizedSubscriptionEvent): Promise<string> {
    switch (event.type) {
      case 'subscription_activated':
        return this.onActivated(event);
      case 'subscription_renewed':
        return this.onRenewed(event);
      case 'subscription_payment_failed':
        return this.onStatus(event, 'PAST_DUE');
      case 'subscription_updated':
        return this.onUpdated(event);
      case 'subscription_cancelled':
        return this.onStatus(event, 'CANCELLED');
      case 'subscription_expired':
        return this.onStatus(event, 'EXPIRED');
      case 'subscription_transferred':
        return this.onTransferred(event);
      case 'daypass_paid':
        return this.onDayPass(event);
      case 'daypass_refunded':
        return this.onDayPassRefunded(event);
      case 'kit_paid':
        return this.onKit(event);
      case 'kit_refunded':
        return this.onKitRefunded(event);
      default:
        return Promise.resolve('ignored');
    }
  }

  private async findSub(event: NormalizedSubscriptionEvent) {
    if (event.providerSubscriptionId) {
      const byId = await this.prisma.subscription.findUnique({
        where: {
          provider_providerSubscriptionId: {
            provider: event.provider,
            providerSubscriptionId: event.providerSubscriptionId,
          },
        },
      });
      if (byId) return byId;
    }
    return event.userId
      ? this.prisma.subscription.findUnique({ where: { userId: event.userId } })
      : null;
  }

  private async userExists(userId: string): Promise<boolean> {
    return !!(await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    }));
  }

  private changed(userId: string, sub: Subscription) {
    this.realtime.toUser(userId, 'subscription:changed', {
      planSlug: sub.planSlug,
      status: sub.status,
      until: EntitlementService.accessUntil(sub) ?? undefined,
      serverNow: Date.now(),
    });
  }

  /**
   * A store subscription belongs to one account. The row that still holds its
   * id for another account has lost it: a restore or a purchase under a second
   * account moves it there.
   */
  private async release(holder: Subscription) {
    const sub = await this.prisma.subscription.update({
      where: { id: holder.id },
      data: {
        status: 'EXPIRED',
        providerSubscriptionId: `${holder.providerSubscriptionId}#moved-${Date.now()}`,
      },
    });
    this.changed(holder.userId, sub);
  }

  /** Writes a store subscription on its owner's row, keeping pass days the row still held. */
  private async putStoreSubscription(
    userId: string,
    data: StoreSubscriptionData,
  ): Promise<Subscription> {
    const holder = await this.prisma.subscription.findUnique({
      where: {
        provider_providerSubscriptionId: {
          provider: data.provider,
          providerSubscriptionId: data.providerSubscriptionId,
        },
      },
    });
    if (holder && holder.userId !== userId) await this.release(holder);
    const existing = await this.prisma.subscription.findUnique({
      where: { userId },
    });
    // A pass still running is not lost to the subscription written over it.
    const pass =
      existing?.billingCycle === 'DAYS' &&
      EntitlementService.periodEntitlesPaid(existing)
        ? existing.currentPeriodEnd
        : null;
    const passUntil =
      [pass, existing?.passUntil ?? null]
        .filter((d): d is Date => !!d && d > new Date())
        .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
    const row = { ...data, passUntil };
    return this.prisma.subscription.upsert({
      where: { userId },
      create: { userId, ...row },
      update: row,
    });
  }

  private async onActivated(event: NormalizedSubscriptionEvent) {
    const plan = event.planSlug ? getPlanBySlug(event.planSlug) : undefined;
    if (!plan) {
      this.logger.error(`activated: no plan for product ${event.productId}`);
      return 'skipped:unknown_product';
    }
    if (!event.userId || !(await this.userExists(event.userId))) {
      this.logger.error(`activated: unknown user ${event.userId}`);
      return 'skipped:unknown_user';
    }
    const billing = event.billing ?? 'monthly';
    const now = new Date();
    const sub = await this.putStoreSubscription(event.userId, {
      planSlug: plan.slug,
      status: SubscriptionStatus.ACTIVE,
      provider: event.provider,
      providerSubscriptionId:
        event.providerSubscriptionId ??
        `${event.provider.toLowerCase()}-${now.getTime()}`,
      providerCustomerId: event.providerCustomerId ?? null,
      providerOrderId: event.providerOrderId ?? null,
      billingCycle:
        billing === 'annual' ? BillingCycle.ANNUAL : BillingCycle.MONTHLY,
      currentPeriodStart: now,
      currentPeriodEnd: event.currentPeriodEnd ?? this.periodEnd(billing, now),
      cancelledAt: null,
    });
    await this.audit.log({
      userId: event.userId,
      action: 'subscription.activated',
      resource: 'subscription',
      metadata: { provider: event.provider, plan: plan.slug, billing },
    });
    this.changed(event.userId, sub);
    return 'applied';
  }

  private async onRenewed(event: NormalizedSubscriptionEvent) {
    const found = await this.findSub(event);
    // No row, or the row of another account (a transfer this server never
    // heard of): the renewal says who holds the subscription now.
    if (!found || (event.userId && found.userId !== event.userId))
      return this.onActivated(event);
    const billing = found.billingCycle === 'ANNUAL' ? 'annual' : 'monthly';
    const sub = await this.prisma.subscription.update({
      where: { id: found.id },
      data: {
        status: 'ACTIVE',
        currentPeriodStart: new Date(),
        currentPeriodEnd: event.currentPeriodEnd ?? this.periodEnd(billing),
        cancelledAt: null,
        ...(event.planSlug &&
          getPlanBySlug(event.planSlug) && { planSlug: event.planSlug }),
      },
    });
    this.changed(found.userId, sub);
    return 'applied';
  }

  private async onUpdated(event: NormalizedSubscriptionEvent) {
    const found = await this.findSub(event);
    if (!found) return 'skipped:no_subscription';
    const sub = await this.prisma.subscription.update({
      where: { id: found.id },
      data: {
        ...(event.planSlug &&
          getPlanBySlug(event.planSlug) && { planSlug: event.planSlug }),
        ...(event.currentPeriodEnd && {
          currentPeriodEnd: event.currentPeriodEnd,
        }),
        // Renewing again: the subscriber turned auto-renew back on.
        ...(event.status === 'active' && {
          status: 'ACTIVE',
          cancelledAt: null,
        }),
      },
    });
    this.changed(found.userId, sub);
    return 'applied';
  }

  private async onStatus(
    event: NormalizedSubscriptionEvent,
    status: 'PAST_DUE' | 'CANCELLED' | 'EXPIRED',
  ) {
    const found = await this.findSub(event);
    if (!found) return 'skipped:no_subscription';
    const sub = await this.prisma.subscription.update({
      where: { id: found.id },
      data: {
        status,
        ...(status === 'CANCELLED' && { cancelledAt: new Date() }),
        ...(event.currentPeriodEnd && {
          currentPeriodEnd: event.currentPeriodEnd,
        }),
      },
    });
    this.changed(found.userId, sub);
    return 'applied';
  }

  /**
   * A transfer names only the accounts: the store subscription of each account
   * that lost it moves to the one that holds it now. Pass days were spent by
   * the account that bought them and stay there.
   */
  private async onTransferred(event: NormalizedSubscriptionEvent) {
    const to = event.transferredTo ?? [];
    const target = (
      await this.prisma.user.findMany({
        where: { id: { in: to } },
        select: { id: true },
        take: 1,
      })
    )[0]?.id;
    let moved = 0;
    for (const fromId of event.transferredFrom ?? []) {
      if (fromId === target) continue;
      const row = await this.prisma.subscription.findUnique({
        where: { userId: fromId },
      });
      if (!row || row.provider !== 'REVENUECAT' || row.billingCycle === 'DAYS')
        continue;
      const live = EntitlementService.periodEntitlesPaid(row);
      // Read before the release, which renames the id on the losing row.
      const held: StoreSubscriptionData = {
        planSlug: row.planSlug,
        status: row.status,
        provider: row.provider,
        providerSubscriptionId: row.providerSubscriptionId,
        providerCustomerId: row.providerCustomerId,
        providerOrderId: row.providerOrderId,
        billingCycle: row.billingCycle,
        currentPeriodStart: row.currentPeriodStart,
        currentPeriodEnd: row.currentPeriodEnd,
        cancelledAt: row.cancelledAt,
      };
      await this.release(row);
      moved += 1;
      if (!target || !live) continue;
      const sub = await this.putStoreSubscription(target, held);
      await this.audit.log({
        userId: target,
        action: 'subscription.transferred',
        resource: 'subscription',
        resourceId: sub.id,
        metadata: { from: fromId },
      });
      this.changed(target, sub);
    }
    return moved ? 'applied' : 'skipped:no_subscription';
  }

  /** A day pass is a non-renewing Pro grant that stacks on an existing pass. */
  private async onDayPass(event: NormalizedSubscriptionEvent) {
    const pass = event.passSlug ? getDayPassBySlug(event.passSlug) : undefined;
    if (!pass) return 'skipped:unknown_product';
    if (!event.userId || !(await this.userExists(event.userId))) {
      this.logger.error(`day pass: unknown user ${event.userId}`);
      return 'skipped:unknown_user';
    }
    await this.grantProDays(
      event.userId,
      pass.days,
      `daypass-${event.providerOrderId ?? Date.now()}`,
      event.provider,
    );
    return 'applied';
  }

  /** A refunded pass gives its days back. */
  private async onDayPassRefunded(event: NormalizedSubscriptionEvent) {
    const pass = event.passSlug ? getDayPassBySlug(event.passSlug) : undefined;
    if (!pass) return 'skipped:unknown_product';
    if (!event.userId) return 'skipped:unknown_user';
    const row = await this.prisma.subscription.findUnique({
      where: { userId: event.userId },
    });
    if (!row) return 'skipped:no_subscription';
    const now = Date.now();
    const back = (d: Date) =>
      new Date(Math.max(now, d.getTime() - pass.days * DAY_MS));
    let data: Prisma.SubscriptionUpdateInput;
    if (row.passUntil && row.passUntil.getTime() > now)
      data = { passUntil: back(row.passUntil) };
    else if (
      row.billingCycle === 'DAYS' &&
      EntitlementService.periodEntitlesPaid(row)
    ) {
      const end = back(row.currentPeriodEnd);
      data = {
        currentPeriodEnd: end,
        ...(end.getTime() <= now && { status: 'EXPIRED' }),
      };
    } else return 'skipped:no_pass_days';
    const sub = await this.prisma.subscription.update({
      where: { id: row.id },
      data,
    });
    await this.audit.log({
      userId: event.userId,
      action: 'subscription.pass_refunded',
      resource: 'subscription',
      resourceId: row.id,
      metadata: { days: pass.days, order: event.providerOrderId },
    });
    this.changed(event.userId, sub);
    return 'applied';
  }

  /** One purchase is one kit, which waits until a pack is dressed with it. */
  private async onKit(event: NormalizedSubscriptionEvent) {
    if (
      !event.kitSlug ||
      !getKitBySlug(event.kitSlug) ||
      !event.providerOrderId
    )
      return 'skipped:unknown_product';
    if (!event.userId || !(await this.userExists(event.userId))) {
      this.logger.error(`occasion kit: unknown user ${event.userId}`);
      return 'skipped:unknown_user';
    }
    await this.addKit(event.userId, event.provider, event.providerOrderId);
    return 'applied';
  }

  /** A refunded kit dresses nothing any more; the pack stays its player's. */
  private async onKitRefunded(event: NormalizedSubscriptionEvent) {
    if (!event.providerOrderId) return 'skipped:unknown_product';
    const { count } = await this.prisma.occasionKit.updateMany({
      where: {
        provider: event.provider,
        orderRef: event.providerOrderId,
        refundedAt: null,
      },
      data: { refundedAt: new Date() },
    });
    return count ? 'applied' : 'skipped:no_kit';
  }

  private async addKit(
    userId: string,
    provider: PaymentProviderEnum,
    orderRef: string,
  ) {
    const kit = await this.prisma.occasionKit.create({
      data: { userId, provider, orderRef },
      select: { id: true },
    });
    await this.audit.log({
      userId,
      action: 'occasion_kit.added',
      resource: 'occasion_kit',
      resourceId: kit.id,
      metadata: { provider, order: orderRef },
    });
    return kit;
  }

  /** A kit given by hand: support, or trying it out before the store sells it. */
  async adminGrantKit(adminId: string, userId: string) {
    if (!(await this.userExists(userId)))
      throw new NotFoundException(coded('USER_NOT_FOUND'));
    return this.addKit(userId, 'MANUAL', `admin-${adminId}-${Date.now()}`);
  }

  async adminGrantDays(
    adminId: string,
    userId: string,
    days: number,
    reason?: string,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) throw new NotFoundException(coded('USER_NOT_FOUND'));
    return this.grantProDays(
      userId,
      days,
      `admin-${adminId}-${Date.now()}`,
      'MANUAL',
      reason,
    );
  }

  /**
   * Also used by admins and referrals. Days stack on whatever access the user
   * still has. Beside a renewing store subscription they are kept apart
   * (`passUntil`), because its renewals rewrite the period.
   */
  async grantProDays(
    userId: string,
    days: number,
    ref: string,
    provider: PaymentProviderEnum = 'MANUAL',
    reason?: string,
  ) {
    const existing = await this.prisma.subscription.findUnique({
      where: { userId },
    });
    const renewing =
      !!existing &&
      existing.provider === 'REVENUECAT' &&
      existing.billingCycle !== 'DAYS' &&
      EntitlementService.periodEntitlesPaid(existing);
    const base = EntitlementService.accessUntil(existing) ?? new Date();
    const end = new Date(Math.max(base.getTime(), Date.now()) + days * DAY_MS);
    const data = {
      planSlug: 'pro',
      status: SubscriptionStatus.ACTIVE,
      provider,
      providerSubscriptionId: ref,
      billingCycle: BillingCycle.DAYS,
      currentPeriodStart: new Date(),
      currentPeriodEnd: end,
      cancelledAt: null,
      passUntil: null,
    };
    const sub = await this.prisma.subscription.upsert({
      where: { userId },
      create: { userId, ...data },
      update: renewing ? { passUntil: end } : data,
    });
    await this.audit.log({
      userId,
      action: 'subscription.grant_days',
      resource: 'subscription',
      resourceId: sub.id,
      metadata: { days, ref, ...(reason && { reason }) },
    });
    this.realtime.toUser(userId, 'subscription:changed', {
      planSlug: 'pro',
      status: 'ACTIVE',
      until: end,
      serverNow: Date.now(),
    });
    return sub;
  }

  // ─── The store's own record ───────────────────────────────────────

  /**
   * Reads what RevenueCat holds for the user and writes it here: what "Restore
   * purchases" calls, and what the app calls after a purchase so access does
   * not wait for the webhook. It only ever ends a subscription the store shows
   * as ended; a customer the store does not know changes nothing. Passes are
   * applied by their webhook alone, where each purchase is claimed once.
   */
  async sync(userId: string) {
    const held = await this.revenueCat.subscriptions(userId);
    if (held) {
      const outcome = await this.applyStoreRecord(userId, held);
      await this.logPayment(
        {
          provider: 'REVENUECAT',
          type: 'store_sync',
          userId,
          environment: held.some((s) => s.sandbox) ? 'SANDBOX' : undefined,
          raw: { subscriptions: held },
        },
        outcome,
      );
    }
    return this.me(userId);
  }

  private async applyStoreRecord(
    userId: string,
    held: StoreSubscription[],
  ): Promise<string> {
    const now = new Date();
    const plans = held
      .map((s) => ({
        s,
        match: getByProviderProductId('REVENUECAT', s.productId, this.env),
        until: s.graceUntil ?? s.expiresAt,
      }))
      .filter((c) => c.match?.plan);
    const live = plans
      .filter((c) => !c.s.refundedAt && c.until && c.until > now)
      .sort((a, b) => b.until!.getTime() - a.until!.getTime())[0];
    const row = await this.prisma.subscription.findUnique({
      where: { userId },
    });
    const storeRow =
      row && row.provider === 'REVENUECAT' && row.billingCycle !== 'DAYS'
        ? row
        : null;
    if (live) {
      const status = live.s.billingIssueAt
        ? SubscriptionStatus.PAST_DUE
        : live.s.unsubscribedAt
          ? SubscriptionStatus.CANCELLED
          : SubscriptionStatus.ACTIVE;
      const sub = await this.putStoreSubscription(userId, {
        planSlug: live.match!.plan!.slug,
        status,
        provider: 'REVENUECAT',
        providerSubscriptionId:
          storeRow?.providerSubscriptionId ??
          live.s.storeTransactionId ??
          `rc-${userId}-${live.s.productId}`,
        providerCustomerId: storeRow?.providerCustomerId ?? null,
        providerOrderId: storeRow?.providerOrderId ?? null,
        billingCycle:
          live.match!.billing === 'annual'
            ? BillingCycle.ANNUAL
            : BillingCycle.MONTHLY,
        currentPeriodStart: storeRow?.currentPeriodStart ?? now,
        currentPeriodEnd: live.until!,
        cancelledAt:
          status === SubscriptionStatus.CANCELLED
            ? (storeRow?.cancelledAt ?? live.s.unsubscribedAt ?? now)
            : null,
      });
      this.changed(userId, sub);
      return 'applied';
    }
    // The store shows this account's subscription, and shows it ended.
    if (
      storeRow &&
      plans.length > 0 &&
      EntitlementService.periodEntitlesPaid(storeRow)
    ) {
      const sub = await this.prisma.subscription.update({
        where: { id: storeRow.id },
        data: { status: 'EXPIRED' },
      });
      this.changed(userId, sub);
      return 'applied';
    }
    return 'ignored';
  }

  // ─── Admin ────────────────────────────────────────────────────────

  /** Lets one account see and use the store purchase while the flags are off for everyone else. */
  async setPaymentsPreview(adminId: string, userId: string, enabled: boolean) {
    const user = await this.prisma.user
      .update({
        where: { id: userId },
        data: { paymentsPreview: enabled },
        select: { id: true, paymentsPreview: true },
      })
      .catch((err: unknown) => {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2025'
        )
          throw new NotFoundException(coded('USER_NOT_FOUND'));
        throw err;
      });
    await this.audit.log({
      userId: adminId,
      action: 'billing.payments_preview',
      resource: 'user',
      resourceId: userId,
      metadata: { enabled },
    });
    return user;
  }

  /** The payment events of one user, or of everyone, newest first. */
  async paymentEvents(q: PaymentEventsQuery = {}) {
    const where: Prisma.PaymentEventLogWhereInput = q.userId
      ? { userId: q.userId }
      : {};
    const { page, pageSize, skip, take } = pageWindow(q, 50);
    const [items, total] = await Promise.all([
      this.prisma.paymentEventLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take,
      }),
      this.prisma.paymentEventLog.count({ where }),
    ]);
    return { items, total, page, pageSize };
  }

  /**
   * Hourly: a pass that ended, and anything else whose period ended six hours
   * ago with no renewal or expiry from its provider, becomes EXPIRED.
   */
  @Cron('7 * * * *')
  async reconcile() {
    await this.prisma.withAdvisoryLock(
      CRON_LOCK.NAMESPACE,
      CRON_LOCK.SUBSCRIPTION_RECONCILE,
      async () => {
        const now = Date.now();
        const due = await this.prisma.subscription.findMany({
          where: {
            status: { in: ['ACTIVE', 'CANCELLED', 'PAST_DUE'] },
            OR: [
              { currentPeriodEnd: { lt: new Date(now - 6 * 3600 * 1000) } },
              { billingCycle: 'DAYS', currentPeriodEnd: { lt: new Date(now) } },
            ],
          },
        });
        if (!due.length) return;
        await this.prisma.subscription.updateMany({
          where: { id: { in: due.map((s) => s.id) } },
          data: { status: 'EXPIRED' },
        });
        for (const s of due)
          this.changed(s.userId, { ...s, status: 'EXPIRED' });
        this.logger.log(`expired ${due.length} subscription(s)`);
      },
    );
  }
}
