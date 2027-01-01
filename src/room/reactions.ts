/** Small things one player throws at another, or at the whole room. */
export const REACTION_KINDS = [
  'tomato',
  'heart',
  'laugh',
  'zaghrouta',
] as const;

export type ReactionKind = (typeof REACTION_KINDS)[number];

/** Off unless explicitly on: the app shows its button by the same reading. */
export const REACTIONS_FLAG = 'reactions';

/** Reactions one connection may send: two a second, six in a burst. */
export const REACTION_RATE = { perSecond: 2, burst: 6 } as const;

export function isReactionKind(v: unknown): v is ReactionKind {
  return REACTION_KINDS.includes(v as ReactionKind);
}
