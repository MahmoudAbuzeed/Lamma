/** How long a reset one player asked for waits for the other's answer. */
export const RESET_REQUEST_TTL_MS = 7 * 24 * 3_600_000;

/** How a match both players finished went for the one asking. */
export type HeadToHeadOutcome = 'WIN' | 'LOSS' | 'DRAW' | 'TOGETHER';

export interface HeadToHeadRecord {
  /** Every counted match: `wins + losses + draws + together`. */
  played: number;
  wins: number;
  losses: number;
  draws: number;
  /** Matches the two finished on the same team. */
  together: number;
  lastPlayedAt: Date | null;
}

export const EMPTY_RECORD: HeadToHeadRecord = {
  played: 0,
  wins: 0,
  losses: 0,
  draws: 0,
  together: 0,
  lastPlayedAt: null,
};

/** The two ids in one fixed order, so a pair has one row whoever asks. */
export function pairOf(
  a: string,
  b: string,
): { userLowId: string; userHighId: string } {
  return a < b
    ? { userLowId: a, userHighId: b }
    : { userLowId: b, userHighId: a };
}

/** The oldest request time that still waits at `now`. */
export function resetRequestCutoff(now: Date): Date {
  return new Date(now.getTime() - RESET_REQUEST_TTL_MS);
}

export interface ResetRequestRow {
  resetRequestedById: string | null;
  resetRequestedAt: Date | null;
}

export interface PendingReset {
  requestedBy: string;
  byMe: boolean;
  requestedAt: Date;
  expiresAt: Date;
}

/** The reset still waiting for an answer, as `me` sees it; null when none is or it ran out. */
export function pendingReset(
  row: ResetRequestRow | null | undefined,
  me: string,
  now: Date,
): PendingReset | null {
  if (!row?.resetRequestedById || !row.resetRequestedAt) return null;
  if (row.resetRequestedAt <= resetRequestCutoff(now)) return null;
  return {
    requestedBy: row.resetRequestedById,
    byMe: row.resetRequestedById === me,
    requestedAt: row.resetRequestedAt,
    expiresAt: new Date(row.resetRequestedAt.getTime() + RESET_REQUEST_TTL_MS),
  };
}

/** The same record from the other player's side. */
export function mirrored(r: HeadToHeadRecord): HeadToHeadRecord {
  return { ...r, wins: r.losses, losses: r.wins };
}
