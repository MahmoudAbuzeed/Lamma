import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { EntitlementService } from '../subscription/entitlement.service';
import {
  LAMMA_AI_EMAIL,
  PACK_DAILY_LIMIT,
  PACK_INFLIGHT_TTL_SEC,
  PACK_UNLIMITED_DAILY,
} from './pack.constants';

export interface QuotaUser {
  isAdmin: boolean;
  trustLevel: number;
}

/**
 * Every counter that bounds what AI packs may spend: the per-user daily quota,
 * the one-in-flight lock and the global cap on generated quizzes. Counters are
 * reserved before a model call and released when the work degrades or fails.
 */
@Injectable()
export class PackLimitsService {
  private aiAuthorId: string | null = null;
  readonly globalDailyLimit: number;
  readonly ttlDays: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly entitlements: EntitlementService,
    config: ConfigService,
  ) {
    this.globalDailyLimit = Number(
      config.get('AI_PACK_DAILY_GLOBAL_LIMIT', 200),
    );
    this.ttlDays = Number(config.get('AI_PACK_TTL_DAYS', 7));
  }

  async systemAuthorId(): Promise<string> {
    if (this.aiAuthorId) return this.aiAuthorId;
    const user = await this.prisma.user.findUnique({
      where: { email: LAMMA_AI_EMAIL },
      select: { id: true },
    });
    if (!user) throw new Error('lamma-ai system user missing; run the seed');
    this.aiAuthorId = user.id;
    return user.id;
  }

  static dayKey(at = new Date()): string {
    return at.toISOString().slice(0, 10);
  }

  async dailyLimit(userId: string, user: QuotaUser): Promise<number> {
    if (user.isAdmin) return Number.POSITIVE_INFINITY;
    const plan = await this.entitlements.limitsFor(userId);
    if (plan.capabilities.unlimitedAiDrafts) return PACK_UNLIMITED_DAILY;
    return PACK_DAILY_LIMIT[Math.min(user.trustLevel, 3)] ?? 1;
  }

  /** Reserves one AI pack for today; false when the quota is used up. */
  async reserveUserQuota(userId: string, user: QuotaUser): Promise<boolean> {
    const limit = await this.dailyLimit(userId, user);
    const key = `quota:ai-pack:${userId}:${PackLimitsService.dayKey()}`;
    const used = await this.redis.client.incr(key);
    if (used === 1) await this.redis.client.expire(key, 36 * 3600);
    if (used > limit) {
      await this.redis.client.decr(key);
      return false;
    }
    return true;
  }

  async refundUserQuota(userId: string, reservedAt: Date): Promise<void> {
    const key = `quota:ai-pack:${userId}:${PackLimitsService.dayKey(reservedAt)}`;
    const left = await this.redis.client.decr(key);
    if (left < 0) await this.redis.client.del(key);
  }

  async acquireInflight(userId: string): Promise<boolean> {
    const ok = await this.redis.client.set(
      `pack:inflight:${userId}`,
      '1',
      'EX',
      PACK_INFLIGHT_TTL_SEC,
      'NX',
    );
    return ok === 'OK';
  }

  async releaseInflight(userId: string): Promise<void> {
    await this.redis.client.del(`pack:inflight:${userId}`);
  }

  /** One slot of today's global generation budget; false when the cap is hit. */
  async reserveGlobal(): Promise<boolean> {
    const key = `quota:ai-pack:global:${PackLimitsService.dayKey()}`;
    const used = await this.redis.client.incr(key);
    if (used === 1) await this.redis.client.expire(key, 36 * 3600);
    if (used > this.globalDailyLimit) {
      await this.redis.client.decr(key);
      return false;
    }
    return true;
  }

  async releaseGlobal(): Promise<void> {
    const key = `quota:ai-pack:global:${PackLimitsService.dayKey()}`;
    const left = await this.redis.client.decr(key);
    if (left < 0) await this.redis.client.del(key);
  }
}
