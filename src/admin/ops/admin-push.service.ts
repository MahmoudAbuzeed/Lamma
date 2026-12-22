import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { AuditService } from '../../audit/audit.service';
import { FeatureFlagService } from '../../feature-flag/feature-flag.service';
import { PushService } from '../../push/push.service';
import { QueueService } from '../../queue/queue.service';
import { QUEUES } from '../../queue/queue.constants';
import { coded } from '../../i18n';
import { PageQuery, pageWindow } from '../../common/pagination';
import type { BroadcastDto } from './dto/admin-ops.dto';

const LOCK_KEY = 'admin:push:broadcast';
/** One broadcast per this many seconds, so a double click never sends twice. */
const LOCK_SECONDS = 10 * 60;
const BATCH = 200;

interface BroadcastJob {
  title: string;
  body: string;
  lang: BroadcastDto['lang'];
}

const recipientsWhere = (
  lang: BroadcastDto['lang'],
): Prisma.UserWhereInput => ({
  pushEnabled: true,
  isBanned: false,
  deviceTokens: {
    some:
      lang === 'all'
        ? {}
        : lang === 'ar'
          ? { lang: { in: ['ar', 'ar-EG'] } }
          : { lang: 'en' },
  },
});

/** A notification to every player with the app on a phone, sent in the background. */
@Injectable()
export class AdminPushService implements OnModuleInit {
  private readonly logger = new Logger(AdminPushService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
    private readonly flags: FeatureFlagService,
    private readonly push: PushService,
    private readonly queues: QueueService,
  ) {}

  onModuleInit() {
    this.queues.worker<BroadcastJob>(
      QUEUES.BROADCAST,
      (job) => this.deliver(job.data),
      { concurrency: 1 },
    );
  }

  async broadcast(adminId: string, dto: BroadcastDto) {
    const recipients = await this.prisma.user.count({
      where: recipientsWhere(dto.lang),
    });
    const ready = this.flags.isEnabled('push') && this.push.isConfigured();
    if (dto.dryRun) return { recipients, ready, sent: false };
    if (!ready)
      throw new ServiceUnavailableException(coded('PUSH_UNAVAILABLE'));
    const locked = await this.redis.client.set(
      LOCK_KEY,
      adminId,
      'EX',
      LOCK_SECONDS,
      'NX',
    );
    if (!locked)
      throw new HttpException(
        coded('PUSH_BROADCAST_RECENT'),
        HttpStatus.TOO_MANY_REQUESTS,
      );
    const job: BroadcastJob = {
      title: dto.title,
      body: dto.body,
      lang: dto.lang,
    };
    await this.queues.add(QUEUES.BROADCAST, 'broadcast', job, {
      jobId: `broadcast-${Date.now()}`,
      removeOnComplete: 100,
      removeOnFail: 100,
    });
    await this.audit.log({
      userId: adminId,
      action: 'admin.push.broadcast',
      resource: 'push',
      metadata: { ...job, recipients },
    });
    return { recipients, ready, sent: true };
  }

  async history(q: PageQuery = {}) {
    const where: Prisma.AuditLogWhereInput = {
      action: 'admin.push.broadcast',
    };
    const { page, pageSize, skip, take } = pageWindow(q, 30);
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip,
        take,
        select: {
          id: true,
          metadata: true,
          createdAt: true,
          user: { select: { name: true } },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return { items, total, page, pageSize };
  }

  private async deliver(job: BroadcastJob) {
    let cursor: string | undefined;
    let sent = 0;
    for (;;) {
      const users = await this.prisma.user.findMany({
        where: recipientsWhere(job.lang),
        orderBy: { id: 'asc' },
        take: BATCH,
        ...(cursor && { cursor: { id: cursor }, skip: 1 }),
        select: { id: true },
      });
      if (!users.length) break;
      for (const u of users) {
        const how = await this.push
          .send(u.id, {
            kind: 'generic',
            vars: { title: job.title, body: job.body },
            data: { kind: 'broadcast' },
          })
          .catch(() => 'skipped' as const);
        if (how !== 'skipped') sent += 1;
      }
      cursor = users[users.length - 1].id;
    }
    this.logger.log(`broadcast "${job.title}" reached ${sent} players`);
  }
}
