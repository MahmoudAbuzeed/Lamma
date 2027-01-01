import {
  BadRequestException,
  GoneException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma, ScoreDare } from '@prisma/client';
import { BoardsService } from '../boards/boards.service';
import { coded, type Locale } from '../i18n';
import { localizeMode } from '../mode/mode-i18n';
import { ModeService } from '../mode/mode.service';
import { PrismaService } from '../prisma/prisma.service';
import { QuizService } from '../quiz/quiz.service';
import { DareStore } from './dare.store';
import {
  DARES_A_DAY,
  DARE_KEPT_MS,
  DARE_MS,
  newDareCode,
  outcomeOf,
  roundOfPlay,
} from './dares';
import type { CreateDareDto } from './dto/dares.dto';

const DAY_MS = 86_400_000;
const LISTED = 20;
const USER_SELECT = {
  id: true,
  name: true,
  avatarUrl: true,
} satisfies Prisma.UserSelect;

const DARE_INCLUDE = {
  user: { select: USER_SELECT },
  mode: true,
  answers: {
    orderBy: [{ score: 'desc' }, { createdAt: 'asc' }],
    take: 50,
    include: { user: { select: USER_SELECT } },
  },
} satisfies Prisma.ScoreDareInclude;

type DareRow = Prisma.ScoreDareGetPayload<{ include: typeof DARE_INCLUDE }>;

@Injectable()
export class DaresService {
  private readonly linkBase: string;

  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly store: DareStore,
    private readonly quizzes: QuizService,
    private readonly boards: BoardsService,
    private readonly modes: ModeService,
  ) {
    this.linkBase = (
      config.get<string>('APP_LINK_BASE') || 'https://app.example.com'
    ).replace(/\/+$/, '');
  }

  private linkOf = (code: string) => `${this.linkBase}/d/${code}`;

  // ─── Sending one ──────────────────────────────────────────────────

  async create(userId: string, dto: CreateDareDto) {
    if (!this.store.on) throw new NotFoundException(coded('DARE_NOT_FOUND'));
    const made = await this.prisma.scoreDare.findUnique({
      where: { playId: dto.playId },
    });
    // The same round again is the same dare, for as long as it is open.
    if (made) {
      if (made.userId !== userId)
        throw new NotFoundException(coded('DARE_NOT_FOUND'));
      if (made.expiresAt > new Date()) return this.sent(made);
      throw new BadRequestException(coded('DARE_NOT_POSSIBLE'));
    }
    const now = Date.now();
    const today = await this.prisma.scoreDare.count({
      where: { userId, createdAt: { gte: new Date(now - DAY_MS) } },
    });
    if (today >= DARES_A_DAY)
      throw new HttpException(
        coded('RATE_LIMITED'),
        HttpStatus.TOO_MANY_REQUESTS,
      );
    const round =
      dto.kind === 'quiz'
        ? await this.quizRound(userId, dto.playId)
        : await this.boardRound(userId, dto.playId);
    // Everyone's: nobody is shown one this old any more.
    await this.prisma.scoreDare.deleteMany({
      where: { createdAt: { lt: new Date(now - DARE_KEPT_MS) } },
    });
    const dare = await this.prisma.scoreDare.create({
      data: {
        ...round,
        code: newDareCode(),
        userId,
        playId: dto.playId,
        expiresAt: new Date(now + DARE_MS),
      },
    });
    return this.sent(dare);
  }

  private sent(dare: ScoreDare) {
    return {
      code: dare.code,
      link: this.linkOf(dare.code),
      expiresAt: dare.expiresAt,
    };
  }

  private async quizRound(userId: string, playId: string) {
    const play = await this.prisma.quizPlay.findUnique({
      where: { id: playId },
      include: {
        quiz: {
          select: {
            drawCount: true,
            status: true,
            tags: true,
            isPremium: true,
          },
        },
        mode: true,
      },
    });
    if (!play || play.userId !== userId)
      throw new NotFoundException(coded('DARE_NOT_FOUND'));
    const no = () => new BadRequestException(coded('DARE_NOT_POSSIBLE'));
    if (
      play.matchId ||
      !play.finished ||
      play.gaveUp ||
      play.leftApp ||
      play.score <= 0 ||
      !this.quizzes.mayDare(play.quiz) ||
      // Its card is dealt from a seed the play does not keep.
      this.modes.rulesOf(play.mode).bingo.enabled
    )
      throw no();
    let itemIds: string[] = [];
    if (play.quiz.drawCount) {
      const [answer, held] = await Promise.all([
        this.prisma.dareAnswer.findFirst({
          where: { playId, userId },
          select: { dare: { select: { itemIds: true } } },
        }),
        this.prisma.quizBankProgress.findUnique({
          where: { userId_quizId: { userId, quizId: play.quizId } },
          select: { prevVersion: true, prevItemIds: true },
        }),
      ]);
      const answered = ((play.answers ?? []) as Array<{ itemId: string }>).map(
        (a) => a.itemId,
      );
      const dealt =
        answer?.dare.itemIds ??
        (held?.prevVersion === play.quizVersion ? held.prevItemIds : null);
      const found = roundOfPlay(answered, play.total, dealt);
      if (!found) throw no();
      itemIds = found;
    }
    return {
      quizId: play.quizId,
      quizVersion: play.quizVersion,
      modeId: play.modeId,
      difficulty: play.difficulty ?? ('MEDIUM' as const),
      itemIds,
      score: play.score,
      correct: play.correct,
      total: play.total,
      ms: play.durationMs,
    };
  }

  private async boardRound(userId: string, playId: string) {
    const { game, deal, result } = await this.boards.dealOf(userId, playId);
    return {
      game,
      deal: deal as Prisma.InputJsonObject,
      score: result.score,
      correct: result.correct,
      total: result.total,
      ms: result.ms,
    };
  }

  // ─── Opening one ──────────────────────────────────────────────────

  async view(userId: string, code: string, locale: Locale) {
    const { id } = await this.store.find(code);
    const dare = await this.prisma.scoreDare.findUniqueOrThrow({
      where: { id },
      include: DARE_INCLUDE,
    });
    const blocked = await this.blocked(userId);
    if (blocked.has(dare.userId))
      throw new NotFoundException(coded('DARE_NOT_FOUND'));
    return {
      ...(await this.show(userId, dare, blocked, locale)),
      serverNow: Date.now(),
    };
  }

  /** What I sent and what I answered this week, the latest first. */
  async mine(userId: string, locale: Locale) {
    if (!this.store.on) return { items: [], serverNow: Date.now() };
    const rows = await this.prisma.scoreDare.findMany({
      where: {
        createdAt: { gte: new Date(Date.now() - DARE_KEPT_MS) },
        OR: [{ userId }, { answers: { some: { userId } } }],
      },
      orderBy: { createdAt: 'desc' },
      take: LISTED,
      include: DARE_INCLUDE,
    });
    const blocked = await this.blocked(userId);
    const open = rows.filter((r) => !blocked.has(r.userId));
    return {
      items: await Promise.all(
        open.map((r) => this.show(userId, r, blocked, locale)),
      ),
      serverNow: Date.now(),
    };
  }

  /** Everyone this player blocked, or who blocked them: neither sees the other's score. */
  private async blocked(userId: string): Promise<Set<string>> {
    const rows = await this.prisma.friendship.findMany({
      where: {
        status: 'BLOCKED',
        OR: [{ requesterId: userId }, { addresseeId: userId }],
      },
      select: { requesterId: true, addresseeId: true },
    });
    return new Set(
      rows.map((r) =>
        r.requesterId === userId ? r.addresseeId : r.requesterId,
      ),
    );
  }

  /** The quiz of a dare, or null once it is hidden, taken down or for some players only. */
  private async standing(quizId: string) {
    const quiz = await this.quizzes.cardOf(quizId);
    return quiz && this.quizzes.mayDare(quiz) ? quiz : null;
  }

  private async show(
    userId: string,
    dare: DareRow,
    blocked: Set<string>,
    locale: Locale,
  ) {
    const mine = dare.userId === userId;
    const own = dare.answers.find((a) => a.userId === userId);
    const quiz = dare.quizId ? await this.standing(dare.quizId) : null;
    const gone = !!dare.quizId && !quiz;
    return {
      code: dare.code,
      link: this.linkOf(dare.code),
      from: dare.user,
      mine,
      quiz,
      game: dare.game,
      mode: dare.mode && {
        id: dare.mode.id,
        slug: dare.mode.slug,
        name: localizeMode(dare.mode, locale).name,
      },
      difficulty: dare.difficulty,
      score: dare.score,
      correct: dare.correct,
      total: dare.total,
      ms: dare.ms,
      createdAt: dare.createdAt,
      expiresAt: dare.expiresAt,
      over: gone || dare.expiresAt <= new Date(),
      myAnswer: own
        ? {
            score: own.score,
            correct: own.correct,
            total: own.total,
            ms: own.ms,
            outcome: outcomeOf(own.score, dare.score),
          }
        : null,
      // The others' scores are for who sent it and who has played it.
      answers:
        mine || own
          ? dare.answers
              .filter((a) => !blocked.has(a.userId))
              .map((a) => ({
                user: a.user,
                score: a.score,
                correct: a.correct,
                total: a.total,
                ms: a.ms,
                outcome: outcomeOf(a.score, dare.score),
                at: a.createdAt,
              }))
          : [],
    };
  }

  // ─── Playing one ──────────────────────────────────────────────────

  private async open(userId: string, code: string): Promise<ScoreDare> {
    const dare = await this.store.playable(code, userId);
    if ((await this.blocked(userId)).has(dare.userId))
      throw new NotFoundException(coded('DARE_NOT_FOUND'));
    if (await this.store.answered(dare.id, userId))
      throw new BadRequestException(coded('DARE_ANSWERED'));
    return dare;
  }

  async round(userId: string, code: string) {
    const dare = await this.open(userId, code);
    if (!dare.quizId) throw new NotFoundException(coded('DARE_NOT_FOUND'));
    if (!(await this.standing(dare.quizId)))
      throw new GoneException(coded('DARE_OVER'));
    return this.quizzes.getPublic(dare.quizId, userId, {
      round: { version: dare.quizVersion, itemIds: dare.itemIds },
    });
  }

  async play(userId: string, code: string) {
    const dare = await this.open(userId, code);
    if (!dare.game) throw new NotFoundException(coded('DARE_NOT_FOUND'));
    return this.boards.startDare(userId, dare);
  }
}
