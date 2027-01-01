import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { FeatureFlagService } from '../feature-flag/feature-flag.service';
import { coded, t, type Locale, type MessageKey } from '../i18n';
import { PrismaService } from '../prisma/prisma.service';
import type { WearDto } from './dto/decor.dto';
import {
  DECOR,
  DECOR_COLUMNS,
  DECOR_FLAG,
  DECOR_KINDS,
  DECOR_SELECT,
  decorByKey,
  wearingOf,
  type DecorKind,
  type Wearing,
} from './decor';

export interface DecorView {
  key: string;
  kind: DecorKind;
  name: string;
  price: number;
  owned: boolean;
}

export interface DecorShop {
  coins: number;
  items: DecorView[];
  wearing: Wearing;
}

@Injectable()
export class DecorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
  ) {}

  get on(): boolean {
    return this.flags.isExplicitlyEnabled(DECOR_FLAG);
  }

  private assertOn() {
    if (!this.on) throw new NotFoundException(coded('DECOR_NOT_FOUND'));
  }

  async shop(userId: string, locale: Locale): Promise<DecorShop> {
    this.assertOn();
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        coins: true,
        ...DECOR_SELECT,
        ownedDecor: { select: { key: true } },
      },
    });
    const owned = new Set(user.ownedDecor.map((l) => l.key));
    return {
      coins: user.coins,
      items: DECOR.map((l) => ({
        ...l,
        name: t(locale, `decor.${l.key}` as MessageKey),
        owned: owned.has(l.key),
      })),
      wearing: wearingOf(user),
    };
  }

  /**
   * Takes the coins and gives the item in one transaction, and puts it on.
   * Asked twice, it is bought once: the second request finds it owned.
   */
  async buy(userId: string, key: string, locale: Locale): Promise<DecorShop> {
    this.assertOn();
    const item = decorByKey(key);
    if (!item) throw new NotFoundException(coded('DECOR_NOT_FOUND'));
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.userDecor.createMany({
        data: [{ userId, key: item.key, price: item.price }],
        skipDuplicates: true,
      });
      const paid = count
        ? await tx.user.updateMany({
            where: { id: userId, coins: { gte: item.price } },
            data: { coins: { decrement: item.price } },
          })
        : null;
      if (paid?.count === 0)
        throw new BadRequestException(
          coded('NOT_ENOUGH_COINS', { price: item.price }),
        );
      await tx.user.update({
        where: { id: userId },
        data: { [DECOR_COLUMNS[item.kind]]: item.key },
      });
    });
    return this.shop(userId, locale);
  }

  async wear(userId: string, dto: WearDto, locale: Locale): Promise<DecorShop> {
    this.assertOn();
    const asked = DECOR_KINDS.filter((k) => dto[k] !== undefined);
    const wanted = asked.flatMap((k) => dto[k] ?? []);
    const owned = await this.prisma.userDecor.count({
      where: { userId, key: { in: wanted } },
    });
    if (owned !== wanted.length)
      throw new BadRequestException(coded('DECOR_NOT_OWNED'));
    await this.prisma.user.update({
      where: { id: userId },
      data: Object.fromEntries(
        asked.map((k) => [DECOR_COLUMNS[k], dto[k] ?? null]),
      ),
    });
    return this.shop(userId, locale);
  }
}
