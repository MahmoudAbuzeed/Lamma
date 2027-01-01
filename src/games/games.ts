import type { QuizFormat } from '@prisma/client';

/**
 * The games on the app's games shelf. A game is opened from its own card, so
 * its ruleset is on no list of modes and its pack on no list of quizzes.
 *
 * A game with a `format` plays a question bank of the catalogue
 * (`content/catalog/<slug>`, `"game": "<key>"`): a round is dealt from its
 * pool like a topic's, and the pool starts again once it has been seen.
 */
export const GAME_KEYS = ['where-is-it', 'hidden-picture'] as const;
export type GameKey = (typeof GAME_KEYS)[number];

export interface GameDef {
  key: GameKey;
  /** Read with `isExplicitlyEnabled`: a database that was never seeded keeps it off. */
  flag: string;
  /** The official mode the game is played by; `UNLISTED_MODE_SLUGS` has it. */
  modeSlug: string;
  /** The format of the game's pack. */
  format: QuizFormat;
  solo: boolean;
  room: boolean;
}

export const GAMES: readonly GameDef[] = [
  {
    key: 'where-is-it',
    flag: 'game_where_is_it',
    modeSlug: 'where-is-it',
    format: 'MAP',
    solo: true,
    room: true,
  },
  {
    key: 'hidden-picture',
    flag: 'game_hidden_picture',
    modeSlug: 'hidden-picture',
    format: 'MULTIPLE_CHOICE',
    solo: true,
    room: true,
  },
];

/** Every game pack carries `game:<key>`. */
export const GAME_TAG_PREFIX = 'game:';
export const gameTag = (key: GameKey) => `${GAME_TAG_PREFIX}${key}`;

export const gameByKey = (key: string): GameDef | undefined =>
  GAMES.find((g) => g.key === key);

/**
 * The game a quiz is the pack of. Tags are free text, and UNLISTED is also how
 * a moderator hides a creator's quiz, so the tag alone says nothing: only the
 * catalogue makes a bank (`drawCount`).
 */
export function gameOf(quiz: {
  tags?: string[];
  drawCount?: number | null;
  status?: string;
}): GameDef | null {
  if (quiz.drawCount == null || quiz.status !== 'UNLISTED') return null;
  const tag = quiz.tags?.find((t) => t.startsWith(GAME_TAG_PREFIX));
  return (tag && gameByKey(tag.slice(GAME_TAG_PREFIX.length))) || null;
}

/** A game's ruleset and its pack go together: neither plays with anything else. */
export function playsGame(
  modeSlug: string | null,
  quiz: Parameters<typeof gameOf>[0],
): boolean {
  const pack = gameOf(quiz);
  const rules = GAMES.find((g) => g.modeSlug === modeSlug);
  return (pack?.key ?? null) === (rules?.key ?? null);
}
