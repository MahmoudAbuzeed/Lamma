import { Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { RedisService } from '../redis/redis.service';
import {
  MatchContext,
  MatchMeta,
  Phase,
  PlayerState,
  StoredAnswer,
} from './match.types';

const TTL = 6 * 3600;

/**
 * All live match state in Redis so any task can serve any socket. Phase
 * transitions are a compare-and-set on `phaseSeq` (Lua), which makes stale
 * timer jobs and double-advances harmless.
 */
@Injectable()
export class MatchState {
  private readonly r: Redis;

  constructor(redis: RedisService) {
    this.r = redis.client;
    this.r.defineCommand('matchTransition', {
      numberOfKeys: 1,
      lua: `
        local seq = redis.call('HGET', KEYS[1], 'phaseSeq')
        if seq == false or seq ~= ARGV[1] then return 0 end
        local next = tonumber(seq) + 1
        redis.call('HSET', KEYS[1], 'phase', ARGV[2], 'phaseSeq', next, 'phaseStartedAt', ARGV[3], 'phaseEndsAt', ARGV[4], 'itemIdx', ARGV[5], 'roundIdx', ARGV[6])
        redis.call('EXPIRE', KEYS[1], ${TTL})
        return next
      `,
    });
  }

  key(id: string, suffix = ''): string {
    return suffix ? `match:${id}:${suffix}` : `match:${id}`;
  }

  async create(ctx: MatchContext, players: PlayerState[]): Promise<void> {
    const m = ctx.meta;
    const multi = this.r.multi();
    multi.hset(this.key(m.id), {
      id: m.id,
      roomId: m.roomId,
      quizId: m.quizId,
      quizVersion: String(m.quizVersion),
      modeId: m.modeId,
      kind: m.kind,
      lang: m.lang,
      hostUserId: m.hostUserId,
      itemCount: String(m.itemCount),
      phase: m.phase,
      phaseSeq: String(m.phaseSeq),
      phaseStartedAt: String(m.phaseStartedAt),
      phaseEndsAt: String(m.phaseEndsAt),
      itemIdx: String(m.itemIdx),
      roundIdx: String(m.roundIdx),
      pausedAt: '0',
    });
    multi.set(
      this.key(m.id, 'ctx'),
      JSON.stringify({
        rules: ctx.rules,
        doc: ctx.doc,
        itemOrder: ctx.itemOrder,
      }),
      'EX',
      TTL,
    );
    for (const p of players)
      multi.hset(this.key(m.id, 'players'), p.userId, JSON.stringify(p));
    multi.expire(this.key(m.id, 'players'), TTL);
    multi.set(this.key(m.id, 'seq'), '0', 'EX', TTL);
    await multi.exec();
  }

  async meta(id: string): Promise<MatchMeta | null> {
    const h = await this.r.hgetall(this.key(id));
    if (!h || !h.id) return null;
    return {
      id: h.id,
      roomId: h.roomId,
      quizId: h.quizId,
      quizVersion: Number(h.quizVersion),
      modeId: h.modeId,
      kind: h.kind as MatchMeta['kind'],
      lang: h.lang,
      hostUserId: h.hostUserId,
      itemCount: Number(h.itemCount),
      phase: h.phase as Phase,
      phaseSeq: Number(h.phaseSeq),
      phaseStartedAt: Number(h.phaseStartedAt),
      phaseEndsAt: Number(h.phaseEndsAt),
      itemIdx: Number(h.itemIdx),
      roundIdx: Number(h.roundIdx),
      pausedAt: Number(h.pausedAt ?? 0),
    };
  }

  async context(id: string): Promise<MatchContext | null> {
    const [meta, raw] = await Promise.all([
      this.meta(id),
      this.r.get(this.key(id, 'ctx')),
    ]);
    if (!meta || !raw) return null;
    const parsed = JSON.parse(raw) as Omit<MatchContext, 'meta'>;
    return { meta, ...parsed };
  }

  /** Returns the new phaseSeq, or 0 when `expectedSeq` was stale. */
  async transition(
    id: string,
    expectedSeq: number,
    phase: Phase,
    startedAt: number,
    endsAt: number,
    itemIdx: number,
    roundIdx: number,
  ): Promise<number> {
    const client = this.r as Redis & {
      matchTransition: (
        key: string,
        ...args: (string | number)[]
      ) => Promise<number>;
    };
    return client.matchTransition(
      this.key(id),
      String(expectedSeq),
      phase,
      String(startedAt),
      String(endsAt),
      String(itemIdx),
      String(roundIdx),
    );
  }

  async setHost(id: string, userId: string) {
    await this.r.hset(this.key(id), 'hostUserId', userId);
  }

  async setPaused(id: string, at: number) {
    await this.r.hset(this.key(id), 'pausedAt', String(at));
  }

  async nextSeq(id: string): Promise<number> {
    return this.r.incr(this.key(id, 'seq'));
  }

  // ─── Players ──────────────────────────────────────────────────────

  async players(id: string): Promise<PlayerState[]> {
    const h = await this.r.hgetall(this.key(id, 'players'));
    return Object.values(h).map((v) => JSON.parse(v) as PlayerState);
  }

  async player(id: string, userId: string): Promise<PlayerState | null> {
    const v = await this.r.hget(this.key(id, 'players'), userId);
    return v ? (JSON.parse(v) as PlayerState) : null;
  }

  async savePlayer(id: string, p: PlayerState) {
    await this.r.hset(this.key(id, 'players'), p.userId, JSON.stringify(p));
  }

  async updatePlayer(
    id: string,
    userId: string,
    patch: Partial<PlayerState>,
  ): Promise<PlayerState | null> {
    const p = await this.player(id, userId);
    if (!p) return null;
    const next = { ...p, ...patch };
    await this.savePlayer(id, next);
    return next;
  }

  // ─── Answers, buzz, readiness ─────────────────────────────────────

  /** First write wins; returns the stored answer and whether this call stored it. */
  async putAnswer(
    id: string,
    itemIdx: number,
    userId: string,
    answer: StoredAnswer,
  ): Promise<{ stored: boolean; existing: StoredAnswer }> {
    const key = this.key(id, `answers:${itemIdx}`);
    const ok = await this.r.hsetnx(key, userId, JSON.stringify(answer));
    await this.r.expire(key, TTL);
    if (ok === 1) return { stored: true, existing: answer };
    const existing = JSON.parse(
      (await this.r.hget(key, userId)) as string,
    ) as StoredAnswer;
    return { stored: false, existing };
  }

  async answers(
    id: string,
    itemIdx: number,
  ): Promise<Record<string, StoredAnswer>> {
    const h = await this.r.hgetall(this.key(id, `answers:${itemIdx}`));
    return Object.fromEntries(
      Object.entries(h).map(([k, v]) => [k, JSON.parse(v) as StoredAnswer]),
    );
  }

  async claimBuzz(
    id: string,
    itemIdx: number,
    userId: string,
  ): Promise<string> {
    const key = this.key(id, `buzz:${itemIdx}`);
    const ok = await this.r.set(key, userId, 'EX', TTL, 'NX');
    if (ok) return userId;
    return (await this.r.get(key)) ?? userId;
  }

  async releaseBuzz(id: string, itemIdx: number) {
    await this.r.del(this.key(id, `buzz:${itemIdx}`));
  }

  async buzzWinner(id: string, itemIdx: number): Promise<string | null> {
    return this.r.get(this.key(id, `buzz:${itemIdx}`));
  }

  async markReady(
    id: string,
    itemIdx: number,
    userId: string,
  ): Promise<number> {
    const key = this.key(id, `ready:${itemIdx}`);
    await this.r.sadd(key, userId);
    await this.r.expire(key, TTL);
    return this.r.scard(key);
  }

  async destroy(id: string) {
    const keys = await this.r.keys(`match:${id}*`);
    if (keys.length) await this.r.del(...keys);
  }
}
