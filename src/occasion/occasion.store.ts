import { Injectable } from '@nestjs/common';
import type { OccasionKit } from '@prisma/client';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { MediaService } from '../media/media.service';
import { PrismaService } from '../prisma/prisma.service';
import type { QuizDocument } from '../quiz/quiz-document';
import { OCCASION_FLAG, isOccasion, type OccasionView } from './occasion';

/**
 * What the packs and the rooms need to know of a dressed pack. Its pictures
 * are of a real person, so they are sealed: no open route shows them, a link
 * goes only to the room that plays the pack, and they go when the pack goes.
 */
@Injectable()
export class OccasionStore {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
    private readonly media: MediaService,
  ) {}

  get on(): boolean {
    return this.flags.isExplicitlyEnabled(OCCASION_FLAG);
  }

  /** The kit a pack is dressed with. A refunded one dresses nothing. */
  async kitOf(quizId: string): Promise<OccasionKit | null> {
    const kit = await this.prisma.occasionKit.findUnique({ where: { quizId } });
    return kit && !kit.refundedAt ? kit : null;
  }

  /** What a room that plays this pack is dressed with, or null. */
  async dressOf(quizId?: string | null): Promise<OccasionView | null> {
    if (!quizId || !this.on) return null;
    const kit = await this.kitOf(quizId);
    return kit ? this.view(kit) : null;
  }

  async view(kit: OccasionKit): Promise<OccasionView | null> {
    if (!kit.quizId || !kit.name || !isOccasion(kit.occasion)) return null;
    return {
      quizId: kit.quizId,
      occasion: kit.occasion,
      name: kit.name,
      photoUrl: kit.photoId ? await this.media.linkFor(kit.photoId) : null,
    };
  }

  /**
   * Every picture of the pack, in any version of it, and the person's own. The
   * player's profile picture is not the pack's, even when it shows it.
   */
  private async picturesOf(kit: OccasionKit, quizId: string) {
    const versions = await this.prisma.quizVersion.findMany({
      where: { quizId },
      select: { doc: true },
    });
    const ids = versions.flatMap(
      (v) =>
        (v.doc as unknown as QuizDocument).media?.map((m) => m.assetId) ?? [],
    );
    const owner = await this.prisma.user.findUnique({
      where: { id: kit.userId },
      select: { avatarMediaId: true },
    });
    const all = new Set([...ids, ...(kit.photoId ? [kit.photoId] : [])]);
    if (owner?.avatarMediaId) all.delete(owner.avatarMediaId);
    return [...all];
  }

  /** Seals the pictures of a dressed pack: when it is dressed and at every publish. */
  async seal(quizId: string): Promise<void> {
    const kit = await this.kitOf(quizId);
    if (!kit) return;
    await this.prisma.mediaAsset.updateMany({
      where: {
        id: { in: await this.picturesOf(kit, quizId) },
        ownerId: kit.userId,
      },
      data: { isPrivate: true },
    });
  }

  /**
   * The pack is gone, and its pictures with it: the files as well as the rows.
   * One that another pack of the same player still shows is left to that pack.
   */
  async removePictures(quizId: string): Promise<void> {
    const kit = await this.prisma.occasionKit.findUnique({ where: { quizId } });
    if (!kit) return;
    const ids = await this.picturesOf(kit, quizId);
    const kept = new Set<string>();
    if (ids.length) {
      const others = await this.prisma.quizVersion.findMany({
        where: {
          quizId: { not: quizId },
          quiz: { authorId: kit.userId, status: { not: 'REMOVED' } },
        },
        select: { doc: true },
      });
      for (const v of others)
        for (const m of (v.doc as unknown as QuizDocument).media ?? [])
          kept.add(m.assetId);
    }
    const sealed = await this.prisma.mediaAsset.findMany({
      where: { id: { in: ids }, ownerId: kit.userId, isPrivate: true },
      select: { id: true },
    });
    for (const { id } of sealed)
      if (!kept.has(id)) await this.media.remove(kit.userId, id);
    await this.prisma.occasionKit.update({
      where: { id: kit.id },
      data: { name: null, photoId: null },
    });
  }
}
