import type { MatchKind } from '@prisma/client';
import type { ModeRules } from '../mode/mode-rules';
import type { QuizDocument } from '../quiz/quiz-document';

export type Phase =
  | 'LOBBY'
  | 'STARTING'
  | 'ROUND_INTRO'
  | 'QUESTION'
  | 'LOCKED'
  | 'REVEAL'
  | 'LEADERBOARD'
  | 'PODIUM'
  | 'ENDED'
  | 'PAUSED'
  | 'ABORTED';

export const PHASE_MS = {
  STARTING: 3000,
  ROUND_INTRO: 3000,
  LOCKED: 250,
  REVEAL: 4000,
  LEADERBOARD: 5000,
  PODIUM: 15000,
} as const;
export const ROUND_SIZE = 5;
export const PAUSE_ABORT_MS = 60_000;
export const HOST_CHECK_MS = 15_000;
export const BOT_MIN_DELAY_MS = 1500;

export interface MatchMeta {
  id: string;
  roomId: string;
  quizId: string;
  quizVersion: number;
  modeId: string;
  kind: MatchKind;
  lang: string;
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
}

export interface MatchContext {
  meta: MatchMeta;
  rules: ModeRules;
  doc: QuizDocument;
  itemOrder: string[];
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
