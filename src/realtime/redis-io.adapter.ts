import { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import type { ServerOptions } from 'socket.io';
import { RedisService } from '../redis/redis.service';

/**
 * Socket.IO server options shared by every gateway. WebSocket-only transport
 * (no long-polling, so no sticky sessions at the load balancer), small payload
 * cap, and the Redis adapter so a broadcast from any task reaches sockets
 * connected to any other task.
 */
export class RedisIoAdapter extends IoAdapter {
  private adapterConstructor?: ReturnType<typeof createAdapter>;

  constructor(
    app: INestApplicationContext,
    private readonly redis: RedisService,
  ) {
    super(app);
  }

  connectToRedis(): void {
    const pub = this.redis.duplicate();
    const sub = this.redis.duplicate();
    this.adapterConstructor = createAdapter(pub, sub);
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
