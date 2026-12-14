import type Redis from 'ioredis';
import type { AflamTeam, AflamTurn, AflamTurnSummary } from './aflam.types';

const TTL = 6 * 3600;
/** How long a room remembers the titles it has played. */
const USED_TTL = 24 * 3600;

type CasClient = Redis & {
  matchAnswerCas: (key: string, ...args: string[]) => Promise<number>;
};

const parse = <T>(raw: string | null | undefined): T | null =>
  raw ? (JSON.parse(raw) as T) : null;

/**
 * What an Aflam match keeps in Redis beside the engine's own state: which
 * side starts and the seat order (`match:{id}:aflam`), one record per turn
 * in the same hash, the finished turns (`match:{id}:aflam:turns`), and the
 * titles a room has played (`room:{id}:aflam:used`).
 */
export class AflamState {
  constructor(private readonly r: Redis) {}

  private key(id: string): string {
    return `match:${id}:aflam`;
  }

  private turnsKey(id: string): string {
    return `match:${id}:aflam:turns`;
  }

  /** `matchAnswerCas` is the engine's hash-field compare-and-set (MatchState defines it). */
  private async cas(
    key: string,
    field: string,
    expectedRaw: string,
    nextRaw: string,
  ): Promise<boolean> {
    const ok = await (this.r as CasClient).matchAnswerCas(
      key,
      field,
      expectedRaw,
      nextRaw,
    );
    return ok === 1;
  }

  async init(id: string, o: { first: AflamTeam; order: string[] }) {
    await this.r.hset(this.key(id), {
      first: String(o.first),
      order: JSON.stringify(o.order),
    });
    await this.r.expire(this.key(id), TTL);
  }

  async info(id: string): Promise<{ first: AflamTeam; order: string[] }> {
    const [first, order] = await Promise.all([
      this.r.hget(this.key(id), 'first'),
      this.r.hget(this.key(id), 'order'),
    ]);
    return {
      first: first === '1' ? 1 : 0,
      order: parse<string[]>(order) ?? [],
    };
  }

  /** A player who came in after the start takes the last seat. */
  async seat(id: string, userId: string) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const raw = await this.r.hget(this.key(id), 'order');
      const order = parse<string[]>(raw) ?? [];
      if (order.includes(userId)) return;
      const next = JSON.stringify([...order, userId]);
      const stored =
        raw === null
          ? (await this.r.hsetnx(this.key(id), 'order', next)) === 1
          : await this.cas(this.key(id), 'order', raw, next);
      if (stored) return;
    }
  }

  /**
   * A long game outlives the six hours its keys were given at the start, so
   * every turn gives the whole match another six.
   */
  async touch(id: string) {
    for (const key of [
      `match:${id}`,
      `match:${id}:ctx`,
      `match:${id}:players`,
      `match:${id}:seq`,
      this.key(id),
      this.turnsKey(id),
    ])
      await this.r.expire(key, TTL);
  }

  // ─── The turn in play ─────────────────────────────────────────────

  async turnRaw(id: string, turnIdx: number): Promise<string | null> {
    return this.r.hget(this.key(id), `turn:${turnIdx}`);
  }

  async turn(id: string, turnIdx: number): Promise<AflamTurn | null> {
    return parse<AflamTurn>(await this.turnRaw(id, turnIdx));
  }

  /**
   * Opens a turn. Callers racing for the same transition carry the same
   * `epoch`, and all of them get the record the first one stored, so the
   * actor and the titles they announce are the same. A record of an earlier
   * epoch (the turn was interrupted by a pause) is replaced.
   */
  async openTurn(id: string, turn: AflamTurn): Promise<AflamTurn> {
    const field = `turn:${turn.turnIdx}`;
    const nextRaw = JSON.stringify(turn);
    for (let attempt = 0; attempt < 3; attempt++) {
      const raw = await this.r.hget(this.key(id), field);
      const stored = parse<AflamTurn>(raw);
      if (stored && stored.epoch >= turn.epoch) return stored;
      const won =
        raw === null
          ? (await this.r.hsetnx(this.key(id), field, nextRaw)) === 1
          : await this.cas(this.key(id), field, raw, nextRaw);
      if (won) return turn;
    }
    return (await this.turn(id, turn.turnIdx)) ?? turn;
  }

  /** Replaces the stored turn only if it still reads `expectedRaw`. */
  async casTurn(
    id: string,
    expectedRaw: string,
    next: AflamTurn,
  ): Promise<boolean> {
    return this.cas(
      this.key(id),
      `turn:${next.turnIdx}`,
      expectedRaw,
      JSON.stringify(next),
    );
  }

  /** For the caller that won the phase transition, which nobody else writes after. */
  async saveTurn(id: string, turn: AflamTurn) {
    await this.r.hset(
      this.key(id),
      `turn:${turn.turnIdx}`,
      JSON.stringify(turn),
    );
  }

  // ─── Finished turns ───────────────────────────────────────────────

  async finishTurn(id: string, summary: AflamTurnSummary) {
    await this.r.hset(
      this.turnsKey(id),
      String(summary.turnIdx),
      JSON.stringify(summary),
    );
    await this.r.expire(this.turnsKey(id), TTL);
  }

  async turns(id: string): Promise<AflamTurnSummary[]> {
    const h = await this.r.hgetall(this.turnsKey(id));
    return Object.values(h ?? {})
      .map((v) => JSON.parse(v) as AflamTurnSummary)
      .sort((a, b) => a.turnIdx - b.turnIdx);
  }

  // ─── Titles a room has played ─────────────────────────────────────

  async used(roomId: string): Promise<string[]> {
    return this.r.smembers(`room:${roomId}:aflam:used`);
  }

  async markUsed(roomId: string, titleId: string) {
    const key = `room:${roomId}:aflam:used`;
    await this.r.sadd(key, titleId);
    await this.r.expire(key, USED_TTL);
  }
}
