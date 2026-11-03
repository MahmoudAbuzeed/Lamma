import {
  Controller,
  Get,
  NotFoundException,
  Param,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { MediaService } from '../media/media.service';
import { coded, localizedField, ReqLocale } from '../i18n';
import type { Locale } from '../i18n';

@ApiTags('taxonomy')
@ApiBearerAuth('bearer')
@UseGuards(OptionalJwtAuthGuard)
@Controller()
export class TaxonomyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
  ) {}

  @Get('categories')
  @ApiOperation({
    summary:
      'Categories with subcategories (`name` in the request locale plus Arabic and English)',
  })
  async categories(@ReqLocale() locale: Locale) {
    const rows = await this.prisma.category.findMany({
      orderBy: { order: 'asc' },
      select: {
        id: true,
        slug: true,
        nameAr: true,
        nameEn: true,
        icon: true,
        order: true,
        subcategories: {
          orderBy: { order: 'asc' },
          select: {
            id: true,
            slug: true,
            nameAr: true,
            nameEn: true,
            order: true,
          },
        },
      },
    });
    return rows.map((c) => ({
      ...c,
      name: localizedField(locale, c.nameAr, c.nameEn),
      subcategories: c.subcategories.map((s) => ({
        ...s,
        name: localizedField(locale, s.nameAr, s.nameEn),
      })),
    }));
  }

  @Get('maps')
  async maps(@ReqLocale() locale: Locale) {
    const rows = await this.prisma.mapAsset.findMany({
      orderBy: { nameEn: 'asc' },
      select: {
        id: true,
        slug: true,
        nameAr: true,
        nameEn: true,
        isBundled: true,
      },
    });
    return rows.map((m) => ({
      ...m,
      name: localizedField(locale, m.nameAr, m.nameEn),
    }));
  }

  @Get('maps/:ref')
  @ApiOperation({ summary: 'Map asset: regions and the SVG URL' })
  async map(@Param('ref') ref: string, @ReqLocale() locale: Locale) {
    const map = await this.prisma.mapAsset.findFirst({
      where: { OR: [{ id: ref }, { slug: ref }] },
    });
    if (!map) throw new NotFoundException(coded('MAP_NOT_FOUND'));
    const svgUrl = this.media.isConfigured()
      ? await this.media.urlFor(map.svgKey)
      : null;
    return {
      ...map,
      name: localizedField(locale, map.nameAr, map.nameEn),
      svgUrl,
    };
  }
}
