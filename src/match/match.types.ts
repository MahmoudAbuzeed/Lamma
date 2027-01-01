import type { MatchKind } from '@prisma/client';
import type { ModeRules } from '../mode/mode-rules';
import type { DifficultyLevel } from '../mode/difficulty';
import type { Item, QuizDocument } from '../quiz/quiz-document';

export type Phase =
  | 'LOBBY'
  | 'STARTING'
  | 'ROUND_INTRO'
  | 'QUESTION'
  | 'LOCKED'
  | 'REVEAL'
  | 'LEADERBOARD'
  | 'FINALE_VOTE'
  | 'FINALE_WAGER'
  | 'AFLAM_PICK'
  | 'AFLAM_ACT'
  | 'AFLAM_RESULT'
  | 'BOARD_PLAY'
  | 'BOARD_RESULT'
  | 'PODIUM'
  | 'ENDED'
  | 'PAUSED'
  | 'ABORTED';

/** The finale vote offers the same three levels a match is played at. */
export type FinaleDifficulty = DifficultyLevel;

/** Where a party finale item lives; `itemIdx` indexes that version's `doc.items`. */
export interface FinaleCandidate {
  quizId: string;
  versionId: string;
  itemIdx: number;
}

/** Party finale: candidates are chosen at start, the item once the vote is in. */
export interface FinaleState {
  candidates: Partial<Record<FinaleDifficulty, FinaleCandidate>>;
  difficulty: FinaleDifficulty | null;
  tally: Record<FinaleDifficulty, number> | null;
  item: Item | null;
  /** The finale quiz's document trimmed to the one item (answer keys, media, pool). */
  doc: QuizDocument | null;
}

export const PHASE_MS = {
  STARTING: 3000,
  ROUND_INTRO: 3000,
  /**
   * The longest wait for an item with a picture or a sound. Everyone's `match:media_ready`
   * still opens the question at once, so only a player whose picture is slow makes it longer.
   */
  ROUND_INTRO_MEDIA: 8000,
  LOCKED: 250,
  REVEAL: 4000,
  LEADERBOARD: 5000,
  PODIUM: 15000,
} as const;
/**
 * Aflam. PREP: the actor reads the title for this long before the stage clock
 * runs. ACTOR_GRACE: how long an actor whose socket dropped may be away
 * before the turn is given up. RESUME: the countdown before a paused match
 * goes on, so the players who are a moment behind are back for their turn.
 */
export const AFLAM_MS = { PREP: 5000, ACTOR_GRACE: 15_000, RESUME: 5000 };
export const ROUND_SIZE = 5;
export const PAUSE_ABORT_MS = 60_000;
export const HOST_CHECK_MS = 15_000;
export const BOT_MIN_DELAY_MS = 1500;

export interface MatchMeta {
  id: string;
  roomId: string;
  /** Empty for a match that plays no quiz (Aflam, a board game). */
  quizId: string;
  quizVersion: number;
  modeId: string;
  kind: MatchKind;
  lang: string;
  /** The resolved level; `MatchContext.rules` already has it applied. */
  difficulty: DifficultyLevel;
  /** Azure voice id from the room settings; the locale default when unset. */
  hostVoice?: string;
  hostUserId: string;
  itemCount: number;
  phase: Phase;
  phaseSeq: number;
  phaseStartedAt: number;
  phaseEndsAt: number;
  itemIdx: number;
  roundIdx: number;
  pausedAt: number;
  /** Phase the match was in when it paused; decides where a reconnect resumes. */
  pausedPhase?: Phase;
}

export interface PlayerState {
  userId: string;
  name: string;
  avatarUrl: string | null;
  role: 'PLAYER' | 'SPECTATOR';
  team: number | null;
  connected: boolean;
  isBot: boolean;
  joinedAtItem: number;
  score: number;
  streak: number;
  bestStreak: number;
  lives: number;
  eliminated: boolean;
  lockedOut: boolean;
  wager: number;
  correct: number;
  answered: number;
  /** Party: confidence value spent per item index. */
  picks?: Record<string, number>;
  /** Party: the finale bet taken from this player for sending no answer (0.37.0). */
  finaleForfeit?: number;
  /** Trivia Bingo: this player's card (pool option ids), marks and completed lines. */
  card?: string[];
  marked?: string[];
  bingoLines?: number;
}

export interface StoredAnswer {
  answerId: string;
  payload: unknown;
  serverMs: number;
  isCorrect: boolean;
  closeness: number;
  points: number;
  streakAfter: number;
  /** Party: the stake this answer was scored against (pick or finale bet). */
  wager?: number;
  overriddenBy?: string;
}

export interface MatchContext {
  meta: MatchMeta;
  rules: ModeRules;
  doc: QuizDocument;
  itemOrder: string[];
  finale?: FinaleState | null;
  /** The quiz is a question bank: the questions asked count toward the players' views of it. */
  bank?: boolean;
}

export interface Standing {
  userId: string;
  name: string;
  avatarUrl: string | null;
  score: number;
  rank: number;
  team: number | null;
  streak: number;
  eliminated: boolean;
  isBot: boolean;
}
