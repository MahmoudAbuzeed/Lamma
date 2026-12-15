import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { searchTerm } from '../common/utils/search-term';
import { PUBLIC_STATUSES } from '../quiz/quiz.service';
import { CATEGORY_REF_SELECT } from '../quiz/quiz-card';
import { CreateCommentDto, RateDto } from './dto/community.dto';
import { GamificationService } from '../gamification/gamification.service';
import { coded } from '../i18n';

@Injectable()
export class CommunityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gamification: GamificationService,
  ) {}

  private async publicQuiz(quizId: string) {
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: { id: true, status: true, authorId: true },
    });
    if (!quiz || !PUBLIC_STATUSES.includes(quiz.status))
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    return quiz;
  }

  // ─── Comments ─────────────────────────────────────────────────────

  async comments(quizId: string, cursor?: string, limit = 30) {
    await this.publicQuiz(quizId);
    const rows = await this.prisma.comment.findMany({
      where: { quizId, deletedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select: {
        id: true,
        body: true,
        parentId: true,
        createdAt: true,
        user: {
          select: { id: true, name: true, username: true, avatarUrl: true },
        },
      },
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      items: page,
      nextCursor: hasMore ? page[page.length - 1].id : null,
    };
  }

  async addComment(userId: string, quizId: string, dto: CreateCommentDto) {
    await this.publicQuiz(quizId);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isGuest: true },
    });
    if (user?.isGuest) throw new ForbiddenException(coded('GUEST_RESTRICTED'));
    if (dto.parentId) {
      const parent = await this.prisma.comment.findFirst({
        where: { id: dto.parentId, quizId, deletedAt: null },
        select: { id: true },
      });
      if (!parent) throw new NotFoundException(coded('COMMENT_NOT_FOUND'));
    }
    const [comment] = await this.prisma.$transaction([
      this.prisma.comment.create({
        data: { quizId, userId, body: dto.body.trim(), parentId: dto.parentId },
        select: {
          id: true,
          body: true,
          parentId: true,
          createdAt: true,
          user: {
            select: { id: true, name: true, username: true, avatarUrl: true },
          },
        },
      }),
      this.prisma.quiz.update({
        where: { id: quizId },
        data: { commentsCount: { increment: 1 } },
      }),
    ]);
    void this.gamification.onComment(userId);
    return comment;
  }

  async deleteComment(userId: string, isAdmin: boolean, commentId: string) {
    const comment = await this.prisma.comment.findUnique({
      where: { id: commentId },
      select: {
        id: true,
        userId: true,
        quizId: true,
        deletedAt: true,
        quiz: { select: { authorId: true } },
      },
    });
    if (!comment || comment.deletedAt)
      throw new NotFoundException(coded('COMMENT_NOT_FOUND'));
    if (
      !isAdmin &&
      comment.userId !== userId &&
      comment.quiz.authorId !== userId
    )
      throw new ForbiddenException(coded('NOT_COMMENT_AUTHOR'));
    await this.prisma.$transaction([
      this.prisma.comment.update({
        where: { id: commentId },
        data: { deletedAt: new Date() },
      }),
      this.prisma.quiz.update({
        where: { id: comment.quizId },
        data: { commentsCount: { decrement: 1 } },
      }),
    ]);
    return { deleted: true };
  }

  // ─── Ratings ──────────────────────────────────────────────────────

  async rate(userId: string, quizId: string, dto: RateDto) {
    const quiz = await this.publicQuiz(quizId);
    if (quiz.authorId === userId)
      throw new ForbiddenException(coded('CANNOT_RATE_OWN_QUIZ'));
    // The quiz row lock serializes ratings of one quiz, so the totals are
    // recomputed from the ratings themselves and concurrent first ratings
    // neither hit the unique key nor double-count.
    const q = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Quiz" WHERE id = ${quizId} FOR UPDATE`;
      await tx.rating.upsert({
        where: { quizId_userId: { quizId, userId } },
        update: { stars: dto.stars },
        create: { quizId, userId, stars: dto.stars },
      });
      const agg = await tx.rating.aggregate({
        where: { quizId },
        _sum: { stars: true },
        _count: { _all: true },
      });
      return tx.quiz.update({
        where: { id: quizId },
        data: {
          ratingSum: agg._sum.stars ?? 0,
          ratingCount: agg._count._all,
        },
        select: { ratingSum: true, ratingCount: true },
      });
    });
    return {
      stars: dto.stars,
      average: q && q.ratingCount ? q.ratingSum / q.ratingCount : null,
      count: q?.ratingCount ?? 0,
    };
  }

  // ─── Favorites ────────────────────────────────────────────────────

  // Insert/delete and the counter move together, and only when a row really
  // changed, so concurrent taps neither hit the unique key nor double-count.
  async favorite(userId: string, quizId: string) {
    await this.publicQuiz(quizId);
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.favorite.createMany({
        data: [{ quizId, userId }],
        skipDuplicates: true,
      });
      if (count)
        await tx.quiz.update({
          where: { id: quizId },
          data: { favoritesCount: { increment: 1 } },
        });
    });
    return { favorited: true };
  }

  async unfavorite(userId: string, quizId: string) {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.favorite.deleteMany({
        where: { quizId, userId },
      });
      if (count)
        await tx.quiz.update({
          where: { id: quizId },
          data: { favoritesCount: { decrement: 1 } },
        });
    });
    return { favorited: false };
  }

  async myFavorites(userId: string, cursor?: string, limit = 30, q?: string) {
    const term = searchTerm(q);
    const where: Prisma.FavoriteWhereInput = {
      userId,
      quiz: {
        status: { in: PUBLIC_STATUSES },
        ...(term && { title: { contains: term, mode: 'insensitive' } }),
      },
    };
    const rows = await this.prisma.favorite.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: limit + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select: {
        id: true,
        createdAt: true,
        quiz: {
          select: {
            id: true,
            title: true,
            format: true,
            lang: true,
            itemCount: true,
            drawCount: true,
            plays: true,
            ratingSum: true,
            ratingCount: true,
            coverMediaId: true,
            isPremium: true,
            categoryId: true,
            category: { select: CATEGORY_REF_SELECT },
            author: { select: { id: true, name: true, username: true } },
          },
        },
      },
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      items: page,
      nextCursor: hasMore ? page[page.length - 1].id : null,
    };
  }
}
