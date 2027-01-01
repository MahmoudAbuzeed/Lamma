import { randomUUID } from 'crypto';
import { BadRequestException, Injectable } from '@nestjs/common';
import type { Difficulty, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { coded } from '../i18n';
import type { DifficultyLevel } from '../mode/difficulty';
import {
  asSeenMap,
  bankPool,
  bankProgress,
  drawFromBank,
  markSeen,
  matchRound,
  mergeSeen,
  pruneSeen,
  type BankProgress,
  type RoundMatch,
  type SeenMap,
} from './bank-draw';
import type { QuizDocument } from './quiz-document';

/** What a bank needs to know of its quiz to deal a round. */
export interface BankQuiz {
  id: string;
  difficulty: Difficulty;
  drawCount: number;
  /** A game's pack never runs out: its pool starts again once it has been seen. */
  endless?: boolean;
}

export interface BankState extends BankProgress {
  /** The round the reader holds; null for a reader without an account and for a finished bank. */
  drawId: string | null;
  drawCount: number;
}

export interface BankRound {
  /** The round's questions, in play order; empty when the bank is finished. */
  itemIds: string[];
  bank: BankState;
}

const ROW_SELECT = {
  seen: true,
  drawId: true,
  drawVersion: true,
  drawItemIds: true,
  drawLevel: true,
  prevVersion: true,
  prevItemIds: true,
} satisfies Prisma.QuizBankProgressSelect;

/** The views of a bank's questions over the players of one match: each at the most any of them saw it. */
export async function playersSeen(
  prisma: Pick<PrismaService, 'quizBankProgress'>,
  userIds: string[],
  quizId: string,
): Promise<SeenMap> {
  if (!userIds.length) return {};
  const rows = await prisma.quizBankProgress.findMany({
    where: { quizId, userId: { in: userIds } },
    select: { seen: true },
  });
  return mergeSeen((rows ?? []).map((r) => asSeenMap(r.seen)));
}

/**
 * The questions a live match asked count toward each player's views of the
 * bank, as a solo round does. The round a player holds is left alone.
 */
export async function countLiveRound(
  prisma: Pick<PrismaService, '$transaction'>,
  userIds: string[],
  quizId: string,
  itemIds: string[],
): Promise<void> {
  if (!itemIds.length) return;
  for (const userId of new Set(userIds))
    await prisma.$transaction(async (tx) => {
      const row = await lockRow(tx, userId, quizId);
      await tx.quizBankProgress.update({
        where: { userId_quizId: { userId, quizId } },
        data: { seen: markSeen(asSeenMap(row?.seen), itemIds) },
      });
    });
}

/** The player's row of a bank, created when missing and locked until the transaction ends. */
async function lockRow(
  tx: Prisma.TransactionClient,
  userId: string,
  quizId: string,
) {
  await tx.quizBankProgress.createMany({
    data: [{ userId, quizId }],
    skipDuplicates: true,
  });
  await tx.$queryRaw`SELECT id FROM "QuizBankProgress" WHERE "userId" = ${userId} AND "quizId" = ${quizId} FOR UPDATE`;
  return tx.quizBankProgress.findUnique({
    where: { userId_quizId: { userId, quizId } },
    select: ROW_SELECT,
  });
}

/**
 * Rounds of a question bank per player: one row holds what they were dealt
 * and the round they hold. A round is dealt when the quiz is read and stays
 * the same until a play is submitted for it, because the app reads a quiz
 * several times before it plays and sends no round id with the play.
 */
@Injectable()
export class QuizBankService {
  /** Replaced in specs. */
  rng: () => number = Math.random;

  constructor(private readonly prisma: PrismaService) {}

  /** A round for a reader with no account: drawn fresh, kept nowhere. */
  anonymousRound(
    quiz: BankQuiz,
    doc: QuizDocument,
    level?: DifficultyLevel,
  ): BankRound {
    const pool = bankPool(doc, quiz.difficulty);
    return {
      itemIds: drawFromBank(pool, {}, quiz.drawCount, this.rng, { level }),
      bank: {
        drawId: null,
        drawCount: quiz.drawCount,
        ...bankProgress(pool.length, {}, quiz.drawCount),
      },
    };
  }

  /**
   * The round this player holds on `version`, dealing one when there is none.
   * A reader that names a level gets a round dealt for it: one they hold of
   * another level goes back unseen. A play of that one is then scored as a
   * round the server did not deal, and `prev*` keeps guarding the last play
   * against a second send.
   */
  async openRound(
    userId: string,
    quiz: BankQuiz,
    version: number,
    doc: QuizDocument,
    level?: DifficultyLevel,
  ): Promise<BankRound> {
    const pool = bankPool(doc, quiz.difficulty);
    const poolIds = pool.map((i) => i.id);
    const state = (
      seen: SeenMap,
      drawId: string | null,
      itemIds: string[],
    ): BankRound => ({
      itemIds,
      bank: {
        drawId,
        drawCount: quiz.drawCount,
        ...bankProgress(pool.length, seen, quiz.drawCount),
      },
    });
    const key = { userId_quizId: { userId, quizId: quiz.id } };
    const stands = (row: {
      drawVersion: number | null;
      drawLevel: Difficulty | null;
    }) => row.drawVersion === version && (!level || row.drawLevel === level);

    const held = await this.prisma.quizBankProgress.findUnique({
      where: key,
      select: ROW_SELECT,
    });
    if (held?.drawId && stands(held))
      return state(
        pruneSeen(asSeenMap(held.seen), poolIds),
        held.drawId,
        held.drawItemIds,
      );

    return this.prisma.$transaction(async (tx) => {
      await tx.quizBankProgress.createMany({
        data: [{ userId, quizId: quiz.id }],
        skipDuplicates: true,
      });
      // Two reads at once (the quiz page and a room screen) must not deal two rounds.
      await tx.$queryRaw`SELECT id FROM "QuizBankProgress" WHERE "userId" = ${userId} AND "quizId" = ${quiz.id} FOR UPDATE`;
      const row = await tx.quizBankProgress.findUnique({
        where: key,
        select: ROW_SELECT,
      });
      const stored = asSeenMap(row?.seen);
      let seen = pruneSeen(stored, poolIds);
      if (row?.drawId && stands(row))
        return state(seen, row.drawId, row.drawItemIds);

      const draw = () =>
        drawFromBank(pool, seen, quiz.drawCount, this.rng, { level });
      let itemIds = draw();
      if (quiz.endless && itemIds.length < quiz.drawCount) {
        seen = {};
        itemIds = draw();
      }
      const drawId = itemIds.length ? randomUUID() : null;
      // A round dealt from an older version may still be played out: it
      // becomes the previous round, so its play is scored against it.
      const superseded =
        row?.drawId && row.drawVersion !== version
          ? { prevVersion: row.drawVersion, prevItemIds: row.drawItemIds }
          : null;
      const pruned = Object.keys(seen).length !== Object.keys(stored).length;
      if (drawId || superseded || pruned)
        await tx.quizBankProgress.update({
          where: key,
          data: {
            seen,
            drawId,
            drawVersion: drawId ? version : null,
            drawItemIds: itemIds,
            drawnAt: drawId ? new Date() : null,
            drawLevel: drawId ? (level ?? null) : null,
            ...superseded,
          },
        });
      return state(seen, drawId, itemIds);
    });
  }

  /**
   * The round a submitted play answers. A play is never refused for naming
   * questions of another round, since the app would drop it: only one with
   * more answers than a round holds is.
   */
  async resolvePlay(
    userId: string,
    quiz: BankQuiz,
    version: number,
    answeredIds: string[],
  ): Promise<RoundMatch> {
    const row = await this.prisma.quizBankProgress.findUnique({
      where: { userId_quizId: { userId, quizId: quiz.id } },
      select: ROW_SELECT,
    });
    const match = matchRound(row ?? null, version, answeredIds);
    if (match.kind === 'none' && match.itemIds.length > quiz.drawCount)
      throw new BadRequestException(
        coded('BANK_ROUND_MISMATCH', { max: quiz.drawCount }),
      );
    return match;
  }

  /**
   * Counts a submitted round, inside the play's transaction. `closed` is true
   * only for the play that closes the round the player holds: a second send
   * of it, or a play of a round the server did not deal, never ranks.
   */
  async closeRound(
    tx: Prisma.TransactionClient,
    userId: string,
    quizId: string,
    round: RoundMatch,
  ): Promise<{ closed: boolean; seen: SeenMap }> {
    const key = { userId_quizId: { userId, quizId } };
    if (round.kind === 'prev') {
      const row = await tx.quizBankProgress.findUnique({
        where: key,
        select: { seen: true },
      });
      return { closed: false, seen: asSeenMap(row?.seen) };
    }
    const row = await lockRow(tx, userId, quizId);
    const seen = asSeenMap(row?.seen);
    if (round.kind === 'open') {
      // Another send of this play got here first.
      if (row?.drawId !== round.drawId) return { closed: false, seen };
      const next = markSeen(seen, round.itemIds);
      await tx.quizBankProgress.update({
        where: key,
        data: {
          seen: next,
          rounds: { increment: 1 },
          prevVersion: row.drawVersion,
          prevItemIds: row.drawItemIds,
          drawId: null,
          drawVersion: null,
          drawItemIds: [],
          drawnAt: null,
          drawLevel: null,
        },
      });
      return { closed: true, seen: next };
    }
    const next = markSeen(seen, round.itemIds);
    await tx.quizBankProgress.update({
      where: key,
      data: { seen: next, rounds: { increment: 1 } },
    });
    return { closed: false, seen: next };
  }

  /** The bank state after a play, read from the document that was played. */
  stateAfter(quiz: BankQuiz, doc: QuizDocument, seen: SeenMap): BankProgress {
    const pool = bankPool(doc, quiz.difficulty);
    const progress = bankProgress(
      pool.length,
      pruneSeen(
        seen,
        pool.map((i) => i.id),
      ),
      quiz.drawCount,
    );
    // The next read deals from the whole pool again.
    return quiz.endless && progress.roundsLeft === 0
      ? { ...progress, roundsLeft: 1, finished: false }
      : progress;
  }

  /** Every topic this player has opened, most recent first; a game's pack is no topic. */
  async progressFor(userId: string) {
    const rows = await this.prisma.quizBankProgress.findMany({
      where: {
        userId,
        quiz: {
          drawCount: { not: null },
          status: { notIn: ['REMOVED', 'UNLISTED'] },
        },
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      take: 500,
      select: {
        quizId: true,
        seen: true,
        rounds: true,
        quiz: { select: { itemCount: true, drawCount: true } },
      },
    });
    return {
      items: rows.map((r) => ({
        quizId: r.quizId,
        rounds: r.rounds,
        ...bankProgress(
          r.quiz.itemCount,
          asSeenMap(r.seen),
          r.quiz.drawCount ?? 1,
        ),
      })),
    };
  }
}
