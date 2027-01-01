import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { GAMES, gameOf, gameTag, type GameKey } from './games';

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
}

@Injectable()
export class GamesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
  ) {}

  /** The games that are on and can be played now, in shelf order. */
  async list(): Promise<{ games: GameCard[] }> {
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
        select: { id: true, tags: true, drawCount: true, status: true },
      }),
      this.prisma.mode.findMany({
        where: { slug: { in: on.map((g) => g.modeSlug) }, status: 'PUBLISHED' },
        select: { id: true, slug: true },
      }),
    ]);
    return {
      games: on.flatMap((g) => {
        const quiz = quizzes.find((q) => gameOf(q)?.key === g.key);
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
          },
        ];
      }),
    };
  }
}
