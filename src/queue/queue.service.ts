import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Job,
  JobsOptions,
  Processor,
  Queue,
  Worker,
  WorkerOptions,
} from 'bullmq';
import { RedisService } from '../redis/redis.service';
import { QueueName } from './queue.constants';

/**
 * One BullMQ queue per name, created lazily, and workers registered only when
 * this process runs in a worker-capable role (ROLE=all|worker). Producers work
 * in every role.
 */
@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly logger = new Logger(QueueService.name);
  private readonly queues = new Map<string, Queue>();
  private readonly workers: Worker[] = [];
  private readonly role: string;

  constructor(
    private readonly redis: RedisService,
    config: ConfigService,
  ) {
    this.role = config.get<string>('ROLE', 'all');
  }

  get runsWorkers(): boolean {
    return this.role !== 'api';
  }

  queue(name: QueueName): Queue {
    let q = this.queues.get(name);
    if (!q) {
      q = new Queue(name, {
        connection: this.redis.bullConnection(),
        defaultJobOptions: {
          removeOnComplete: 500,
          removeOnFail: 1000,
          attempts: 3,
          backoff: { type: 'exponential', delay: 2_000 },
        },
      });
      this.queues.set(name, q);
    }
    return q;
  }

  async add<T>(
    name: QueueName,
    jobName: string,
    data: T,
    opts?: JobsOptions,
  ): Promise<Job<T>> {
    return this.queue(name).add(jobName, data, opts) as Promise<Job<T>>;
  }

  /** Registers a processor; no-op in the api role so HTTP tasks never run jobs. */
  worker<T>(
    name: QueueName,
    processor: Processor<T>,
    opts: Partial<WorkerOptions> = {},
  ): Worker<T> | null {
    if (!this.runsWorkers) return null;
    const w = new Worker<T>(name, processor, {
      connection: this.redis.bullConnection(),
      concurrency: 4,
      ...opts,
    });
    w.on('failed', (job, err) =>
      this.logger.warn(
        `${name}#${job?.id} ${job?.name} failed: ${err.message}`,
      ),
    );
    w.on('error', (err) =>
      this.logger.error(`${name} worker error: ${err.message}`),
    );
    this.workers.push(w as Worker);
    this.logger.log(`worker registered: ${name}`);
    return w;
  }

  async onModuleDestroy() {
    await Promise.allSettled([
      ...this.workers.map((w) => w.close()),
      ...[...this.queues.values()].map((q) => q.close()),
    ]);
  }
}
