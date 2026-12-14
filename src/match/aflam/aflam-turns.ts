import { DEFAULT_MATCH, matchTyped } from '../../answer-match/normalize';
import type { AyahIndex } from '../../content-policy/ayah';
import { checkContent } from '../../content-policy/content-policy';
import type {
  AflamHint,
  AflamKind,
  AflamOrigin,
  AflamTeam,
  AflamTurnSummary,
} from './aflam.types';

export const AFLAM_KINDS: readonly AflamKind[] = ['film', 'play', 'series'];
export const AFLAM_ORIGINS: readonly AflamOrigin[] = ['arab', 'foreign'];

export function isAflamKind(v: unknown): v is AflamKind {
  return AFLAM_KINDS.includes(v as AflamKind);
}

export function isAflamOrigin(v: unknown): v is AflamOrigin {
  return AFLAM_ORIGINS.includes(v as AflamOrigin);
}

/** An actor and at least one teammate to guess. */
export const MIN_TEAM_SIZE = 2;
/** Titles a picking team is offered at a time, and how often it may ask for others. */
export const SUGGESTION_COUNT = 6;
export const RESHUFFLE_LIMIT = 3;
/** Turns in a row that nobody touched before the match stops by itself. */
export const IDLE_TURNS_LIMIT = 6;
export const TITLE_LENGTH = { min: 2, max: 60 } as const;
export const GUESS_MAX_LENGTH = 80;

const other = (team: AflamTeam): AflamTeam => (team === 0 ? 1 : 0);

export function isAflamTeam(v: unknown): v is AflamTeam {
  return v === 0 || v === 1;
}

/** How many players each side holds. */
export function teamSizes(teams: Record<string, AflamTeam>): [number, number] {
  const sizes: [number, number] = [0, 0];
  for (const team of Object.values(teams)) sizes[team] += 1;
  return sizes;
}

/** The side a newcomer joins; the first team when they are level. */
export function smallerTeam(teams: Record<string, AflamTeam>): AflamTeam {
  const [a, b] = teamSizes(teams);
  return b < a ? 1 : 0;
}

/**
 * Every player on a side: a side chosen in the lobby is kept, and the players
 * who chose none fill the smaller team in seat order.
 */
export function assignTeams(
  order: string[],
  chosen: Record<string, unknown>,
): Record<string, AflamTeam> {
  const teams: Record<string, AflamTeam> = {};
  for (const userId of order) {
    const side = chosen[userId];
    if (isAflamTeam(side)) teams[userId] = side;
  }
  for (const userId of order)
    if (!(userId in teams)) teams[userId] = smallerTeam(teams);
  return teams;
}

/** True when both sides can field an actor and a guesser. */
export function teamsCanPlay(teams: Record<string, AflamTeam>): boolean {
  return teamSizes(teams).every((n) => n >= MIN_TEAM_SIZE);
}

/** Teams take turns; `first` acts in turn 0. */
export function teamOfTurn(turnIdx: number, first: AflamTeam): AflamTeam {
  return turnIdx % 2 === 0 ? first : other(first);
}

export function opponentOf(team: AflamTeam): AflamTeam {
  return other(team);
}

export interface ActorCandidate {
  userId: string;
  role: 'PLAYER' | 'SPECTATOR';
  team: number | null;
  connected: boolean;
  /** Turns this player has acted. */
  answered: number;
}

/**
 * Who goes on stage for `team`: the connected player who has acted least, so
 * everyone acts in rotation and a player who dropped is passed over. Seat
 * order breaks ties; null when nobody of the team is connected.
 */
export function nextActor(
  order: string[],
  players: ActorCandidate[],
  team: AflamTeam,
): string | null {
  const seat = (userId: string) => {
    const at = order.indexOf(userId);
    return at === -1 ? order.length : at;
  };
  const candidates = players
    .filter((p) => p.role === 'PLAYER' && p.team === team && p.connected)
    .sort((a, b) => a.answered - b.answered || seat(a.userId) - seat(b.userId));
  return candidates[0]?.userId ?? null;
}

export type AflamPart = 'actor' | 'guesser' | 'picker' | 'watcher';

/**
 * What a member does in a turn: the actor, a teammate who guesses, a member
 * of the other side (who names the title and knows it), or someone watching.
 */
export function partIn(
  player: { userId: string; role: 'PLAYER' | 'SPECTATOR'; team: number | null },
  turn: { team: AflamTeam; actorUserId: string | null },
): AflamPart {
  if (player.role !== 'PLAYER' || !isAflamTeam(player.team)) return 'watcher';
  if (player.userId === turn.actorUserId) return 'actor';
  return player.team === turn.team ? 'guesser' : 'picker';
}

/** The members of `team` who play, in no particular order. */
export function membersOf(
  players: Array<{
    userId: string;
    role: 'PLAYER' | 'SPECTATOR';
    team: number | null;
  }>,
  team: AflamTeam,
): string[] {
  return players
    .filter((p) => p.role === 'PLAYER' && p.team === team)
    .map((p) => p.userId);
}

/**
 * True when the last `limit` turns were all left alone: the server named the
 * title (or nobody was there to act) and the time ran out untouched.
 */
export function isIdleRun(
  turns: Array<Pick<AflamTurnSummary, 'source' | 'outcome'>>,
  limit: number = IDLE_TURNS_LIMIT,
): boolean {
  if (turns.length < limit) return false;
  return turns
    .slice(-limit)
    .every(
      (t) =>
        (t.source === 'auto' || t.source === null) &&
        (t.outcome === 'timeout' || t.outcome === 'forfeit'),
    );
}

/** Points per side: a guessed title is one point on its actor. */
export function scoresOf(
  players: Array<{
    role: 'PLAYER' | 'SPECTATOR';
    team: number | null;
    score: number;
  }>,
): [number, number] {
  const scores: [number, number] = [0, 0];
  for (const p of players)
    if (p.role === 'PLAYER' && isAflamTeam(p.team)) scores[p.team] += p.score;
  return scores;
}

/**
 * The winner once the match is decided, else null. A team wins by holding the
 * target after both sides have had the same number of turns; level on points
 * there, each side plays one more.
 */
export function winnerOf(
  scores: [number, number],
  turnsPlayed: number,
  targetScore: number,
): AflamTeam | null {
  if (turnsPlayed % 2 !== 0) return null;
  const [a, b] = scores;
  if (a === b || Math.max(a, b) < targetScore) return null;
  return a > b ? 0 : 1;
}

/** 1 for the winning side, 2 for the other; everyone 1 while nobody has won. */
export function rankOf(team: number | null, winner: AflamTeam | null): number {
  return winner === null || team === winner ? 1 : 2;
}

/** The side ahead on points; null while they are level. */
export function leaderOf(scores: [number, number]): AflamTeam | null {
  if (scores[0] === scores[1]) return null;
  return scores[0] > scores[1] ? 0 : 1;
}

export interface AflamSeat {
  userId: string;
  name: string;
  avatarUrl: string | null;
  role: 'PLAYER' | 'SPECTATOR';
  team: number | null;
  score: number;
  streak: number;
  eliminated: boolean;
  isBot: boolean;
}

/** Both sides in their own order, each with its points and its players. */
export function aflamTeams(
  players: AflamSeat[],
): Array<{ team: AflamTeam; score: number; members: string[] }> {
  const scores = scoresOf(players);
  return ([0, 1] as const).map((team) => ({
    team,
    score: scores[team],
    members: players
      .filter((p) => p.role === 'PLAYER' && p.team === team)
      .map((p) => p.userId),
  }));
}

/**
 * The players ranked by side: the winner's side first (the side ahead while
 * the match runs), and inside a side whoever got the most titles across.
 * `score` is a player's own titles; a side's points are in `aflamTeams`.
 */
export function aflamStandings(
  players: AflamSeat[],
  winner: AflamTeam | null,
): Array<Omit<AflamSeat, 'role'> & { rank: number }> {
  const first = winner ?? leaderOf(scoresOf(players));
  return players
    .filter((p) => p.role === 'PLAYER')
    .map(({ role: _role, ...p }) => ({ ...p, rank: rankOf(p.team, first) }))
    .sort((a, b) => a.rank - b.rank || b.score - a.score);
}

/** Runs of whitespace become one space; the ends are trimmed. */
export function cleanText(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
}

/** What guessers may know: the kind, the origin and how many words. */
export function hintOf(t: {
  title: string;
  kind: AflamKind;
  origin: AflamOrigin | null;
}): AflamHint {
  return {
    kind: t.kind,
    origin: t.origin,
    words: cleanText(t.title).split(' ').filter(Boolean).length,
  };
}

/** A typed guess against the title on stage: Arabic folding, one typo forgiven. */
export function judgeGuess(
  text: string,
  title: { title: string; aliases?: string[] },
): boolean {
  return matchTyped(
    text,
    { canonical: title.title, aliases: title.aliases },
    { ...DEFAULT_MATCH, fuzzy: true },
  ).matched;
}

export type TextProblem = 'length' | 'policy';

function refusedByPolicy(text: string, index: AyahIndex): boolean {
  return checkContent({ title: text }, index).blocked.length > 0;
}

/** Why a title a picker typed cannot go on stage; null when it can. */
export function titleProblem(
  title: string,
  index: AyahIndex,
): TextProblem | null {
  if (title.length < TITLE_LENGTH.min || title.length > TITLE_LENGTH.max)
    return 'length';
  return refusedByPolicy(title, index) ? 'policy' : null;
}

/** Why a typed guess is not shown to the room; null when it is. */
export function guessProblem(
  text: string,
  index: AyahIndex,
): TextProblem | null {
  if (!text || text.length > GUESS_MAX_LENGTH) return 'length';
  return refusedByPolicy(text, index) ? 'policy' : null;
}

const XP = { played: 20, won: 30, perTitle: 5, max: 100 } as const;

/** XP for one player: for playing, for winning, and per title they got across. */
export function aflamXp(o: { won: boolean; titles: number }): number {
  return Math.min(
    XP.max,
    XP.played + (o.won ? XP.won : 0) + XP.perTitle * Math.max(0, o.titles),
  );
}

export interface AflamAward {
  key: 'best_actor' | 'quick_scene' | 'sharp_eye';
  userId: string;
  name: string;
  value: number;
}

/**
 * The podium's awards: who got the most titles across, whose title was
 * guessed fastest (milliseconds), and who named the most titles.
 */
export function aflamAwards(
  players: Array<{ userId: string; name: string; score: number }>,
  turns: AflamTurnSummary[],
): AflamAward[] {
  const name = (id: string) => players.find((p) => p.userId === id)?.name ?? '';
  const out: AflamAward[] = [];
  const best = [...players]
    .filter((p) => p.score > 0)
    .sort((a, b) => b.score - a.score)[0];
  if (best)
    out.push({
      key: 'best_actor',
      userId: best.userId,
      name: best.name,
      value: best.score,
    });
  const guessed = turns.filter(
    (t) => t.outcome === 'guessed' && t.actorUserId !== null,
  );
  const quick = [...guessed].sort((a, b) => a.ms - b.ms)[0];
  if (quick?.actorUserId)
    out.push({
      key: 'quick_scene',
      userId: quick.actorUserId,
      name: name(quick.actorUserId),
      value: quick.ms,
    });
  const named = new Map<string, number>();
  for (const t of guessed)
    if (t.guessedBy) named.set(t.guessedBy, (named.get(t.guessedBy) ?? 0) + 1);
  const sharp = [...named.entries()].sort((a, b) => b[1] - a[1])[0];
  if (sharp)
    out.push({
      key: 'sharp_eye',
      userId: sharp[0],
      name: name(sharp[0]),
      value: sharp[1],
    });
  return out;
}
