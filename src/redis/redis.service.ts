import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis, { RedisOptions } from 'ioredis';

/**
 * One command client and one subscriber client per process. Socket.IO's Redis
 * adapter and BullMQ get their own duplicates (see RedisIoAdapter and the
 * queue registrations) because pub/sub and blocking commands cannot share a
 * connection with regular commands.
 */
@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  readonly url: string;
  readonly client: Redis;
  readonly subscriber: Redis;

  constructor(config: ConfigService) {
    this.url = config.get<string>('REDIS_URL', 'redis://localhost:6379');
    this.client = new Redis(this.url, this.baseOptions());
    this.subscriber = this.client.duplicate();
    this.client.on('error', (err) =>
      this.logger.error(`Redis error: ${err.message}`),
    );
    this.subscriber.on('error', (err) =>
      this.logger.error(`Redis subscriber error: ${err.message}`),
    );
  }

  private baseOptions(): RedisOptions {
    return {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
      retryStrategy: (times) => Math.min(times * 200, 5_000),
    };
  }

  /** Fresh connection for consumers that need a dedicated socket (BullMQ, adapters). */
  duplicate(): Redis {
    return new Redis(this.url, this.baseOptions());
  }

  /** Connection options for BullMQ queues and workers. */
  bullConnection(): RedisOptions & { url?: string } {
    const u = new URL(this.url);
    return {
      host: u.hostname,
      port: Number(u.port || 6379),
      username: u.username || undefined,
      password: u.password || undefined,
      db: u.pathname && u.pathname !== '/' ? Number(u.pathname.slice(1)) : 0,
      tls: u.protocol === 'rediss:' ? {} : undefined,
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
    };
  }

  async ping(): Promise<boolean> {
    try {
      return (await this.client.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  async onModuleDestroy() {
    await Promise.allSettled([this.client.quit(), this.subscriber.quit()]);
  }
}
