import type { Locale } from '../i18n';
import type { BoardGame } from '../mode/mode-rules';
import type { GameKey } from './games';

/**
 * Extra sets of the games: the same game with content of its own. They are
 * premium, like a premium pack: a player alone needs the plan, and the host's
 * plan opens them to the whole room.
 *
 * A set of a game that plays a pack is a pack of its own (`"set": "<key>"` in
 * its `quiz.json`), so a round of it is asked for by its quiz id. A set of a
 * game with no quiz is the items of `content/boards` that name it.
 */
export type SetGame =
  GameKey | Extract<BoardGame, 'spot-the-difference' | 'draw-and-guess'>;

export interface GameSet {
  key: string;
  game: SetGame;
  name: Record<Locale, string>;
  solo: boolean;
  room: boolean;
}

/** Read with `isExplicitlyEnabled`. */
export const GAME_SETS_FLAG = 'game_sets';

export const GAME_SETS: readonly GameSet[] = [
  {
    key: 'egypt',
    game: 'where-is-it',
    name: { 'ar-EG': 'لفّة في مصر', ar: 'جولة في مصر', en: 'Around Egypt' },
    solo: true,
    room: true,
  },
  {
    key: 'food',
    game: 'hidden-picture',
    name: { 'ar-EG': 'أكل وشرب', ar: 'طعام وشراب', en: 'Food and drink' },
    solo: true,
    room: true,
  },
  {
    key: 'market',
    game: 'spot-the-difference',
    name: { 'ar-EG': 'يوم في السوق', ar: 'يوم في السوق', en: 'Market day' },
    solo: true,
    room: true,
  },
  {
    // Alone the game is made of doodles, and there are none of these words.
    key: 'masri',
    game: 'draw-and-guess',
    name: {
      'ar-EG': 'كلام ولاد البلد',
      ar: 'كلمات من الحارة المصرية',
      en: 'Egyptian life',
    },
    solo: false,
    room: true,
  },
];

export const SET_TAG_PREFIX = 'set:';
export const setTag = (key: string) => `${SET_TAG_PREFIX}${key}`;
/** On every pack that is a set, so the game's own pack can be told from them. */
export const SET_TAGS = GAME_SETS.map((s) => setTag(s.key));

export const gameSet = (
  game: string,
  key: string | null | undefined,
): GameSet | undefined =>
  GAME_SETS.find((s) => s.game === game && s.key === key);
