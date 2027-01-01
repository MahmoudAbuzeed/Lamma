import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { checkContent } from '../content-policy/content-policy';
import { violationOf } from '../content-policy/policy-report';
import { quranIndex } from '../content-policy/quran-corpus';
import { coded } from '../i18n';
import { MediaService } from '../media/media.service';
import { PrismaService } from '../prisma/prisma.service';
import type { DressPackDto } from './dto/occasion.dto';
import type { OccasionView } from './occasion';
import { OccasionStore } from './occasion.store';

@Injectable()
export class OccasionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: OccasionStore,
    private readonly media: MediaService,
  ) {}

  /** How many kits wait to be used, and the packs dressed already. */
  async mine(userId: string) {
    if (!this.store.on) return { available: 0, packs: [] };
    const kits = await this.prisma.occasionKit.findMany({
      where: { userId, refundedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    const packs = await Promise.all(
      kits.filter((k) => k.quizId).map((k) => this.store.view(k)),
    );
    return {
      available: kits.filter((k) => !k.usedAt).length,
      packs: packs.filter((p): p is OccasionView => !!p),
    };
  }

  /**
   * Dresses a private pack. The first time spends a kit; changing the name,
   * the picture or the occasion of a dressed pack is free.
   */
  async dress(
    userId: string,
    quizId: string,
    dto: DressPackDto,
  ): Promise<OccasionView> {
    if (!this.store.on) throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    const quiz = await this.prisma.quiz.findUnique({
      where: { id: quizId },
      select: { authorId: true, status: true },
    });
    if (!quiz || quiz.authorId !== userId || quiz.status === 'REMOVED')
      throw new NotFoundException(coded('QUIZ_NOT_FOUND'));
    // Its pictures are of a person who never asked to be on a public page.
    if (quiz.status !== 'PRIVATE' && quiz.status !== 'DRAFT')
      throw new BadRequestException(coded('OCCASION_PRIVATE_ONLY'));
    const name = this.nameOf(dto.name);
    if (dto.photoId) await this.media.assertAvatarAsset(userId, dto.photoId);

    const data = {
      occasion: dto.occasion,
      name,
      ...(dto.photoId !== undefined && { photoId: dto.photoId }),
    };
    if (!(await this.store.kitOf(quizId)))
      await this.spend(userId, quizId, data);
    else await this.prisma.occasionKit.update({ where: { quizId }, data });
    await this.store.seal(quizId);
    const view = await this.store.view(
      await this.prisma.occasionKit.findUniqueOrThrow({ where: { quizId } }),
    );
    return view!;
  }

  /** Takes the oldest kit that waits. Two packs at once never share one. */
  private async spend(
    userId: string,
    quizId: string,
    data: { occasion: string; name: string; photoId?: string | null },
  ) {
    await this.prisma.$transaction(async (tx) => {
      // A kit that was refunded leaves the pack free to be dressed again.
      await tx.occasionKit.updateMany({
        where: { quizId, refundedAt: { not: null } },
        data: { quizId: null },
      });
      const kit = await tx.occasionKit.findFirst({
        where: { userId, usedAt: null, refundedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      const won = kit
        ? await tx.occasionKit.updateMany({
            where: { id: kit.id, usedAt: null, refundedAt: null },
            data: { ...data, quizId, usedAt: new Date() },
          })
        : null;
      if (won?.count !== 1)
        throw new ForbiddenException(coded('OCCASION_KIT_NEEDED'));
    });
  }

  private nameOf(raw: string): string {
    const name = raw.replace(/\s+/g, ' ').trim();
    if (!name)
      throw new BadRequestException(
        coded('BAD_REQUEST', undefined, { details: ['name is empty'] }),
      );
    const { blocked } = checkContent({ title: name }, quranIndex());
    if (blocked.length)
      throw new BadRequestException(
        coded('CONTENT_POLICY', undefined, {
          errors: blocked.map((hit) => violationOf({ ...hit, path: 'name' })),
        }),
      );
    return name;
  }
}
