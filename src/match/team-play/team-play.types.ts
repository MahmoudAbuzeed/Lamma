import type { AflamTeam } from '../aflam/aflam.types';
import type { StoredAnswer } from '../match.types';

/** The two sides of a room: the roster `room:team` fills. */
export type TeamSide = AflamTeam;

export type TeamColor = 'red' | 'blue';

/** A team's running totals in a match; one answer per team and question. */
export interface TeamState {
  team: TeamSide;
  /** The name its captain chose; null shows the default for its colour. */
  name: string | null;
  captainId: string | null;
  score: number;
  streak: number;
  bestStreak: number;
  correct: number;
  answered: number;
  /** Milliseconds its correct answers took, the last tie-break. */
  ms: number;
}

/** What a member proposed for the current question; the last one counts. */
export interface Suggestion {
  payload: unknown;
  /** Milliseconds into the question. */
  ms: number;
}

/** A team's one answer to a question. */
export interface TeamAnswer extends StoredAnswer {
  /** Who locked it: the captain, or whoever proposed it when nobody locked. */
  by: string;
  /** The server sent it when the time ran out. */
  auto: boolean;
}

/** One row of the team table every team event carries. */
export interface TeamRow {
  team: TeamSide;
  name: string | null;
  color: TeamColor;
  captainId: string | null;
  score: number;
  rank: number;
  streak: number;
  members: string[];
}

/** The lobby's view of a side: no scores yet. */
export interface TeamInfo {
  team: TeamSide;
  name: string | null;
  color: TeamColor;
  captainId: string | null;
}

export interface TeamAward {
  key: 'team_brain' | 'unheard' | 'sharpshooter';
  userId: string;
  name: string;
  value: number;
}
