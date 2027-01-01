import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { BOARD_FLAGS } from '../boards/boards';
import { diffPhotos } from '../boards/differences';
import { BOARD_GAMES, type BoardGame } from '../mode/mode-rules';
import { GAMES, gameOf, gameTag, type GameKey } from './games';
import { drawWords } from '../boards/draw';
import type { Locale } from '../i18n';
import {
  GAME_SETS,
  GAME_SETS_FLAG,
  SET_TAG_PREFIX,
  setTag,
  type GameSet,
} from './sets';

/** An extra set of a game: the same game with content of its own. */
export interface SetCard {
  key: string;
  name: string;
  /** The pack it deals from; absent for a game with no quiz, which is asked for by `key`. */
  quizId?: string;
  /** How many pictures or words it has. */
  itemCount: number;
  isPremium: boolean;
  solo: boolean;
  room: boolean;
}

/** One card of the games shelf. */
export interface GameCard {
  key: GameKey;
  mode: { id: string; slug: string };
  /** The pack the game deals its rounds from. */
  quizId: string;
  /** Questions in one round. */
  roundSize: number;
  solo: boolean;
  room: boolean;
  sets: SetCard[];
}

/** A game of the shelf that plays no quiz: the server deals its boards. */
export interface BoardCard {
  key: BoardGame;
  mode: { id: string; slug: string };
  solo: boolean;
  room: boolean;
  sets: SetCard[];
}

const isSetTag = (tag: string) => tag.startsWith(SET_TAG_PREFIX);

const card = (s: GameSet, locale: Locale) => ({
  key: s.key,
  name: s.name[locale],
  isPremium: true,
  solo: s.solo,
  room: s.room,
});

@Injectable()
export class GamesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
  ) {}

  /**
   * The shelf. The games with no pack are a list of their own, because an app
   * that came before them expects a `quizId` on every card of `games`.
   */
  async list(
    locale: Locale,
  ): Promise<{ games: GameCard[]; boards: BoardCard[] }> {
    const [{ games }, boards] = await Promise.all([
      this.packs(locale),
      this.boardGames(locale),
    ]);
    return { games, boards };
  }

  private setsOf(game: string): readonly GameSet[] {
    return this.flags.isExplicitlyEnabled(GAME_SETS_FLAG)
      ? GAME_SETS.filter((s) => s.game === game)
      : [];
  }

  private async boardGames(locale: Locale): Promise<BoardCard[]> {
    const on = BOARD_GAMES.filter(
      (g) =>
        this.flags.isExplicitlyEnabled(BOARD_FLAGS[g]) &&
        (g !== 'spot-the-difference' || diffPhotos().length > 0),
    );
    if (!on.length) return [];
    const modes = await this.prisma.mode.findMany({
      where: { slug: { in: on }, status: 'PUBLISHED' },
      select: { id: true, slug: true },
    });
    return on.flatMap((key) => {
      const mode = modes.find((m) => m.slug === key);
      return mode
        ? [
            {
              key,
              mode: { id: mode.id, slug: key },
              solo: true,
              room: true,
              sets: this.setsOf(key).flatMap((s) => {
                const itemCount =
                  key === 'spot-the-difference'
                    ? diffPhotos(s.key).length
                    : drawWords(s.key).length;
                return itemCount ? [{ ...card(s, locale), itemCount }] : [];
              }),
            },
          ]
        : [];
    });
  }

  /** The games that are on and can be played now, in shelf order. */
  private async packs(locale: Locale): Promise<{ games: GameCard[] }> {
    const on = GAMES.filter((g) => this.flags.isExplicitlyEnabled(g.flag));
    if (!on.length) return { games: [] };
    const [quizzes, modes] = await Promise.all([
      this.prisma.quiz.findMany({
        where: {
          tags: { hasSome: on.map((g) => gameTag(g.key)) },
          drawCount: { not: null },
          status: 'UNLISTED',
          publishedVersion: { gt: 0 },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          tags: true,
          drawCount: true,
          status: true,
          itemCount: true,
          isPremium: true,
        },
      }),
      this.prisma.mode.findMany({
        where: { slug: { in: on.map((g) => g.modeSlug) }, status: 'PUBLISHED' },
        select: { id: true, slug: true },
      }),
    ]);
    return {
      games: on.flatMap((g) => {
        const mine = quizzes.filter((q) => gameOf(q)?.key === g.key);
        const quiz = mine.find((q) => !q.tags.some(isSetTag));
        const mode = modes.find((m) => m.slug === g.modeSlug);
        // Its pack is not seeded yet: no card, rather than one that opens nothing.
        if (!quiz?.drawCount || !mode?.slug) return [];
        return [
          {
            key: g.key,
            mode: { id: mode.id, slug: mode.slug },
            quizId: quiz.id,
            roundSize: quiz.drawCount,
            solo: g.solo,
            room: g.room,
            sets: this.setsOf(g.key).flatMap((s) => {
              const pack = mine.find((q) => q.tags.includes(setTag(s.key)));
              return pack
                ? [
                    {
                      ...card(s, locale),
                      quizId: pack.id,
                      itemCount: pack.itemCount,
                      isPremium: pack.isPremium,
                    },
                  ]
                : [];
            }),
          },
        ];
      }),
    };
  }
}
