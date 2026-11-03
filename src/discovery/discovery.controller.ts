import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { QuizFormat } from '@prisma/client';
import { DiscoveryService } from './discovery.service';
import { PrismaService } from '../prisma/prisma.service';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';

@ApiTags('discovery')
@Controller()
export class DiscoveryController {
  constructor(
    private readonly discovery: DiscoveryService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('search')
  @ApiOperation({
    summary: 'Search published quizzes (titles, descriptions, tags)',
  })
  search(
    @Query('q') q = '',
    @Query('lang') lang?: string,
    @Query('format') format?: QuizFormat,
    @Query('categoryId') categoryId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.discovery.search(q, {
      lang,
      format,
      categoryId,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @ApiBearerAuth('bearer')
  @UseGuards(OptionalJwtAuthGuard)
  @Get('discover')
  @ApiOperation({
    summary: 'Home feed: featured, popular, new, near you, for you',
  })
  async discover(
    @Query('lang') lang = 'ar-EG',
    @Query('country') country?: string,
    @CurrentUser('id') userId?: string,
  ) {
    let c = country?.toUpperCase() ?? null;
    if (!c && userId) {
      const u = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { country: true },
      });
      c = u?.country ?? null;
    }
    return this.discovery.discover(lang, c, userId);
  }

  @Get('discover/random')
  @ApiOperation({ summary: 'One random published quiz' })
  random(@Query('lang') lang?: string, @Query('format') format?: QuizFormat) {
    return this.discovery.random(lang, format);
  }

  @Get('creators/:username')
  creator(@Param('username') username: string) {
    return this.discovery.creator(username);
  }
}
