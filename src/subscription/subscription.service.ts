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
  SubscriptionStatus,
} from '@prisma/client';
import { PrismaService, CRON_LOCK } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { RealtimeService } from '../realtime/realtime.service';
import { PaymentProviderRegistry } from './providers/payment-provider.registry';
import { NormalizedSubscriptionEvent } from './providers/payment-provider.interface';
import { EntitlementService } from './entitlement.service';
import {
  DAY_PASSES,
  PaymentProviderId,
  getDayPassBySlug,
  getPlanBySlug,
} from './plans.config';
import { coded, toLocale } from '../i18n';

const DAY_MS = 24 * 3600 * 1000;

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
    config: ConfigService,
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

  async me(userId: string) {
    const limits = await this.entitlements.limitsFor(userId);
    const sub = limits.subscription;
    return {
      planSlug: limits.planSlug,
      capabilities: limits.capabilities,
      maxPlayers: limits.maxPlayers,
      aiDraftsPerDay: limits.aiDraftsPerDay,
      maxVideoHeight: limits.maxVideoHeight,
      subscription: sub
        ? {
            planSlug: sub.planSlug,
            status: sub.status,
            provider: sub.provider,
            billingCycle: sub.billingCycle,
            currentPeriodEnd: sub.currentPeriodEnd,
            cancelledAt: sub.cancelledAt,
            paidAccess: EntitlementService.subscriptionEntitlesPaid(sub),
          }
        : null,
      providers: this.registry.enabledProviders(),
    };
  }

  plans(locale?: unknown) {
    const en = toLocale(locale) === 'en';
    return {
      plans: this.entitlements.effectivePlans().map((p) => ({
        ...p,
        name: en ? p.name : p.nameAr,
        nameEn: p.name,
        description: en ? p.description : p.descriptionAr,
        features: en ? p.features : p.featuresAr,
      })),
      dayPasses: DAY_PASSES.map((d) => ({
        ...d,
        name: en ? d.name : d.nameAr,
        nameEn: d.name,
      })),
    };
  }

  // ─── Checkout (flag-gated) ────────────────────────────────────────

  private async customer(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, name: true, isGuest: true },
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

  async handleProviderWebhook(
    event: NormalizedSubscriptionEvent,
  ): Promise<void> {
    this.logger.log(`webhook ${event.provider} → ${event.type}`);
    // One-time purchases grant time counted from now, so a replay would grant
    // it again; renewing events carry the provider's own period end instead.
    const oneTime =
      event.type === 'daypass_paid' || event.type === 'subscription_activated';
    if (oneTime && event.providerOrderId)
      return this.once(event.provider, `order-${event.providerOrderId}`, () =>
        this.dispatch(event),
      );
    return this.dispatch(event);
  }

  /** Runs `fn` for the first delivery of an event key; the claim is released if `fn` fails so a retry can apply it. */
  private async once(
    provider: PaymentProviderId,
    eventKey: string,
    fn: () => Promise<void>,
  ): Promise<void> {
    try {
      await this.prisma.processedPaymentEvent.create({
        data: { provider, eventKey },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        this.logger.warn(`webhook ${provider} ${eventKey} already applied`);
        return;
      }
      throw err;
    }
    try {
      await fn();
    } catch (err) {
      await this.prisma.processedPaymentEvent
        .delete({ where: { provider_eventKey: { provider, eventKey } } })
        .catch(() => undefined);
      throw err;
    }
  }

  private dispatch(event: NormalizedSubscriptionEvent): Promise<void> {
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
      case 'daypass_paid':
        return this.onDayPass(event);
      default:
        return Promise.resolve();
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

  private async onActivated(event: NormalizedSubscriptionEvent) {
    const plan = event.planSlug ? getPlanBySlug(event.planSlug) : undefined;
    if (!event.userId || !plan) {
      this.logger.error(
        `activated: missing user or plan (${event.userId}, ${event.planSlug})`,
      );
      return;
    }
    const billing = event.billing ?? 'monthly';
    const now = new Date();
    const data = {
      planSlug: plan.slug,
      status: SubscriptionStatus.ACTIVE,
      provider: event.provider as PaymentProviderEnum,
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
    };
    await this.prisma.subscription.upsert({
      where: { userId: event.userId },
      create: { userId: event.userId, ...data },
      update: data,
    });
    await this.audit.log({
      userId: event.userId,
      action: 'subscription.activated',
      resource: 'subscription',
      metadata: { provider: event.provider, plan: plan.slug, billing },
    });
    this.realtime.toUser(event.userId, 'subscription:changed', {
      planSlug: plan.slug,
      status: 'ACTIVE',
      serverNow: Date.now(),
    });
  }

  private async onRenewed(event: NormalizedSubscriptionEvent) {
    const sub = await this.findSub(event);
    if (!sub) return this.onActivated(event);
    const billing = sub.billingCycle === 'ANNUAL' ? 'annual' : 'monthly';
    await this.prisma.subscription.update({
      where: { id: sub.id },
      data: {
        status: 'ACTIVE',
        currentPeriodStart: new Date(),
        currentPeriodEnd: event.currentPeriodEnd ?? this.periodEnd(billing),
        cancelledAt: null,
        ...(event.planSlug &&
          getPlanBySlug(event.planSlug) && { planSlug: event.planSlug }),
      },
    });
    this.realtime.toUser(sub.userId, 'subscription:changed', {
      planSlug: event.planSlug ?? sub.planSlug,
      status: 'ACTIVE',
      serverNow: Date.now(),
    });
  }

  private async onUpdated(event: NormalizedSubscriptionEvent) {
    const sub = await this.findSub(event);
    if (!sub) return;
    await this.prisma.subscription.update({
      where: { id: sub.id },
      data: {
        ...(event.planSlug &&
          getPlanBySlug(event.planSlug) && { planSlug: event.planSlug }),
        ...(event.currentPeriodEnd && {
          currentPeriodEnd: event.currentPeriodEnd,
        }),
        ...(event.status === 'active' && { status: 'ACTIVE' }),
      },
    });
  }

  private async onStatus(
    event: NormalizedSubscriptionEvent,
    status: 'PAST_DUE' | 'CANCELLED' | 'EXPIRED',
  ) {
    const sub = await this.findSub(event);
    if (!sub) return;
    await this.prisma.subscription.update({
      where: { id: sub.id },
      data: {
        status,
        ...(status === 'CANCELLED' && { cancelledAt: new Date() }),
        ...(event.currentPeriodEnd && {
          currentPeriodEnd: event.currentPeriodEnd,
        }),
      },
    });
    this.realtime.toUser(sub.userId, 'subscription:changed', {
      planSlug: sub.planSlug,
      status,
      serverNow: Date.now(),
    });
  }

  /** A day pass is a non-renewing Pro grant that stacks on an existing pass. */
  private async onDayPass(event: NormalizedSubscriptionEvent) {
    const pass = event.passSlug ? getDayPassBySlug(event.passSlug) : undefined;
    if (!event.userId || !pass) return;
    await this.grantProDays(
      event.userId,
      pass.days,
      `daypass-${event.providerOrderId ?? Date.now()}`,
      event.provider,
    );
  }

  async adminGrantDays(adminId: string, userId: string, days: number) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) throw new NotFoundException(coded('USER_NOT_FOUND'));
    return this.grantProDays(userId, days, `admin-${adminId}-${Date.now()}`);
  }

  /** Also used by admins and referrals: extends an existing non-renewing grant, never shortens a paid plan. */
  async grantProDays(
    userId: string,
    days: number,
    ref: string,
    provider: PaymentProviderEnum = 'MANUAL',
  ) {
    const existing = await this.prisma.subscription.findUnique({
      where: { userId },
    });
    const paidRenewing =
      existing &&
      existing.status === 'ACTIVE' &&
      existing.provider === 'REVENUECAT';
    if (paidRenewing) {
      this.logger.log(
        `grantProDays: ${userId} already on a renewing plan; extending period end`,
      );
    }
    const base =
      existing && EntitlementService.subscriptionEntitlesPaid(existing)
        ? existing.currentPeriodEnd
        : new Date();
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
    };
    const sub = await this.prisma.subscription.upsert({
      where: { userId },
      create: { userId, ...data },
      update: paidRenewing ? { currentPeriodEnd: end } : data,
    });
    await this.audit.log({
      userId,
      action: 'subscription.grant_days',
      resource: 'subscription',
      resourceId: sub.id,
      metadata: { days, ref },
    });
    this.realtime.toUser(userId, 'subscription:changed', {
      planSlug: 'pro',
      status: 'ACTIVE',
      until: end,
      serverNow: Date.now(),
    });
    return sub;
  }

  /** Hourly: anything whose period ended and that no provider renewed becomes EXPIRED. */
  @Cron('7 * * * *')
  async reconcile() {
    await this.prisma.withAdvisoryLock(
      CRON_LOCK.NAMESPACE,
      CRON_LOCK.SUBSCRIPTION_RECONCILE,
      async () => {
        const { count } = await this.prisma.subscription.updateMany({
          where: {
            status: { in: ['ACTIVE', 'CANCELLED', 'PAST_DUE'] },
            currentPeriodEnd: { lt: new Date(Date.now() - 6 * 3600 * 1000) },
          },
          data: { status: 'EXPIRED' },
        });
        if (count) this.logger.log(`expired ${count} subscription(s)`);
      },
    );
  }
}
