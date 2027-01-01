import { makeFlags, makePrisma } from '../../test/kit/mocks';
import { BOARD_FLAGS } from '../boards/boards';
import { BOARD_GAMES, type BoardGame } from '../mode/mode-rules';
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
    expect(await bare.service.list()).toEqual({ games: [], boards: [] });
    expect(bare.prisma.quiz.findMany).not.toHaveBeenCalled();
  });

  it('leaves out a game whose pack is not seeded', async () => {
    const { service } = harness(ALL_ON, {
      quiz: { findMany: jest.fn().mockResolvedValue([]) },
    });
    expect(await service.list()).toEqual({ games: [], boards: [] });
  });

  describe('the games with no quiz', () => {
    const flagsOf = (...on: BoardGame[]) =>
      Object.fromEntries(on.map((g) => [BOARD_FLAGS[g], true]));
    const modes = {
      findMany: jest.fn(({ where }: { where: { slug: { in: string[] } } }) =>
        Promise.resolve(
          where.slug.in.map((slug) => ({ id: `mode-${slug}`, slug })),
        ),
      ),
    };

    it('come in a list of their own, with no quizId, each behind its flag', async () => {
      const all = harness(flagsOf(...BOARD_GAMES), { mode: modes });
      const { games, boards } = await all.service.list();
      expect(games).toEqual([]);
      expect(boards.map((b) => b.key)).toEqual([...BOARD_GAMES]);
      expect(boards[0]).toEqual({
        key: 'quick-eye',
        mode: { id: 'mode-quick-eye', slug: 'quick-eye' },
        solo: true,
        room: true,
      });
      const one = harness(flagsOf('memory-pairs'), { mode: modes });
      expect((await one.service.list()).boards.map((b) => b.key)).toEqual([
        'memory-pairs',
      ]);
    });

    it('leave out one whose mode is not seeded', async () => {
      const { service } = harness(flagsOf('quick-eye'), {
        mode: { findMany: jest.fn().mockResolvedValue([]) },
      });
      expect((await service.list()).boards).toEqual([]);
    });
  });
});
