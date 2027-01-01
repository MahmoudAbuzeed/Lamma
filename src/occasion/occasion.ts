/**
 * «طقم المناسبة»: one private pack made about one person, and the rooms that
 * play it dressed for their day. Bought once, used once.
 */
export const OCCASIONS = [
  'birthday',
  'wedding',
  'graduation',
  'farewell',
  'gathering',
] as const;
export type OccasionKind = (typeof OCCASIONS)[number];

/** Read with `isExplicitlyEnabled`: nothing is sold or dressed while it is off. */
export const OCCASION_FLAG = 'occasion_kit';

export const OCCASION_NAME_MAX = 40;

/** What a room playing the pack is dressed with. */
export interface OccasionView {
  quizId: string;
  occasion: OccasionKind;
  /** Whose day it is. */
  name: string;
  /** Their picture, behind a link that lasts an hour; null without one. */
  photoUrl: string | null;
}

export const isOccasion = (v: string | null): v is OccasionKind =>
  OCCASIONS.includes(v as OccasionKind);
