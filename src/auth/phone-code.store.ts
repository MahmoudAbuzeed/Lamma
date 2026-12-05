import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../redis/redis.service';
import { hashIp, phoneCodeDigest, phoneHash } from '../common/utils/hash';
import {
  OTP_LOCK_MINUTES,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_MS,
  PHONE_CODE_COOLDOWN_SECONDS,
  PHONE_CODE_MAX_PER_NUMBER_24H,
} from './otp';

const DAY_SECONDS = 24 * 3600;
const LOCK_SECONDS = OTP_LOCK_MINUTES * 60;
/** Longer than a proof-of-work challenge lives, so a spent one stays spent. */
const POW_CLAIM_SECONDS = 180;

export type CodeReservation =
  | { ok: true }
  | { ok: false; reason: 'cooldown'; seconds: number }
  | { ok: false; reason: 'number' | 'ip' | 'global' };

export type CodeCheck =
  | { result: 'ok' }
  | { result: 'invalid' }
  | { result: 'locked'; seconds: number };

// Checks every limit before it counts against any, so a refusal leaves no
// counter to give back.
// KEYS: cooldown, sent, ip, global
// ARGV: cooldown s, per-number cap, per-IP cap, global cap, day s, global ttl s
const RESERVE_LUA = `
  local cooldown = redis.call('TTL', KEYS[1])
  if cooldown > 0 then return {'cooldown', cooldown} end
  if tonumber(redis.call('GET', KEYS[2]) or '0') >= tonumber(ARGV[2]) then return {'number', 0} end
  if tonumber(redis.call('GET', KEYS[3]) or '0') >= tonumber(ARGV[3]) then return {'ip', 0} end
  if tonumber(redis.call('GET', KEYS[4]) or '0') >= tonumber(ARGV[4]) then return {'global', 0} end
  redis.call('SET', KEYS[1], '1', 'EX', ARGV[1])
  if redis.call('INCR', KEYS[2]) == 1 then redis.call('EXPIRE', KEYS[2], ARGV[5]) end
  if redis.call('INCR', KEYS[3]) == 1 then redis.call('EXPIRE', KEYS[3], ARGV[5]) end
  if redis.call('INCR', KEYS[4]) == 1 then redis.call('EXPIRE', KEYS[4], ARGV[6]) end
  return {'ok', 0}
`;

// KEYS: code, cooldown, sent, ip, global
const RELEASE_LUA = `
  redis.call('DEL', KEYS[1], KEYS[2])
  for i = 3, 5 do
    if tonumber(redis.call('GET', KEYS[i]) or '0') > 0 then redis.call('DECR', KEYS[i]) end
  end
  return 1
`;

// One round trip, so two requests with the right code cannot both win and a
// wrong one is always counted. A number with no code pending is never
// counted against: this route is open, and anyone could lock it otherwise.
// KEYS: code, fails, lock    ARGV: digest, max attempts, lock s
const CHECK_LUA = `
  local locked = redis.call('TTL', KEYS[3])
  if locked > 0 then return {'locked', locked} end
  local stored = redis.call('GET', KEYS[1])
  if not stored then return {'invalid', 0} end
  if stored == ARGV[1] then
    redis.call('DEL', KEYS[1], KEYS[2])
    return {'ok', 0}
  end
  if redis.call('INCR', KEYS[2]) == 1 then redis.call('EXPIRE', KEYS[2], ARGV[3]) end
  if tonumber(redis.call('GET', KEYS[2])) >= tonumber(ARGV[2]) then
    redis.call('SET', KEYS[3], '1', 'EX', ARGV[3])
    redis.call('DEL', KEYS[1], KEYS[2])
  end
  return {'invalid', 0}
`;

/**
 * Sign-in codes sent to phones, and every counter that bounds what sending
 * them may cost. All of it lives in Redis under a hash of the number: the
 * account may not exist yet, and the number itself is never a key.
 */
@Injectable()
export class PhoneCodeStore {
  private readonly globalDailyLimit: number;
  private readonly maxPerIp: number;

  constructor(
    private readonly redis: RedisService,
    config: ConfigService,
  ) {
    this.globalDailyLimit = Number(
      config.get('PHONE_CODE_DAILY_GLOBAL_LIMIT', 500),
    );
    this.maxPerIp = Number(config.get('PHONE_CODE_MAX_PER_IP_24H', 30));
  }

  static keys(e164: string) {
    const h = phoneHash(e164);
    return {
      code: `auth:phone:code:${h}`,
      fails: `auth:phone:fails:${h}`,
      lock: `auth:phone:lock:${h}`,
      cooldown: `auth:phone:cooldown:${h}`,
      sent: `auth:phone:sent:${h}`,
    };
  }

  static ipKey(ip: string | undefined): string {
    return `auth:phone:ip:${hashIp(ip ?? '')}`;
  }

  static globalKey(at = new Date()): string {
    return `quota:phone-code:global:${at.toISOString().slice(0, 10)}`;
  }

  /** Seconds left on the lock five wrong codes put on a number; 0 when free. */
  async lockedForSeconds(e164: string): Promise<number> {
    const ttl = await this.redis.client.ttl(PhoneCodeStore.keys(e164).lock);
    return Math.max(0, ttl);
  }

  /**
   * Takes one send out of every budget (the number's wait and daily cap, the
   * address's daily cap, the day's ceiling), or says which one refused.
   */
  async reserve(
    e164: string,
    ip: string | undefined,
  ): Promise<CodeReservation> {
    const k = PhoneCodeStore.keys(e164);
    const [outcome, seconds] = (await this.redis.client.eval(
      RESERVE_LUA,
      4,
      k.cooldown,
      k.sent,
      PhoneCodeStore.ipKey(ip),
      PhoneCodeStore.globalKey(),
      String(PHONE_CODE_COOLDOWN_SECONDS),
      String(PHONE_CODE_MAX_PER_NUMBER_24H),
      String(this.maxPerIp),
      String(this.globalDailyLimit),
      String(DAY_SECONDS),
      String(36 * 3600),
    )) as [string, number];
    if (outcome === 'ok') return { ok: true };
    if (outcome === 'cooldown') {
      return { ok: false, reason: 'cooldown', seconds: Number(seconds) };
    }
    return { ok: false, reason: outcome as 'number' | 'ip' | 'global' };
  }

  /** Undoes `reserve` and `put` for a code that was certainly not sent. */
  async release(e164: string, ip: string | undefined): Promise<void> {
    const k = PhoneCodeStore.keys(e164);
    await this.redis.client.eval(
      RELEASE_LUA,
      5,
      k.code,
      k.cooldown,
      k.sent,
      PhoneCodeStore.ipKey(ip),
      PhoneCodeStore.globalKey(),
    );
  }

  /** Holds the code for the number; a code asked for earlier stops working. */
  async put(e164: string, code: string): Promise<void> {
    await this.redis.client.set(
      PhoneCodeStore.keys(e164).code,
      phoneCodeDigest(e164, code),
      'EX',
      OTP_TTL_MS / 1000,
    );
  }

  /** Spends the code when it is right; counts the attempt when it is wrong. */
  async check(e164: string, code: string): Promise<CodeCheck> {
    const k = PhoneCodeStore.keys(e164);
    const [result, seconds] = (await this.redis.client.eval(
      CHECK_LUA,
      3,
      k.code,
      k.fails,
      k.lock,
      phoneCodeDigest(e164, code),
      String(OTP_MAX_ATTEMPTS),
      String(LOCK_SECONDS),
    )) as [string, number];
    if (result === 'ok') return { result: 'ok' };
    if (result === 'locked') {
      return { result: 'locked', seconds: Number(seconds) };
    }
    return { result: 'invalid' };
  }

  /** True the first time a solved proof-of-work challenge is presented. */
  async claimPow(challengeId: string): Promise<boolean> {
    const claimed = await this.redis.client.set(
      `auth:pow:used:${challengeId}`,
      '1',
      'EX',
      POW_CLAIM_SECONDS,
      'NX',
    );
    return claimed === 'OK';
  }
}
