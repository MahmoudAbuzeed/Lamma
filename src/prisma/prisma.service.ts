import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * Advisory-lock keys for scheduled jobs. Postgres advisory locks take a pair of
 * int4 keys; NAMESPACE keeps this app's locks from colliding with anything else
 * on the database, and each cron gets a distinct id. Consumed by
 * {@link PrismaService.withAdvisoryLock} so a job runs on exactly one instance
 * at a time once the backend is horizontally scaled (multiple ECS tasks).
 */
export const CRON_LOCK = {
  NAMESPACE: 71,
  SIGNUP_ATTEMPT_CLEANUP: 1,
  LEAGUE_FINALIZE: 2,
  STREAK_FREEZE_REGEN: 3,
  DAILY_DOSE_ROLL: 4,
  ROOM_CLEANUP: 5,
  MEDIA_CLEANUP: 6,
  SUBSCRIPTION_RECONCILE: 7,
  AI_PACK_SWEEP: 8,
  APPLE_REVOKE_SWEEP: 9,
} as const;

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  async onModuleInit() {
    await this.$connect();
    this.logger.log('Database connected');
  }

  async onModuleDestroy() {
    await this.$disconnect();
    this.logger.log('Database disconnected');
  }

  /**
   * Run `fn` only if this instance wins the given Postgres advisory lock — used
   * to guarantee a scheduled job executes on exactly ONE instance when the
   * backend runs as multiple horizontal replicas. Returns true if the lock was
   * acquired and `fn` ran, false if another instance held it (fn skipped).
   *
   * Uses `pg_try_advisory_xact_lock` (transaction-scoped): the lock is held for
   * the life of this wrapping transaction and released automatically on
   * commit/rollback, so it can never leak — even if `fn` throws. Note that work
   * inside `fn` which calls the pooled client (`this.prisma.*`, injected
   * services) runs on OTHER connections and commits independently; this
   * transaction's connection just holds the lock for the duration of `fn`.
   *
   * Mutual exclusion holds as long as `fn` finishes within `timeout` (20 min).
   * That is ample for the current hourly/daily jobs. If a job's runtime ever
   * approaches that, split it or move it to a DB lease-table pattern.
   */
  async withAdvisoryLock(
    key1: number,
    key2: number,
    fn: () => Promise<void>,
  ): Promise<boolean> {
    return this.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<Array<{ locked: boolean }>>`
          SELECT pg_try_advisory_xact_lock(${key1}::int, ${key2}::int) AS locked
        `;
        if (!rows[0]?.locked) return false;
        await fn();
        return true;
      },
      { maxWait: 10_000, timeout: 20 * 60 * 1000 },
    );
  }
}
