import type Redis from 'ioredis';
import type { EyeDeal } from '../../boards/quick-eye';
import type { MemoryTable } from '../../boards/memory';

const TTL = 6 * 3600;

type CasClient = Redis & {
  matchAnswerCas: (key: string, ...args: string[]) => Promise<number>;
};

interface RoundBase {
  /** The board being played: the n-th deal, photo or turn. */
  idx: number;
  /** The `phaseSeq` it was opened at, so callers racing to open it agree. */
  epoch: number;
  /** Its outcome is known; nothing more is played on it. */
  done: boolean;
  /** Somebody made a move on it. */
  touched: boolean;
  /** Boards in a row nobody touched. */
  idle: number;
  /** Points of every player who has any. The players' own records follow these. */
  scores: Record<string, number>;
}

export interface EyeRound extends RoundBase {
  game: 'quick-eye';
  deal: EyeDeal;
  winner: string | null;
}

export interface DiffRound extends RoundBase {
  game: 'spot-the-difference';
  /** The photos of the whole match; `idx` is the one on screen. */
  photos: string[];
  /** Who found each change, by its number. */
  found: Record<string, string>;
}

export interface MemoryRound extends RoundBase {
  game: 'memory-pairs';
  table: MemoryTable;
  /** Whose turn it is. */
  turn: string | null;
  /** The seats, in the order they play. */
  order: string[];
  /** The turn just over found a pair. */
  pair: boolean;
}

export type BoardRound = EyeRound | DiffRound | MemoryRound;

/**
 * What a game with no quiz keeps in Redis beside the match: one record, the
 * board in play (`match:{id}:board`, field `round`). Every change goes through
 * a compare-and-set of that record, so of two taps that arrive together one
 * is first.
 */
export class BoardState {
  constructor(private readonly r: Redis) {}

  private key(id: string): string {
    return `match:${id}:board`;
  }

  async init(id: string, round: BoardRound) {
    await this.r.hset(this.key(id), 'round', JSON.stringify(round));
    await this.touch(id);
  }

  async round(id: string): Promise<BoardRound | null> {
    const raw = await this.r.hget(this.key(id), 'round');
    return raw ? (JSON.parse(raw) as BoardRound) : null;
  }

  /**
   * Applies `change` to the board; null from it leaves the board as it is.
   * Returns what was stored, or null when nothing was.
   */
  async change(
    id: string,
    change: (round: BoardRound) => BoardRound | null,
  ): Promise<BoardRound | null> {
    // As many tries as a full room tapping at once can need.
    for (let attempt = 0; attempt < 16; attempt++) {
      const raw = await this.r.hget(this.key(id), 'round');
      if (!raw) return null;
      const next = change(JSON.parse(raw) as BoardRound);
      if (!next) return null;
      const ok = await (this.r as CasClient).matchAnswerCas(
        this.key(id),
        'round',
        raw,
        JSON.stringify(next),
      );
      if (ok === 1) return next;
    }
    return null;
  }

  /** Keeps the match alive for another six hours. */
  async touch(id: string) {
    for (const key of [
      `match:${id}`,
      `match:${id}:ctx`,
      `match:${id}:players`,
      `match:${id}:seq`,
      this.key(id),
    ])
      await this.r.expire(key, TTL);
  }

  // ─── A wrong tap's wait ───────────────────────────────────────────

  async freeze(id: string, userId: string, ms: number) {
    await this.r.set(`match:${id}:frozen:${userId}`, '1', 'PX', ms);
  }

  /** What is left of a player's wait, in ms; 0 when they may tap. */
  async frozenFor(id: string, userId: string): Promise<number> {
    return Math.max(0, await this.r.pttl(`match:${id}:frozen:${userId}`));
  }
}
