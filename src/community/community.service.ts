import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PUBLIC_STATUSES } from '../quiz/quiz.service';
import { CreateCommentDto, RateDto } from './dto/community.dto';
import { GamificationService } from '../gamification/gamification.service';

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
      throw new NotFoundException('Quiz not found');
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
    if (user?.isGuest)
      throw new ForbiddenException({
        message: 'Sign in to comment',
        code: 'GUEST_RESTRICTED',
      });
    if (dto.parentId) {
      const parent = await this.prisma.comment.findFirst({
        where: { id: dto.parentId, quizId, deletedAt: null },
        select: { id: true },
      });
      if (!parent) throw new NotFoundException('Parent comment not found');
    }
    const quizRow = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: { lang: true },
    });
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
    void this.gamification.onComment(userId, quizRow?.lang ?? 'ar-EG');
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
      throw new NotFoundException('Comment not found');
    if (
      !isAdmin &&
      comment.userId !== userId &&
      comment.quiz.authorId !== userId
    )
      throw new ForbiddenException('Not your comment');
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
      throw new ForbiddenException('You cannot rate your own quiz');
    const existing = await this.prisma.rating.findUnique({
      where: { quizId_userId: { quizId, userId } },
    });
    await this.prisma.$transaction([
      this.prisma.rating.upsert({
        where: { quizId_userId: { quizId, userId } },
        update: { stars: dto.stars },
        create: { quizId, userId, stars: dto.stars },
      }),
      this.prisma.quiz.update({
        where: { id: quizId },
        data: existing
          ? { ratingSum: { increment: dto.stars - existing.stars } }
          : {
              ratingSum: { increment: dto.stars },
              ratingCount: { increment: 1 },
            },
      }),
    ]);
    const q = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: { ratingSum: true, ratingCount: true },
    });
    return {
      stars: dto.stars,
      average: q && q.ratingCount ? q.ratingSum / q.ratingCount : null,
      count: q?.ratingCount ?? 0,
    };
  }

  // ─── Favorites ────────────────────────────────────────────────────

  async favorite(userId: string, quizId: string) {
    await this.publicQuiz(quizId);
    const existing = await this.prisma.favorite.findUnique({
      where: { quizId_userId: { quizId, userId } },
    });
    if (existing) return { favorited: true };
    await this.prisma.$transaction([
      this.prisma.favorite.create({ data: { quizId, userId } }),
      this.prisma.quiz.update({
        where: { id: quizId },
        data: { favoritesCount: { increment: 1 } },
      }),
    ]);
    return { favorited: true };
  }

  async unfavorite(userId: string, quizId: string) {
    const existing = await this.prisma.favorite.findUnique({
      where: { quizId_userId: { quizId, userId } },
    });
    if (!existing) return { favorited: false };
    await this.prisma.$transaction([
      this.prisma.favorite.delete({
        where: { quizId_userId: { quizId, userId } },
      }),
      this.prisma.quiz.update({
        where: { id: quizId },
        data: { favoritesCount: { decrement: 1 } },
      }),
    ]);
    return { favorited: false };
  }

  async myFavorites(userId: string, cursor?: string, limit = 30) {
    const rows = await this.prisma.favorite.findMany({
      where: { userId, quiz: { status: { in: PUBLIC_STATUSES } } },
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
            plays: true,
            ratingSum: true,
            ratingCount: true,
            coverMediaId: true,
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
