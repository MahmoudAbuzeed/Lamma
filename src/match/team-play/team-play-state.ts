import type Redis from 'ioredis';
import { TEAM_SIDES, isTeamSide } from './team-play';
import type {
  Suggestion,
  TeamAnswer,
  TeamSide,
  TeamState,
} from './team-play.types';

const TTL = 6 * 3600;

type CasClient = Redis & {
  matchAnswerCas: (key: string, ...args: string[]) => Promise<number>;
};

const parse = <T>(raw: string | null | undefined): T | null =>
  raw ? (JSON.parse(raw) as T) : null;

/**
 * What a match the teams answer together keeps in Redis beside the engine's
 * own state: the two teams (`match:{id}:teams`: seat order, each side's name,
 * captain and totals, every total its own field so a score and a change of
 * captain never overwrite each other), what the members proposed for a
 * question (`match:{id}:sug:{itemIdx}`) and each side's one answer to it
 * (`match:{id}:tanswers:{itemIdx}`, first write wins).
 */
export class TeamPlayState {
  constructor(private readonly r: Redis) {}

  private key(id: string): string {
    return `match:${id}:teams`;
  }

  private sugKey(id: string, itemIdx: number): string {
    return `match:${id}:sug:${itemIdx}`;
  }

  private answersKey(id: string, itemIdx: number): string {
    return `match:${id}:tanswers:${itemIdx}`;
  }

  async init(
    id: string,
    o: {
      order: string[];
      teams: Array<{
        team: TeamSide;
        name: string | null;
        captainId: string | null;
      }>;
    },
  ) {
    const fields: Record<string, string> = { order: JSON.stringify(o.order) };
    for (const t of o.teams) {
      fields[`name:${t.team}`] = t.name ?? '';
      fields[`captain:${t.team}`] = t.captainId ?? '';
    }
    await this.r.hset(this.key(id), fields);
    await this.r.expire(this.key(id), TTL);
  }

  async order(id: string): Promise<string[]> {
    return parse<string[]>(await this.r.hget(this.key(id), 'order')) ?? [];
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
          : (await (this.r as CasClient).matchAnswerCas(
              this.key(id),
              'order',
              raw,
              next,
            )) === 1;
      if (stored) return;
    }
  }

  async teams(id: string): Promise<TeamState[]> {
    const h = await this.r.hgetall(this.key(id));
    const n = (field: string) => Number(h[field] ?? 0) || 0;
    return TEAM_SIDES.map((team) => ({
      team,
      name: h[`name:${team}`] || null,
      captainId: h[`captain:${team}`] || null,
      score: n(`score:${team}`),
      streak: n(`streak:${team}`),
      bestStreak: n(`best:${team}`),
      correct: n(`correct:${team}`),
      answered: n(`answered:${team}`),
      ms: n(`ms:${team}`),
    }));
  }

  async captainOf(id: string, team: TeamSide): Promise<string | null> {
    return (await this.r.hget(this.key(id), `captain:${team}`)) || null;
  }

  async setCaptain(id: string, team: TeamSide, userId: string) {
    await this.r.hset(this.key(id), `captain:${team}`, userId);
  }

  /** Adds one answer to a side's totals. One writer at a time: a side answers once per question. */
  async applyAnswer(
    id: string,
    team: TeamSide,
    a: { points: number; streakAfter: number; isCorrect: boolean; ms: number },
  ) {
    const best = Number(await this.r.hget(this.key(id), `best:${team}`)) || 0;
    const multi = this.r.multi();
    multi.hincrby(this.key(id), `score:${team}`, Math.round(a.points));
    multi.hincrby(this.key(id), `answered:${team}`, 1);
    multi.hset(this.key(id), `streak:${team}`, String(a.streakAfter));
    if (a.streakAfter > best)
      multi.hset(this.key(id), `best:${team}`, String(a.streakAfter));
    if (a.isCorrect) {
      multi.hincrby(this.key(id), `correct:${team}`, 1);
      multi.hincrby(this.key(id), `ms:${team}`, Math.round(a.ms));
    }
    await multi.exec();
  }

  async resetStreak(id: string, team: TeamSide) {
    await this.r.hset(this.key(id), `streak:${team}`, '0');
  }

  // ─── Suggestions ──────────────────────────────────────────────────

  /** A member's proposal for the question; a later one replaces it. */
  async suggest(id: string, itemIdx: number, userId: string, s: Suggestion) {
    const key = this.sugKey(id, itemIdx);
    await this.r.hset(key, userId, JSON.stringify(s));
    await this.r.expire(key, TTL);
  }

  async suggestions(
    id: string,
    itemIdx: number,
  ): Promise<Record<string, Suggestion>> {
    const h = await this.r.hgetall(this.sugKey(id, itemIdx));
    return Object.fromEntries(
      Object.entries(h).map(([k, v]) => [k, JSON.parse(v) as Suggestion]),
    );
  }

  async dropSuggestion(id: string, itemIdx: number, userId: string) {
    await this.r.hdel(this.sugKey(id, itemIdx), userId);
  }

  // ─── Team answers ─────────────────────────────────────────────────

  /** First write wins; returns the stored answer and whether this call stored it. */
  async putAnswer(
    id: string,
    itemIdx: number,
    team: TeamSide,
    answer: TeamAnswer,
  ): Promise<{ stored: boolean; existing: TeamAnswer }> {
    const key = this.answersKey(id, itemIdx);
    const ok = await this.r.hsetnx(key, String(team), JSON.stringify(answer));
    await this.r.expire(key, TTL);
    if (ok === 1) return { stored: true, existing: answer };
    const existing = JSON.parse(
      (await this.r.hget(key, String(team))) as string,
    ) as TeamAnswer;
    return { stored: false, existing };
  }

  async answers(
    id: string,
    itemIdx: number,
  ): Promise<Partial<Record<TeamSide, TeamAnswer>>> {
    const h = await this.r.hgetall(this.answersKey(id, itemIdx));
    const out: Partial<Record<TeamSide, TeamAnswer>> = {};
    for (const [k, v] of Object.entries(h)) {
      const team = Number(k);
      if (isTeamSide(team)) out[team] = JSON.parse(v) as TeamAnswer;
    }
    return out;
  }
}
