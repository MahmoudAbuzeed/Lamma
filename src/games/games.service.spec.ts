import { makeFlags, makePrisma } from '../../test/kit/mocks';
import { BOARD_FLAGS } from '../boards/boards';
import { BOARD_GAMES, type BoardGame } from '../mode/mode-rules';
import { drawWords } from '../boards/draw';
import { GAMES, gameTag } from './games';
import { GAME_SETS_FLAG, setTag } from './sets';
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
    const { games } = await service.list('en');
    expect(games.map((g) => g.key)).toEqual(GAMES.map((g) => g.key));
    expect(games[0]).toEqual({
      key: 'where-is-it',
      mode: { id: 'mode-where-is-it', slug: 'where-is-it' },
      quizId: 'quiz-where-is-it',
      roundSize: 10,
      solo: true,
      room: true,
      sets: [],
    });
  });

  describe('the extra sets', () => {
    const pack = (id: string, tags: string[]) => ({
      id,
      tags,
      drawCount: 10,
      status: 'UNLISTED',
      itemCount: 30,
      isPremium: true,
    });
    // The set is older than the game's own pack, and must still not stand in for it.
    const quiz = {
      findMany: jest
        .fn()
        .mockResolvedValue([
          pack('egypt', [gameTag('where-is-it'), setTag('egypt')]),
          { ...pack('own', [gameTag('where-is-it')]), isPremium: false },
        ]),
    };
    const on = { game_where_is_it: true, [GAME_SETS_FLAG]: true };

    it('are listed on their game, named in the language asked for', async () => {
      const { service } = harness(on, { quiz });
      const [card] = (await service.list('ar-EG')).games;
      expect(card.quizId).toBe('own');
      expect(card.sets).toEqual([
        {
          key: 'egypt',
          name: 'لفّة في مصر',
          quizId: 'egypt',
          itemCount: 30,
          isPremium: true,
          solo: true,
          room: true,
        },
      ]);
      expect((await service.list('en')).games[0].sets[0].name).toBe(
        'Around Egypt',
      );
    });

    it('are not listed while their flag is off, and never take the place of the game', async () => {
      const { service } = harness({ game_where_is_it: true }, { quiz });
      const [card] = (await service.list('en')).games;
      expect(card).toMatchObject({ quizId: 'own', sets: [] });
    });

    it('of a game with no quiz are counted from its content', async () => {
      const { service } = harness(
        {
          [BOARD_FLAGS['draw-and-guess']]: true,
          [BOARD_FLAGS['quick-eye']]: true,
          [GAME_SETS_FLAG]: true,
        },
        {
          mode: {
            findMany: jest.fn().mockResolvedValue([
              { id: 'm1', slug: 'draw-and-guess' },
              { id: 'm2', slug: 'quick-eye' },
            ]),
          },
        },
      );
      const { boards } = await service.list('en');
      expect(boards.find((b) => b.key === 'quick-eye')!.sets).toEqual([]);
      expect(boards.find((b) => b.key === 'draw-and-guess')!.sets).toEqual([
        {
          key: 'masri',
          name: 'Egyptian life',
          itemCount: drawWords('masri').length,
          isPremium: true,
          solo: false,
          room: true,
        },
      ]);
    });
  });

  it('leaves out a game whose flag is off or was never seeded', async () => {
    const off = harness({ ...ALL_ON, game_where_is_it: false });
    expect(
      (await off.service.list('en')).games.map((g) => g.key),
    ).not.toContain('where-is-it');
    const bare = harness({});
    expect(await bare.service.list('en')).toEqual({ games: [], boards: [] });
    expect(bare.prisma.quiz.findMany).not.toHaveBeenCalled();
  });

  it('leaves out a game whose pack is not seeded', async () => {
    const { service } = harness(ALL_ON, {
      quiz: { findMany: jest.fn().mockResolvedValue([]) },
    });
    expect(await service.list('en')).toEqual({ games: [], boards: [] });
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
      const { games, boards } = await all.service.list('en');
      expect(games).toEqual([]);
      expect(boards.map((b) => b.key)).toEqual([...BOARD_GAMES]);
      expect(boards[0]).toEqual({
        key: 'quick-eye',
        mode: { id: 'mode-quick-eye', slug: 'quick-eye' },
        solo: true,
        room: true,
        sets: [],
      });
      const one = harness(flagsOf('memory-pairs'), { mode: modes });
      expect((await one.service.list('en')).boards.map((b) => b.key)).toEqual([
        'memory-pairs',
      ]);
    });

    it('leave out one whose mode is not seeded', async () => {
      const { service } = harness(flagsOf('quick-eye'), {
        mode: { findMany: jest.fn().mockResolvedValue([]) },
      });
      expect((await service.list('en')).boards).toEqual([]);
    });
  });
});
