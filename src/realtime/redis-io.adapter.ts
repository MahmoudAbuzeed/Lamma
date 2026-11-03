import { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import type { ServerOptions } from 'socket.io';
import type Redis from 'ioredis';
import { RedisService } from '../redis/redis.service';

/**
 * Socket.IO server options shared by every gateway. WebSocket-only transport
 * (no long-polling, so no sticky sessions at the load balancer), small payload
 * cap, and the Redis adapter so a broadcast from any task reaches sockets
 * connected to any other task.
 */
export class RedisIoAdapter extends IoAdapter {
  private adapterConstructor?: ReturnType<typeof createAdapter>;
  private clients: Redis[] = [];

  constructor(
    app: INestApplicationContext,
    private readonly redis: RedisService,
  ) {
    super(app);
  }

  connectToRedis(): void {
    const pub = this.redis.duplicate();
    const sub = this.redis.duplicate();
    this.clients = [pub, sub];
    // Pub/sub channels are global across Redis databases, so a process on
    // another DB (a test run next to a dev server) would otherwise receive
    // this server's broadcasts, including disconnectSockets on shutdown.
    const db = this.redis.bullConnection().db ?? 0;
    this.adapterConstructor = createAdapter(pub, sub, {
      key: db ? `socket.io-db${db}` : 'socket.io',
    });
  }

  /** Quits the adapter's pub/sub connections; the app's own Redis client is closed by RedisService. */
  async close(): Promise<void> {
    await Promise.all(this.clients.map((c) => c.quit().catch(() => undefined)));
    this.clients = [];
  }

  createIOServer(port: number, options?: ServerOptions) {
    const server = super.createIOServer(port, {
      ...options,
      transports: ['websocket'],
      maxHttpBufferSize: 16 * 1024,
      pingInterval: 25_000,
      pingTimeout: 20_000,
      connectionStateRecovery: { maxDisconnectionDuration: 2 * 60 * 1000 },
      cors: { origin: true, credentials: true },
    }) as import('socket.io').Server;
    if (this.adapterConstructor) server.adapter(this.adapterConstructor);
    return server;
  }
}
