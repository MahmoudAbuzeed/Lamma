import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { SKIP_ALL_THROTTLERS } from './common/throttlers';
import { PrismaService } from './prisma/prisma.service';
import { RedisService } from './redis/redis.service';
import { RealtimeService } from './realtime/realtime.service';

@ApiTags('system')
@Controller()
export class AppController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly realtime: RealtimeService,
  ) {}

  @Get()
  @SkipThrottle(SKIP_ALL_THROTTLERS)
  @ApiOperation({ summary: 'Root' })
  root() {
    return { name: 'lamma-api', docs: '/api/docs' };
  }

  @Get('health')
  @SkipThrottle(SKIP_ALL_THROTTLERS)
  @ApiOperation({ summary: 'Health probe: database and Redis' })
  async health() {
    let database = 'ok';
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      database = 'error';
    }
    const redis = (await this.redis.ping()) ? 'ok' : 'error';
    const status = database === 'ok' && redis === 'ok' ? 'ok' : 'degraded';
    return {
      status,
      database,
      redis,
      sockets: this.realtime.lastSocketCount,
      timestamp: new Date().toISOString(),
    };
  }
}
