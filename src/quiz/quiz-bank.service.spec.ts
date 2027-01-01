import { BadRequestException } from '@nestjs/common';
import { makePrisma } from '../../test/kit/mocks';
import { BANK_MAX_VIEWS, type SeenMap } from './bank-draw';
import type { QuizDocument } from './quiz-document';
import { QuizBankService, type BankQuiz } from './quiz-bank.service';

interface Row {
  seen: SeenMap;
  rounds: number;
  drawId: string | null;
  drawVersion: number | null;
  drawItemIds: string[];
  drawnAt: Date | null;
  prevVersion: number | null;
  prevItemIds: string[];
}

const blank = (): Row => ({
  seen: {},
  rounds: 0,
  drawId: null,
  drawVersion: null,
  drawItemIds: [],
  drawnAt: null,
  prevVersion: null,
  prevItemIds: [],
});

const QUIZ: BankQuiz = { id: 'bank', difficulty: 'MEDIUM', drawCount: 10 };

function docOf(n: number, prefix = 'q'): QuizDocument {
  return {
    version: 1,
    format: 'MULTIPLE_CHOICE',
    settings: { defaultInput: 'mcq', allowedInputs: ['mcq'] },
    items: Array.from({ length: n }, (_, i) => ({
      id: `${prefix}${i}`,
      prompt: { kind: 'text', text: `Question ${i}?` },
      input: { kind: 'mcq' },
      difficulty: i % 5 < 2 ? 'EASY' : i % 5 < 4 ? 'MEDIUM' : 'HARD',
    })),
  } as unknown as QuizDocument;
}

/** One QuizBankProgress row held in memory, behind the Prisma calls the service makes. */
function harness(initial?: Partial<Row>) {
  let row: Row | null = initial ? { ...blank(), ...initial } : null;
  const model = {
    findUnique: jest.fn(() => Promise.resolve(row ? { ...row } : null)),
    createMany: jest.fn(() => {
      if (row) return Promise.resolve({ count: 0 });
      row = blank();
      return Promise.resolve({ count: 1 });
    }),
    update: jest.fn(({ data }: { data: Record<string, unknown> }) => {
      const { rounds, ...rest } = data;
      row = {
        ...row!,
        ...(rest as Partial<Row>),
        rounds: rounds ? row!.rounds + 1 : row!.rounds,
      };
      return Promise.resolve(row);
    }),
    findMany: jest.fn().mockResolvedValue([]),
  };
  const prisma = makePrisma({ quizBankProgress: model });
  const service = new QuizBankService(prisma as never);
  return { service, prisma, model, row: () => row };
}

describe('QuizBankService', () => {
  describe('anonymousRound', () => {
    it('deals a round and keeps nothing', () => {
      const h = harness();
      const round = h.service.anonymousRound(QUIZ, docOf(60));
      expect(round.itemIds).toHaveLength(10);
      expect(round.bank).toEqual({
        drawId: null,
        drawCount: 10,
        total: 60,
        seen: 0,
        roundsLeft: 18,
        finished: false,
      });
      expect(h.model.createMany).not.toHaveBeenCalled();
    });
  });

  describe('openRound', () => {
    it('deals a round on the first read and returns it again until it is played', async () => {
      const h = harness();
      const doc = docOf(60);
      const first = await h.service.openRound('u1', QUIZ, 1, doc);
      expect(first.itemIds).toHaveLength(10);
      expect(first.bank.drawId).toEqual(expect.any(String));
      expect(h.row()).toMatchObject({
        drawId: first.bank.drawId,
        drawVersion: 1,
        drawItemIds: first.itemIds,
        seen: {},
        rounds: 0,
      });
      expect(h.prisma.$queryRaw).toHaveBeenCalledTimes(1);

      const again = await h.service.openRound('u1', QUIZ, 1, doc);
      expect(again).toEqual(first);
      // The second read found the round without taking the lock.
      expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(h.model.update).toHaveBeenCalledTimes(1);
    });

    it('returns the round another request dealt while it waited for the lock', async () => {
      const h = harness();
      h.model.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({
        ...blank(),
        drawId: 'theirs',
        drawVersion: 1,
        drawItemIds: ['q1', 'q2', 'q3'],
      });
      const round = await h.service.openRound('u1', QUIZ, 1, docOf(60));
      expect(round.itemIds).toEqual(['q1', 'q2', 'q3']);
      expect(round.bank.drawId).toBe('theirs');
      expect(h.model.update).not.toHaveBeenCalled();
    });

    it('deals from the new version, keeping the old round as the previous one', async () => {
      const h = harness({
        seen: { old1: 1, old2: 2, q3: 1 },
        drawId: 'stale',
        drawVersion: 1,
        drawItemIds: ['old1', 'old2', 'q3'],
      });
      const round = await h.service.openRound('u1', QUIZ, 2, docOf(60));
      expect(round.bank.drawId).not.toBe('stale');
      expect(round.itemIds).toHaveLength(10);
      // q3 is the only question seen that the new pool still has.
      expect(round.itemIds).not.toContain('q3');
      expect(round.bank.seen).toBe(1);
      expect(h.row()).toMatchObject({
        seen: { q3: 1 },
        drawVersion: 2,
        prevVersion: 1,
        prevItemIds: ['old1', 'old2', 'q3'],
      });
    });

    it('deals a round of the level asked for, and keeps it on a read that names none', async () => {
      const h = harness();
      const doc = docOf(60);
      const levelOf = new Map(doc.items.map((i) => [i.id, i.difficulty]));
      const hard = await h.service.openRound('u1', QUIZ, 1, doc, 'HARD');
      expect(hard.itemIds).toHaveLength(10);
      expect(new Set(hard.itemIds.map((id) => levelOf.get(id)))).toEqual(
        new Set(['HARD']),
      );
      expect(h.row()).toMatchObject({ drawLevel: 'HARD' });
      expect(await h.service.openRound('u1', QUIZ, 1, doc)).toEqual(hard);
      expect(await h.service.openRound('u1', QUIZ, 1, doc, 'HARD')).toEqual(
        hard,
      );
    });

    it('swaps an unplayed round of another level, unseen, and leaves the last play guarded', async () => {
      const h = harness({
        prevVersion: 1,
        prevItemIds: ['q50', 'q51', 'q52'],
      });
      const doc = docOf(60);
      const mixed = await h.service.openRound('u1', QUIZ, 1, doc);
      const easy = await h.service.openRound('u1', QUIZ, 1, doc, 'EASY');
      expect(easy.bank.drawId).not.toBe(mixed.bank.drawId);
      expect(h.row()).toMatchObject({
        seen: {},
        drawLevel: 'EASY',
        prevVersion: 1,
        prevItemIds: ['q50', 'q51', 'q52'],
      });
    });

    it('answers a finished bank with no round, and writes nothing', async () => {
      const seen: SeenMap = {};
      for (let i = 0; i < 40; i++) seen[`q${i}`] = BANK_MAX_VIEWS;
      const h = harness({ seen });
      const round = await h.service.openRound('u1', QUIZ, 1, docOf(40));
      expect(round).toEqual({
        itemIds: [],
        bank: {
          drawId: null,
          drawCount: 10,
          total: 40,
          seen: 40,
          roundsLeft: 0,
          finished: true,
        },
      });
      expect(h.model.update).not.toHaveBeenCalled();
    });

    it('opens the bank again when the pool grows', async () => {
      const seen: SeenMap = {};
      for (let i = 0; i < 40; i++) seen[`q${i}`] = BANK_MAX_VIEWS;
      const h = harness({ seen });
      const round = await h.service.openRound('u1', QUIZ, 2, docOf(60));
      expect(round.itemIds).toHaveLength(10);
      expect(round.itemIds.every((id) => Number(id.slice(1)) >= 40)).toBe(true);
      expect(round.bank).toMatchObject({ finished: false, roundsLeft: 6 });
    });
  });

  describe('a game pack', () => {
    const GAME: BankQuiz = { ...QUIZ, endless: true };
    const seenOut = (n = 40): SeenMap =>
      Object.fromEntries(
        Array.from({ length: n }, (_, i) => [`q${i}`, BANK_MAX_VIEWS]),
      );

    it('starts its pool again once every question has been seen', async () => {
      const h = harness({ seen: seenOut() });
      const round = await h.service.openRound('u1', GAME, 1, docOf(40));
      expect(round.itemIds).toHaveLength(10);
      expect(round.bank).toMatchObject({ seen: 0, finished: false });
      expect(h.row()!.seen).toEqual({});
      const again = await h.service.openRound('u1', GAME, 1, docOf(40));
      expect(again.itemIds).toEqual(round.itemIds);
    });

    it('starts again rather than deal a round too short', async () => {
      const seen = seenOut();
      for (const i of [0, 1, 2]) delete seen[`q${i}`];
      const h = harness({ seen });
      const round = await h.service.openRound('u1', GAME, 1, docOf(40));
      expect(round.itemIds).toHaveLength(10);
    });

    it('is never finished after a play', () => {
      const { service } = harness();
      expect(service.stateAfter(QUIZ, docOf(40), seenOut())).toMatchObject({
        finished: true,
        roundsLeft: 0,
      });
      expect(service.stateAfter(GAME, docOf(40), seenOut())).toMatchObject({
        finished: false,
        roundsLeft: 1,
      });
    });
  });

  describe('resolvePlay', () => {
    const state = {
      drawId: 'open',
      drawVersion: 1,
      drawItemIds: ['q1', 'q2', 'q3'],
      prevVersion: 1,
      prevItemIds: ['q7', 'q8', 'q9'],
    };

    it('places a play in the round the player holds', async () => {
      const h = harness(state);
      await expect(
        h.service.resolvePlay('u1', QUIZ, 1, ['q2']),
      ).resolves.toEqual({
        kind: 'open',
        drawId: 'open',
        itemIds: ['q1', 'q2', 'q3'],
      });
    });

    it('places a play sent twice in the round before', async () => {
      const h = harness(state);
      await expect(
        h.service.resolvePlay('u1', QUIZ, 1, ['q9', 'q7']),
      ).resolves.toEqual({ kind: 'prev', itemIds: ['q7', 'q8', 'q9'] });
    });

    it('accepts a round it never dealt, up to a round in size', async () => {
      const h = harness();
      const ten = Array.from({ length: 10 }, (_, i) => `q${i}`);
      await expect(h.service.resolvePlay('u1', QUIZ, 1, ten)).resolves.toEqual({
        kind: 'none',
        itemIds: ten,
      });
    });

    it('refuses more answers than a round holds', async () => {
      const h = harness();
      const eleven = Array.from({ length: 11 }, (_, i) => `q${i}`);
      const err = await h.service
        .resolvePlay('u1', QUIZ, 1, eleven)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as BadRequestException).getResponse()).toMatchObject({
        code: 'BANK_ROUND_MISMATCH',
        params: { max: 10 },
      });
    });
  });

  describe('closeRound', () => {
    const open = {
      seen: { q1: 1 },
      drawId: 'open',
      drawVersion: 1,
      drawItemIds: ['q1', 'q2', 'q3'],
    };
    const round = {
      kind: 'open' as const,
      drawId: 'open',
      itemIds: ['q1', 'q2', 'q3'],
    };

    it('counts the whole round as seen and makes it the previous one', async () => {
      const h = harness(open);
      const result = await h.service.closeRound(
        h.prisma as never,
        'u1',
        'bank',
        round,
      );
      expect(result).toEqual({
        closed: true,
        seen: { q1: 2, q2: 1, q3: 1 },
      });
      expect(h.row()).toMatchObject({
        seen: { q1: 2, q2: 1, q3: 1 },
        rounds: 1,
        drawId: null,
        drawVersion: null,
        drawItemIds: [],
        drawnAt: null,
        prevVersion: 1,
        prevItemIds: ['q1', 'q2', 'q3'],
      });
      expect(h.prisma.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('lets only the first of two sends close the round', async () => {
      const h = harness(open);
      await h.service.closeRound(h.prisma as never, 'u1', 'bank', round);
      const second = await h.service.closeRound(
        h.prisma as never,
        'u1',
        'bank',
        round,
      );
      expect(second).toEqual({
        closed: false,
        seen: { q1: 2, q2: 1, q3: 1 },
      });
      expect(h.row()!.rounds).toBe(1);
      expect(h.model.update).toHaveBeenCalledTimes(1);
    });

    it('changes nothing for a play of the round before', async () => {
      const h = harness({ seen: { q7: 1 }, prevVersion: 1 });
      const result = await h.service.closeRound(
        h.prisma as never,
        'u1',
        'bank',
        { kind: 'prev', itemIds: ['q7'] },
      );
      expect(result).toEqual({ closed: false, seen: { q7: 1 } });
      expect(h.model.update).not.toHaveBeenCalled();
      expect(h.model.createMany).not.toHaveBeenCalled();
    });

    it('counts the answered questions of a round it never dealt, unranked', async () => {
      const h = harness();
      const result = await h.service.closeRound(
        h.prisma as never,
        'u1',
        'bank',
        { kind: 'none', itemIds: ['q4', 'q5'] },
      );
      expect(result).toEqual({ closed: false, seen: { q4: 1, q5: 1 } });
      expect(h.row()).toMatchObject({ seen: { q4: 1, q5: 1 }, rounds: 1 });
    });
  });

  describe('stateAfter', () => {
    it('reads the progress against the pool that was played', () => {
      const h = harness();
      expect(
        h.service.stateAfter(QUIZ, docOf(60), { q1: 1, q2: 3, gone: 2 }),
      ).toEqual({ total: 60, seen: 2, roundsLeft: 18, finished: false });
    });
  });

  describe('progressFor', () => {
    it('lists the banks the player opened with their progress', async () => {
      const h = harness();
      h.model.findMany.mockResolvedValue([
        {
          quizId: 'bank',
          seen: { q1: 1, q2: 1 },
          rounds: 1,
          quiz: { itemCount: 300, drawCount: 10 },
        },
        {
          quizId: 'done',
          seen: Object.fromEntries(
            Array.from({ length: 40 }, (_, i) => [`q${i}`, BANK_MAX_VIEWS]),
          ),
          rounds: 12,
          quiz: { itemCount: 40, drawCount: 10 },
        },
      ]);
      await expect(h.service.progressFor('u1')).resolves.toEqual({
        items: [
          {
            quizId: 'bank',
            rounds: 1,
            total: 300,
            seen: 2,
            roundsLeft: 90,
            finished: false,
          },
          {
            quizId: 'done',
            rounds: 12,
            total: 40,
            seen: 40,
            roundsLeft: 0,
            finished: true,
          },
        ],
      });
      expect(h.model.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: 'u1',
            quiz: {
              drawCount: { not: null },
              // A hidden bank is a game's pack, which is no topic.
              status: { notIn: ['REMOVED', 'UNLISTED'] },
            },
          },
        }),
      );
    });
  });
});
