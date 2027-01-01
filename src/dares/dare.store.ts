import {
  ConflictException,
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, ScoreDare } from '@prisma/client';
import { runInBackground } from '../common/utils/run-in-background';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { coded } from '../i18n';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import {
  DARES_FLAG,
  DARE_CODE,
  DARE_GRACE_MS,
  DARE_PUSHES,
  outcomeOf,
} from './dares';

export interface DareScore {
  playId: string;
  score: number;
  correct: number;
  total: number;
  ms: number;
}

/** What the games themselves need of a dare: to find it, and to write down an answer to it. */
@Injectable()
export class DareStore {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    private readonly push: PushService,
  ) {}

  get on(): boolean {
    return this.flags.isExplicitlyEnabled(DARES_FLAG);
  }

  async find(code: string): Promise<ScoreDare> {
    const dare =
      this.on && DARE_CODE.test(code)
        ? await this.prisma.scoreDare.findUnique({ where: { code } })
        : null;
    if (!dare) throw new NotFoundException(coded('DARE_NOT_FOUND'));
    return dare;
  }

  /** A dare this player may play now. */
  async playable(code: string, userId: string): Promise<ScoreDare> {
    const dare = await this.find(code);
    if (dare.expiresAt.getTime() < Date.now())
      throw new GoneException(coded('DARE_OVER'));
    if (dare.userId === userId) throw new ConflictException(coded('DARE_OWN'));
    return dare;
  }

  /**
   * The dare a finished quiz play answers: the same quiz by the same rules, or
   * null. The play is saved either way: one sent late or by mistake is an
   * ordinary play, never a lost one.
   */
  async ofPlay(
    code: string,
    play: {
      quizId: string;
      version: number;
      modeId: string;
      difficulty: string;
      itemIds: string[];
    },
  ): Promise<ScoreDare | null> {
    const dare = await this.prisma.scoreDare.findUnique({ where: { code } });
    const round = new Set(dare?.itemIds);
    return dare &&
      dare.quizId === play.quizId &&
      dare.quizVersion === play.version &&
      dare.modeId === play.modeId &&
      dare.difficulty === play.difficulty &&
      (!round.size || play.itemIds.every((id) => round.has(id)))
      ? dare
      : null;
  }

  /** Whether a play of this dare, sent now, is an answer to it. */
  counts(
    dare: Pick<ScoreDare, 'userId' | 'expiresAt'>,
    userId: string,
  ): boolean {
    return (
      dare.userId !== userId &&
      dare.expiresAt.getTime() + DARE_GRACE_MS > Date.now()
    );
  }

  async answered(dareId: string, userId: string): Promise<boolean> {
    return !!(await this.prisma.dareAnswer.findUnique({
      where: { dareId_userId: { dareId, userId } },
      select: { id: true },
    }));
  }

  /** The row of an answer, for the transaction that saves its play. Only the first counts. */
  answerRow(
    dareId: string,
    userId: string,
    score: DareScore,
  ): Prisma.DareAnswerCreateManyArgs {
    return { data: [{ dareId, userId, ...score }], skipDuplicates: true };
  }

  /** Tells whoever sent the dare how it went. */
  announce(
    dare: Pick<ScoreDare, 'id' | 'code' | 'userId' | 'score'>,
    userId: string,
    score: number,
  ): void {
    runInBackground(this.tell(dare, userId, score), 'push.dare');
  }

  private async tell(
    dare: Pick<ScoreDare, 'id' | 'code' | 'userId' | 'score'>,
    userId: string,
    score: number,
  ) {
    const [answers, player] = await Promise.all([
      this.prisma.dareAnswer.count({ where: { dareId: dare.id } }),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true },
      }),
    ]);
    if (answers > DARE_PUSHES) return;
    await this.push.send(dare.userId, {
      kind: `dare_${outcomeOf(score, dare.score)}`,
      vars: { name: player?.name, score, mine: dare.score },
      data: { code: dare.code },
    });
  }
}
