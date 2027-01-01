import type { BoardGame } from '../../mode/mode-rules';
import type { GameKey } from '../../games/games';

/**
 * «سهرة»: the host presses once and four short games follow one another, with
 * one table that runs through them. Each game is an ordinary match; a player
 * takes points from it by their place, so a game with big scores counts no
 * more than one with small ones.
 */
export const EVENING_FLAG = 'room_evening';
/** What `room:start` is given as its mode: a night is no mode, so none is looked up. */
export const EVENING_MODE = 'evening';
export const EVENING_GAMES = 4;
/** What the first places take; everyone after them who scored takes the last. */
export const PLACE_POINTS = [5, 3, 2, 1] as const;
/** From the end of a game to the start of the next: its podium, and the table. */
export const BETWEEN_MS = 20_000;
/** A game the host stopped has no podium to look at. */
export const SKIP_MS = 8_000;

/** Where a room's night is kept in Redis. */
export const eveningKey = (roomId: string) => `room:${roomId}:evening`;

export type EveningKey = GameKey | BoardGame;
export type EveningState = 'playing' | 'between' | 'waiting' | 'done';
/** Why the next game waits for the host instead of starting by itself. */
export type EveningWait = 'not_enough_players' | 'start_failed';

export interface EveningPlace {
  userId: string;
  score: number;
  place: number;
  points: number;
}

export interface EveningGame {
  key: EveningKey;
  matchId: string | null;
  /** Null until the game is over; empty for one that was stopped. */
  places: EveningPlace[] | null;
}

export interface EveningRow {
  userId: string;
  name: string;
  avatarUrl: string | null;
  points: number;
  /** Games this player came first in; they part players level on points. */
  wins: number;
  place: number;
}

export interface Evening {
  id: string;
  state: EveningState;
  /** The game being played or coming next; `games.length` when the night is over. */
  idx: number;
  games: EveningGame[];
  table: EveningRow[];
  /** When the next game starts by itself, in `between`. */
  nextAt: number | null;
  waiting: EveningWait | null;
}

export interface EveningPlayer {
  userId: string;
  name: string;
  avatarUrl: string | null;
  score: number;
}

/** Players level on score share a place, and a player who scored nothing takes nothing. */
export function placesOf(players: EveningPlayer[]): EveningPlace[] {
  return [...players]
    .sort((a, b) => b.score - a.score)
    .map((p) => {
      const place = 1 + players.filter((o) => o.score > p.score).length;
      return {
        userId: p.userId,
        score: p.score,
        place,
        points:
          p.score > 0
            ? PLACE_POINTS[Math.min(place, PLACE_POINTS.length) - 1]
            : 0,
      };
    });
}

/** The table with one more game in it; whoever joined for this game is added. */
export function addPlaces(
  table: EveningRow[],
  players: EveningPlayer[],
  places: EveningPlace[],
): EveningRow[] {
  const rows = new Map(table.map((r) => [r.userId, { ...r }]));
  for (const p of players) {
    const row = rows.get(p.userId) ?? { points: 0, wins: 0 };
    const got = places.find((x) => x.userId === p.userId);
    rows.set(p.userId, {
      userId: p.userId,
      name: p.name,
      avatarUrl: p.avatarUrl,
      points: row.points + (got?.points ?? 0),
      wins: row.wins + (got?.place === 1 && got.points > 0 ? 1 : 0),
      place: 0,
    });
  }
  const sorted = [...rows.values()].sort(
    (a, b) => b.points - a.points || b.wins - a.wins,
  );
  return sorted.map((r) => ({
    ...r,
    place:
      1 +
      sorted.filter(
        (o) =>
          o.points > r.points || (o.points === r.points && o.wins > r.wins),
      ).length,
  }));
}

/**
 * Four of the games that are on, no two alike while there are enough, and
 * never the one a player draws in first: it asks the most of a new room.
 */
export function pickGames(
  on: EveningKey[],
  rng: () => number,
  count = EVENING_GAMES,
): EveningKey[] {
  if (!on.length) return [];
  const deck = on
    .map((key) => ({ key, at: rng() }))
    .sort((a, b) => a.at - b.at)
    .map((d) => d.key);
  const picked = Array.from({ length: count }, (_, i) => deck[i % deck.length]);
  if (picked[0] === 'draw-and-guess') {
    const other = picked.findIndex((k) => k !== 'draw-and-guess');
    if (other > 0) [picked[0], picked[other]] = [picked[other], picked[0]];
  }
  return picked;
}
