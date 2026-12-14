import { normalize } from '../../answer-match/normalize';
import type { AyahIndex } from '../../content-policy/ayah';
import { checkContent } from '../../content-policy/content-policy';
import { cleanText, isAflamTeam, teamSizes } from '../aflam/aflam-turns';
import type {
  Suggestion,
  TeamAward,
  TeamColor,
  TeamInfo,
  TeamRow,
  TeamSide,
  TeamState,
} from './team-play.types';

export const TEAM_SIDES: readonly TeamSide[] = [0, 1];
export const TEAM_COLORS: readonly TeamColor[] = ['red', 'blue'];
export const TEAM_NAME_MAX = 24;

export function isTeamSide(v: unknown): v is TeamSide {
  return isAflamTeam(v);
}

/** True when each side has someone to answer for it. */
export function sidesCanPlay(teams: Record<string, TeamSide>): boolean {
  return teamSizes(teams).every((n) => n >= 1);
}

/**
 * Every player on a side at random, the sides level or one apart; which side
 * gets the odd player is drawn too.
 */
export function shuffleSides(
  userIds: string[],
  rng: () => number = Math.random,
): Record<string, TeamSide> {
  const order = [...userIds];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const first = rng() < 0.5 ? 0 : 1;
  const teams: Record<string, TeamSide> = {};
  order.forEach((userId, i) => {
    teams[userId] = ((i + first) % 2) as TeamSide;
  });
  return teams;
}

/**
 * The captain of `team`: the one it chose while they still sit on it, else
 * its first member in seat order. `present` (the connected players, when a
 * match needs someone who can answer) is preferred, not required.
 */
export function captainOf(
  order: string[],
  teams: Record<string, TeamSide>,
  team: TeamSide,
  chosen?: string | null,
  present?: ReadonlySet<string>,
): string | null {
  const members = order.filter((userId) => teams[userId] === team);
  if (!members.length) return null;
  const here = present ? members.filter((id) => present.has(id)) : members;
  const pool = here.length ? here : members;
  return chosen && pool.includes(chosen) ? chosen : pool[0];
}

/** Both sides as the lobby shows them. */
export function teamInfo(
  order: string[],
  teams: Record<string, TeamSide>,
  stored: { names?: Array<string | null>; captains?: Array<string | null> },
): TeamInfo[] {
  return TEAM_SIDES.map((team) => ({
    team,
    name: stored.names?.[team] || null,
    color: TEAM_COLORS[team],
    captainId: captainOf(order, teams, team, stored.captains?.[team]),
  }));
}

export interface CaptainCandidate {
  userId: string;
  role: 'PLAYER' | 'SPECTATOR';
  team: number | null;
  connected: boolean;
  lockedOut: boolean;
}

/**
 * Who takes the armband when the captain cannot lock: the first teammate in
 * seat order who is connected and still has a say on this question. Null
 * when there is nobody, and the captain keeps it.
 */
export function nextCaptain(
  order: string[],
  players: CaptainCandidate[],
  team: TeamSide,
  except: string,
): string | null {
  const candidates = bySeat(order, players).filter(
    (p) =>
      p.role === 'PLAYER' &&
      p.team === team &&
      p.connected &&
      !p.lockedOut &&
      p.userId !== except,
  );
  return candidates[0]?.userId ?? null;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

/**
 * Two suggestions with the same key are the same answer. Typed text is
 * folded as the answer matcher folds it, so «القاهره» and «القاهرة» are one
 * vote; every other payload is compared as it was sent.
 */
export function suggestionKey(payload: unknown): string {
  const p = (payload ?? {}) as Record<string, unknown>;
  if (typeof p.text === 'string') return `text:${normalize(p.text)}`;
  return stable(payload);
}

export interface TeamPick {
  userId: string;
  payload: unknown;
  ms: number;
  /** How many members proposed this answer. */
  votes: number;
}

/**
 * The answer a team that never locked is held to: the one most of its members
 * proposed. Level answers go to the captain's, else to the one proposed
 * first. It is sent in the name of the captain when they proposed it, else of
 * whoever proposed it first. Null when nobody proposed anything.
 */
export function pickTeamAnswer(
  suggestions: Record<string, Suggestion>,
  captainId: string | null,
): TeamPick | null {
  const groups = new Map<
    string,
    Array<{ userId: string; suggestion: Suggestion }>
  >();
  for (const [userId, suggestion] of Object.entries(suggestions)) {
    const key = suggestionKey(suggestion.payload);
    const group = groups.get(key) ?? [];
    group.push({ userId, suggestion });
    groups.set(key, group);
  }
  let best: Array<{ userId: string; suggestion: Suggestion }> | null = null;
  const firstAt = (g: Array<{ suggestion: Suggestion }>) =>
    Math.min(...g.map((x) => x.suggestion.ms));
  const hasCaptain = (g: Array<{ userId: string }>) =>
    g.some((x) => x.userId === captainId);
  for (const group of groups.values()) {
    if (
      !best ||
      group.length > best.length ||
      (group.length === best.length &&
        (hasCaptain(group) !== hasCaptain(best)
          ? hasCaptain(group)
          : firstAt(group) < firstAt(best)))
    )
      best = group;
  }
  if (!best) return null;
  const by =
    best.find((x) => x.userId === captainId) ??
    [...best].sort((a, b) => a.suggestion.ms - b.suggestion.ms)[0];
  return {
    userId: by.userId,
    payload: by.suggestion.payload,
    ms: by.suggestion.ms,
    votes: best.length,
  };
}

/** Negative when `a` is ahead: points, best streak, correct answers, then speed. */
export function compareTeams(a: TeamState, b: TeamState): number {
  return (
    b.score - a.score ||
    b.bestStreak - a.bestStreak ||
    b.correct - a.correct ||
    a.ms - b.ms
  );
}

/** 1 for the side ahead and 2 for the other; both 1 when nothing separates them. */
export function rankOfTeam(team: TeamSide, states: TeamState[]): number {
  const mine = states.find((s) => s.team === team);
  if (!mine) return states.length ? 2 : 1;
  return states.some((s) => s.team !== team && compareTeams(s, mine) < 0)
    ? 2
    : 1;
}

/** The side that won; null for a draw. */
export function winnerOf(states: TeamState[]): TeamSide | null {
  const first = states.filter((s) => rankOfTeam(s.team, states) === 1);
  return first.length === 1 ? first[0].team : null;
}

export interface TeamSeat {
  userId: string;
  name: string;
  avatarUrl: string | null;
  role: 'PLAYER' | 'SPECTATOR';
  team: number | null;
  streak: number;
  eliminated: boolean;
  isBot: boolean;
}

/** Players in the order they were seated; one with no seat yet comes last. */
export function bySeat<T extends { userId: string }>(
  order: string[],
  players: T[],
): T[] {
  const seat = (userId: string) => {
    const at = order.indexOf(userId);
    return at === -1 ? order.length : at;
  };
  return [...players].sort((a, b) => seat(a.userId) - seat(b.userId));
}

/** Both sides in their own order, each with its points, rank and players. */
export function teamTable(states: TeamState[], players: TeamSeat[]): TeamRow[] {
  return TEAM_SIDES.map((team) => {
    const s = states.find((x) => x.team === team);
    return {
      team,
      name: s?.name ?? null,
      color: TEAM_COLORS[team],
      captainId: s?.captainId ?? null,
      score: s?.score ?? 0,
      rank: rankOfTeam(team, states),
      streak: s?.streak ?? 0,
      members: players
        .filter((p) => p.role === 'PLAYER' && p.team === team)
        .map((p) => p.userId),
    };
  });
}

/**
 * The players ranked by side. A member carries the team's points, rank and
 * streak: nobody scores alone in a match the teams answer together.
 */
export function teamStandings(
  players: TeamSeat[],
  table: TeamRow[],
): Array<{
  userId: string;
  name: string;
  avatarUrl: string | null;
  score: number;
  rank: number;
  team: number | null;
  streak: number;
  eliminated: boolean;
  isBot: boolean;
}> {
  const row = (team: number | null) => table.find((t) => t.team === team);
  return players
    .filter((p) => p.role === 'PLAYER')
    .map((p) => ({
      userId: p.userId,
      name: p.name,
      avatarUrl: p.avatarUrl,
      score: row(p.team)?.score ?? 0,
      rank: row(p.team)?.rank ?? table.length,
      team: p.team,
      streak: row(p.team)?.streak ?? 0,
      eliminated: p.eliminated,
      isBot: p.isBot,
    }))
    .sort((a, b) => a.rank - b.rank || (a.team ?? 0) - (b.team ?? 0));
}

export type TeamNameProblem = 'length' | 'policy';

/** A name as it is stored: one space between words; empty asks for the default. */
export function cleanTeamName(raw: unknown): string {
  return cleanText(raw);
}

/** Why a team may not carry this name; null when it may. */
export function teamNameProblem(
  name: string,
  index: AyahIndex,
): TeamNameProblem | null {
  if (!name || name.length > TEAM_NAME_MAX) return 'length';
  return checkContent({ title: name }, index).blocked.length ? 'policy' : null;
}

/** One question as the awards read it. */
export interface TeamItemRecord {
  /** Each member's last suggestion and whether it was right. */
  suggestions: Array<{ userId: string; isCorrect: boolean }>;
  /** Whether each side's answer was right; absent for a side with none. */
  answers: Partial<Record<TeamSide, boolean>>;
}

/**
 * The podium's awards: who proposed the most right answers, who was right
 * most often while their team's answer was not, and whose proposals were the
 * most accurate (percent, three or more proposals). A captain's lock counts
 * as their proposal.
 */
export function teamAwards(
  players: Array<{ userId: string; name: string; team: number | null }>,
  items: TeamItemRecord[],
): TeamAward[] {
  const byId = new Map(players.map((p) => [p.userId, p]));
  const right = new Map<string, number>();
  const total = new Map<string, number>();
  const unheard = new Map<string, number>();
  const bump = (m: Map<string, number>, id: string) =>
    m.set(id, (m.get(id) ?? 0) + 1);
  for (const item of items)
    for (const s of item.suggestions) {
      const p = byId.get(s.userId);
      if (!p) continue;
      bump(total, s.userId);
      if (!s.isCorrect) continue;
      bump(right, s.userId);
      if (isTeamSide(p.team) && item.answers[p.team] !== true)
        bump(unheard, s.userId);
    }
  // Level players are named in seat order, so a podium reads the same twice.
  const seatOf = new Map(players.map((p, i) => [p.userId, i]));
  const byValue = (
    a: readonly [string, number],
    b: readonly [string, number],
  ) => b[1] - a[1] || (seatOf.get(a[0]) ?? 0) - (seatOf.get(b[0]) ?? 0);
  const top = (m: Map<string, number>, min: number) =>
    [...m.entries()].filter(([, n]) => n >= min).sort(byValue)[0];
  const out: TeamAward[] = [];
  const award = (key: TeamAward['key'], userId: string, value: number) =>
    out.push({ key, userId, name: byId.get(userId)?.name ?? '', value });
  const brain = top(right, 2);
  if (brain) award('team_brain', brain[0], brain[1]);
  const quiet = top(unheard, 1);
  if (quiet) award('unheard', quiet[0], quiet[1]);
  const sharp = [...total.entries()]
    .filter(([, n]) => n >= 3)
    .map(([id, n]) => [id, (right.get(id) ?? 0) / n] as const)
    .sort(byValue)[0];
  if (sharp) award('sharpshooter', sharp[0], Math.round(100 * sharp[1]));
  return out;
}
