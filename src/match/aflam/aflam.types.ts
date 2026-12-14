import type { DifficultyLevel } from '../../mode/difficulty';

export type AflamTeam = 0 | 1;
export type AflamKind = 'film' | 'play' | 'series';
export type AflamOrigin = 'arab' | 'foreign';
/**
 * How a turn ended. `forfeit`: it was not played, because nobody of the team
 * was there to act or the actor left the stage.
 */
export type AflamOutcome = 'guessed' | 'timeout' | 'passed' | 'forfeit';
/** Where a turn's title came from: Lamma's list, the picker's keyboard, or the server. */
export type AflamSource = 'list' | 'typed' | 'auto';

/** One entry of content/aflam/titles.json. */
export interface AflamTitle {
  id: string;
  title: string;
  /** Other spellings a typed guess may use (the English name of a foreign film). */
  aliases?: string[];
  kind: AflamKind;
  origin: AflamOrigin;
  level: DifficultyLevel;
}

/** What guessers may be told about a title they have not guessed yet. */
export interface AflamHint {
  kind: AflamKind;
  origin: AflamOrigin | null;
  words: number;
}

/** The title on stage. Never sent whole to the acting team's guessers before the result. */
export interface AflamPick {
  title: string;
  aliases: string[];
  kind: AflamKind;
  origin: AflamOrigin | null;
  /** The list entry, when the title came from the list. */
  titleId: string | null;
  source: AflamSource;
  /** Null when the server chose. */
  pickedBy: string | null;
}

/**
 * The turn in play, kept in Redis as one record from its AFLAM_PICK to its
 * AFLAM_RESULT and changed only by compare-and-set.
 */
export interface AflamTurn {
  turnIdx: number;
  /**
   * The phaseSeq the turn was entered from. A turn played again after a pause
   * has a later one, which is how its old record is told from the new.
   */
  epoch: number;
  team: AflamTeam;
  /** Null when nobody of the team was there to act. */
  actorUserId: string | null;
  /** The title ids on offer to the picking team now. */
  suggested: string[];
  /** Every title id offered in this turn, the ones shuffled away included. */
  offered: string[];
  reshuffles: number;
  pick: AflamPick | null;
  outcome: AflamOutcome | null;
  guessedBy: string | null;
  /** Milliseconds on stage until the turn ended. */
  ms: number;
}

/** A finished turn as the podium and the awards read it. */
export interface AflamTurnSummary {
  turnIdx: number;
  team: AflamTeam;
  actorUserId: string | null;
  title: string | null;
  source: AflamSource | null;
  outcome: AflamOutcome;
  guessedBy: string | null;
  ms: number;
}
