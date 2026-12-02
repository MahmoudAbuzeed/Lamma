import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { LAMMA_USERNAME } from '../pack/pack.constants';
import { coded } from '../i18n';

/** The «لمّة» account: author of the launch catalogue and of every pack an admin makes. */
@Injectable()
export class HouseAuthorService {
  private cached?: string;

  constructor(private readonly prisma: PrismaService) {}

  async id(): Promise<string> {
    if (this.cached) return this.cached;
    const user = await this.prisma.user.findUnique({
      where: { username: LAMMA_USERNAME },
      select: { id: true },
    });
    if (!user) throw new NotFoundException(coded('USER_NOT_FOUND'));
    this.cached = user.id;
    return user.id;
  }
}
