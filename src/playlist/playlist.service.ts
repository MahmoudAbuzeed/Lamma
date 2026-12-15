import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PUBLIC_STATUSES } from '../quiz/quiz.service';
import { CATEGORY_REF_SELECT } from '../quiz/quiz-card';
import { CreatePlaylistDto, UpdatePlaylistDto } from './dto/playlist.dto';
import { coded } from '../i18n';

const QUIZ_CARD = {
  id: true,
  title: true,
  format: true,
  lang: true,
  itemCount: true,
  drawCount: true,
  difficulty: true,
  plays: true,
  ratingSum: true,
  ratingCount: true,
  coverMediaId: true,
  isPremium: true,
  status: true,
  categoryId: true,
  category: { select: CATEGORY_REF_SELECT },
  author: { select: { id: true, name: true, username: true } },
} satisfies Prisma.QuizSelect;

@Injectable()
export class PlaylistService {
  constructor(private readonly prisma: PrismaService) {}

  private async owned(userId: string, id: string) {
    const p = await this.prisma.playlist.findUnique({
      where: { id },
      select: { id: true, authorId: true },
    });
    if (!p) throw new NotFoundException(coded('PLAYLIST_NOT_FOUND'));
    if (p.authorId !== userId)
      throw new ForbiddenException(coded('NOT_PLAYLIST_AUTHOR'));
    return p;
  }

  private async setItems(playlistId: string, quizIds: string[]) {
    const valid = await this.prisma.quiz.findMany({
      where: { id: { in: quizIds }, status: { in: PUBLIC_STATUSES } },
      select: { id: true },
    });
    const ok = new Set(valid.map((q) => q.id));
    const ordered = [...new Set(quizIds)].filter((id) => ok.has(id));
    await this.prisma.$transaction([
      this.prisma.playlistItem.deleteMany({ where: { playlistId } }),
      this.prisma.playlistItem.createMany({
        data: ordered.map((quizId, order) => ({ playlistId, quizId, order })),
      }),
      this.prisma.playlist.update({
        where: { id: playlistId },
        data: { itemsCount: ordered.length },
      }),
    ]);
  }

  async create(userId: string, dto: CreatePlaylistDto) {
    const p = await this.prisma.playlist.create({
      data: {
        authorId: userId,
        title: dto.title,
        description: dto.description,
        isPublic: dto.isPublic ?? true,
      },
    });
    if (dto.quizIds?.length) await this.setItems(p.id, dto.quizIds);
    return this.get(p.id, userId);
  }

  async update(userId: string, id: string, dto: UpdatePlaylistDto) {
    await this.owned(userId, id);
    await this.prisma.playlist.update({
      where: { id },
      data: {
        ...(dto.title && { title: dto.title }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.isPublic !== undefined && { isPublic: dto.isPublic }),
      },
    });
    if (dto.quizIds) await this.setItems(id, dto.quizIds);
    return this.get(id, userId);
  }

  async remove(userId: string, id: string) {
    await this.owned(userId, id);
    await this.prisma.playlist.delete({ where: { id } });
    return { removed: true };
  }

  async get(id: string, userId?: string) {
    const p = await this.prisma.playlist.findUnique({
      where: { id },
      include: {
        author: {
          select: { id: true, name: true, username: true, avatarUrl: true },
        },
        items: {
          orderBy: { order: 'asc' },
          include: { quiz: { select: QUIZ_CARD } },
        },
      },
    });
    if (!p || (!p.isPublic && p.authorId !== userId))
      throw new NotFoundException(coded('PLAYLIST_NOT_FOUND'));
    const played = userId
      ? await this.prisma.quizPlay.findMany({
          where: {
            userId,
            quizId: { in: p.items.map((i) => i.quizId) },
            finished: true,
          },
          distinct: ['quizId'],
          select: { quizId: true },
        })
      : [];
    const done = new Set(played.map((x) => x.quizId));
    return {
      id: p.id,
      title: p.title,
      description: p.description,
      isPublic: p.isPublic,
      author: p.author,
      itemsCount: p.itemsCount,
      createdAt: p.createdAt,
      items: p.items.map((i) => ({
        order: i.order,
        quiz: i.quiz,
        played: done.has(i.quizId),
      })),
      progress: {
        played: p.items.filter((i) => done.has(i.quizId)).length,
        total: p.items.length,
      },
    };
  }

  async mine(userId: string) {
    return this.prisma.playlist.findMany({
      where: { authorId: userId },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        title: true,
        description: true,
        isPublic: true,
        itemsCount: true,
        updatedAt: true,
      },
    });
  }

  async list(authorId?: string, cursor?: string, limit = 20) {
    const rows = await this.prisma.playlist.findMany({
      where: {
        isPublic: true,
        itemsCount: { gt: 0 },
        ...(authorId && { authorId }),
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      take: limit + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select: {
        id: true,
        title: true,
        description: true,
        itemsCount: true,
        updatedAt: true,
        author: { select: { id: true, name: true, username: true } },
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
