import type { QuizFormat } from '@prisma/client';

/** Author of every AI-pack quiz; its UNLISTED quizzes are readable only through a pack grant. */
export const LAMMA_AI_EMAIL = 'lamma-ai@system.invalid';
export const LAMMA_AI_USERNAME = 'lamma_ai';
/** Author of the launch catalogue (prisma/seed-system-users.ts). */
export const LAMMA_USERNAME = 'lamma';
/** Lamma's own accounts: what they author is never a player's pack. */
export const HOUSE_USERNAMES = [LAMMA_USERNAME, LAMMA_AI_USERNAME];

/** Bump when the prompts change so verifier notes and audits can be compared across versions. */
export const PACK_PROMPT_VERSION = 2;

/** A pack is READY with at least this many playable items. */
export const PACK_MIN_ITEMS = 2;
/** Catalogue picks per pack; generation only fills the gap below this. */
export const PACK_TARGET_ITEMS = 4;
/** Hard cap on items in a pack. */
export const PACK_MAX_ITEMS = 5;
/** Items in a generated quiz, and the bounds the guard enforces. */
export const PACK_GENERATED_ITEMS = 8;
export const PACK_GENERATED_MIN_ITEMS = 6;
export const PACK_GENERATED_MAX_ITEMS = 10;
/** Text-only formats: no media, so nothing passes through the moderation pipeline. */
export const PACK_FORMATS: QuizFormat[] = ['MULTIPLE_CHOICE', 'CLASSIC'];

export const PACK_THEME_COOLDOWN_DAYS = 14;
export const PACK_PENDING_TIMEOUT_MS = 15 * 60_000;
export const PACK_INFLIGHT_TTL_SEC = 15 * 60;

/** AI packs per day by trust level; admins are unlimited. */
export const PACK_DAILY_LIMIT: Record<number, number> = {
  0: 1,
  1: 2,
  2: 3,
  3: 10,
};
export const PACK_UNLIMITED_DAILY = 20;

/** Subcategory slugs the generator never picks: this content stays human-made. */
export const PACK_THEME_DENYLIST = [
  'quran',
  'seerah',
  'general-religion',
  'modern-arab',
  'celebrities',
  'national-days',
];

/** Open reports on a generated quiz before it is pulled automatically. */
export const PACK_AUTO_REMOVE_REPORTS = 3;

export const PACK_TOKENS = {
  theme: 300,
  generate: 4000,
  verify: 1500,
} as const;
