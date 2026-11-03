import type { ThrottlerStorage } from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface';
import type Redis from 'ioredis';

/**
 * Rate-limit counters in Redis so limits hold across ECS tasks. One Lua round
 * trip per request: increment the hit counter (with TTL on first hit), and when
 * the limit is exceeded start a block window.
 */
export class RedisThrottlerStorage implements ThrottlerStorage {
  private static readonly LUA = `
    local hits = redis.call('INCR', KEYS[1])
    if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
    local ttl = redis.call('PTTL', KEYS[1])
    local blocked = 0
    local blockTtl = redis.call('PTTL', KEYS[2])
    if blockTtl > 0 then
      blocked = 1
    elseif hits > tonumber(ARGV[2]) and tonumber(ARGV[3]) > 0 then
      redis.call('SET', KEYS[2], '1', 'PX', ARGV[3])
      blocked = 1
      blockTtl = tonumber(ARGV[3])
    end
    return { hits, ttl, blocked, blockTtl }
  `;

  constructor(private readonly redis: Redis) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const hitKey = `throttle:${throttlerName}:${key}`;
    const blockKey = `throttle:${throttlerName}:${key}:block`;
    const [hits, pttl, blocked, blockTtl] = (await this.redis.eval(
      RedisThrottlerStorage.LUA,
      2,
      hitKey,
      blockKey,
      String(ttl),
      String(limit),
      String(blockDuration),
    )) as [number, number, number, number];
    return {
      totalHits: hits,
      timeToExpire: Math.max(0, Math.ceil(pttl / 1000)),
      isBlocked: blocked === 1,
      timeToBlockExpire: Math.max(0, Math.ceil(blockTtl / 1000)),
    };
  }
}
