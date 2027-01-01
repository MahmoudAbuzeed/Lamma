import type Redis from 'ioredis';
import type { EyeDeal } from '../../boards/quick-eye';
import type { InkOp } from '../../boards/draw';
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

export interface DrawRound extends RoundBase {
  game: 'draw-and-guess';
  /** For each turn of the match, its word and the one it can be changed for. */
  words: Array<[string, string]>;
  /** The word being drawn, by its id, and whether it is the second of the two. */
  word: string;
  changed: boolean;
  drawer: string | null;
  /** The seats, in the order they draw. */
  order: string[];
  /** Who guessed it, and the points it gave them. */
  guessed: Record<string, number>;
}

/** What a report needs of a drawing once its turn is over. */
export interface DrawingInfo {
  drawer: string;
  word: string;
}

export type BoardRound = EyeRound | DiffRound | MemoryRound | DrawRound;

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

  // ─── The drawing of a turn ────────────────────────────────────────

  private inkKey(id: string, idx: number): string {
    return `match:${id}:ink:${idx}`;
  }

  /** A clean sheet, and whose it is: a report may come after the turn. */
  async openInk(id: string, idx: number, info: DrawingInfo) {
    const key = this.inkKey(id, idx);
    await this.r
      .multi()
      .del(key, `${key}:size`)
      .set(`${key}:info`, JSON.stringify(info), 'EX', TTL)
      .exec();
  }

  async drawing(id: string, idx: number): Promise<DrawingInfo | null> {
    const raw = await this.r.get(`${this.inkKey(id, idx)}:info`);
    return raw ? (JSON.parse(raw) as DrawingInfo) : null;
  }

  /** Adds to the drawing; false when the sheet holds no more. */
  async addInk(
    id: string,
    idx: number,
    op: InkOp,
    size: number,
    max: { ops: number; numbers: number },
  ): Promise<boolean> {
    const key = this.inkKey(id, idx);
    // What a wiped sheet held is free again.
    if ('clear' in op) {
      await this.r.del(key, `${key}:size`);
      return true;
    }
    const [ops, used] = await Promise.all([
      this.r.llen(key),
      this.r.get(`${key}:size`),
    ]);
    if (ops >= max.ops || Number(used ?? 0) + size > max.numbers) return false;
    await this.r
      .multi()
      .rpush(key, JSON.stringify(op))
      .incrby(`${key}:size`, size)
      .expire(key, TTL)
      .expire(`${key}:size`, TTL)
      .exec();
    return true;
  }

  async ink(id: string, idx: number): Promise<InkOp[]> {
    const raw = await this.r.lrange(this.inkKey(id, idx), 0, -1);
    return raw.map((op) => JSON.parse(op) as InkOp);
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
