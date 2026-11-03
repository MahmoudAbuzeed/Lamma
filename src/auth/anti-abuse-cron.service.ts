import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService, CRON_LOCK } from '../prisma/prisma.service';

/**
 * Housekeeping for anti-abuse tables. SignupAttempt only needs a 24h window for
 * velocity limiting (and a short recent history for self-referral detection), so
 * rows older than 30 days are purged to keep the table small. Advisory-locked so
 * exactly one instance runs it once the backend is horizontally scaled.
 */
@Injectable()
export class AntiAbuseCronService {
  private readonly logger = new Logger(AntiAbuseCronService.name);

  constructor(private prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async purgeOldSignupAttempts(): Promise<void> {
    await this.prisma.withAdvisoryLock(
      CRON_LOCK.NAMESPACE,
      CRON_LOCK.SIGNUP_ATTEMPT_CLEANUP,
      async () => {
        const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const { count } = await this.prisma.signupAttempt.deleteMany({
          where: { createdAt: { lt: cutoff } },
        });
        if (count > 0) {
          this.logger.log(`Purged ${count} signup attempts older than 30d`);
        }
      },
    );
  }
}
