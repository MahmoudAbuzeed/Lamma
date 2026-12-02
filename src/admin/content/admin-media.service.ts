import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { MediaService } from '../../media/media.service';
import { CompleteDto } from '../../media/dto/media.dto';
import { coded } from '../../i18n';
import { HouseAuthorService } from '../house-author.service';
import type { AdminPresignDto } from './dto/admin-quiz.dto';

/**
 * Uploads made from the admin pages belong to the quiz they are for (its
 * author), or to «لمّة» for a pack the admins make, never to the admin.
 */
@Injectable()
export class AdminMediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly house: HouseAuthorService,
  ) {}

  async presign(dto: AdminPresignDto) {
    const { quizId, ...presign } = dto;
    return this.media.presign(await this.ownerFor(quizId), presign);
  }

  async complete(assetId: string, dto: CompleteDto) {
    return this.media.complete(await this.ownerOf(assetId), assetId, dto);
  }

  async get(assetId: string) {
    return this.media.get(await this.ownerOf(assetId), assetId, 'en');
  }

  private async ownerFor(quizId?: string): Promise<string> {
    if (!quizId) return this.house.id();
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: { authorId: true },
    });
    if (!quiz) throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    return quiz.authorId;
  }

  private async ownerOf(assetId: string): Promise<string> {
    const asset = await this.prisma.mediaAsset.findUnique({
      where: { id: assetId },
      select: { ownerId: true },
    });
    if (!asset) throw new NotFoundException(coded('MEDIA_NOT_FOUND'));
    return asset.ownerId;
  }
}
