import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../prisma/prisma.service';
import { MediaService } from '../media/media.service';

@ApiTags('taxonomy')
@Controller()
export class TaxonomyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
  ) {}

  @Get('categories')
  @ApiOperation({
    summary: 'Categories with subcategories (Arabic and English names)',
  })
  categories() {
    return this.prisma.category.findMany({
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
  }

  @Get('maps')
  maps() {
    return this.prisma.mapAsset.findMany({
      orderBy: { nameEn: 'asc' },
      select: {
        id: true,
        slug: true,
        nameAr: true,
        nameEn: true,
        isBundled: true,
      },
    });
  }

  @Get('maps/:ref')
  @ApiOperation({ summary: 'Map asset: regions and the SVG URL' })
  async map(@Param('ref') ref: string) {
    const map = await this.prisma.mapAsset.findFirst({
      where: { OR: [{ id: ref }, { slug: ref }] },
    });
    if (!map) throw new NotFoundException('Map not found');
    const svgUrl = this.media.isConfigured()
      ? await this.media.urlFor(map.svgKey)
      : null;
    return { ...map, svgUrl };
  }
}
