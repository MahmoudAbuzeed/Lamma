import { makeFlags, makePrisma } from '../../test/kit/mocks';
import { GAMES, gameTag } from './games';
import { GamesService } from './games.service';

const ALL_ON = Object.fromEntries(GAMES.map((g) => [g.flag, true]));

function harness(flags: Record<string, boolean>, over: object = {}) {
  const quizzes = GAMES.map((g) => ({
    id: `quiz-${g.key}`,
    tags: [gameTag(g.key)],
    drawCount: 10,
    status: 'UNLISTED',
  }));
  const modes = GAMES.map((g) => ({ id: `mode-${g.key}`, slug: g.modeSlug }));
  const prisma = makePrisma({
    quiz: { findMany: jest.fn().mockResolvedValue(quizzes) },
    mode: { findMany: jest.fn().mockResolvedValue(modes) },
    ...over,
  });
  return {
    prisma,
    service: new GamesService(prisma as never, makeFlags(flags) as never),
  };
}

describe('GamesService', () => {
  it('lists the games that are on, in shelf order, with what opens them', async () => {
    const { service } = harness(ALL_ON);
    const { games } = await service.list();
    expect(games.map((g) => g.key)).toEqual(GAMES.map((g) => g.key));
    expect(games[0]).toEqual({
      key: 'where-is-it',
      mode: { id: 'mode-where-is-it', slug: 'where-is-it' },
      quizId: 'quiz-where-is-it',
      roundSize: 10,
      solo: true,
      room: true,
    });
  });

  it('leaves out a game whose flag is off or was never seeded', async () => {
    const off = harness({ ...ALL_ON, game_where_is_it: false });
    expect((await off.service.list()).games.map((g) => g.key)).not.toContain(
      'where-is-it',
    );
    const bare = harness({});
    expect(await bare.service.list()).toEqual({ games: [] });
    expect(bare.prisma.quiz.findMany).not.toHaveBeenCalled();
  });

  it('leaves out a game whose pack is not seeded', async () => {
    const { service } = harness(ALL_ON, {
      quiz: { findMany: jest.fn().mockResolvedValue([]) },
    });
    expect(await service.list()).toEqual({ games: [] });
  });
});
