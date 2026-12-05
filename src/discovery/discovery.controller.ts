import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { QuizFormat } from '@prisma/client';
import { DiscoveryService } from './discovery.service';
import { PrismaService } from '../prisma/prisma.service';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Lang, OptionalLang, SUPPORTED_LOCALES } from '../i18n';
import type { Locale } from '../i18n';
import { isDifficultyLevel } from '../mode/difficulty';
import { canonicalCountry } from '../content-policy/palestine';

const LANG_QUERY = {
  name: 'lang',
  required: false,
  enum: SUPPORTED_LOCALES,
} as const;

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
  @ApiQuery(LANG_QUERY)
  search(
    @Query('q') q = '',
    @OptionalLang() lang?: Locale,
    @Query('format') format?: QuizFormat,
    @Query('categoryId') categoryId?: string,
    @Query('limit') limit?: string,
    @Query('formats') formats?: string,
  ) {
    return this.discovery.search(q, {
      lang,
      format,
      formats: formats
        ?.split(',')
        .map((f) => f.trim())
        .filter((f): f is QuizFormat =>
          (Object.values(QuizFormat) as string[]).includes(f),
        ),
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
  @ApiQuery(LANG_QUERY)
  async discover(
    @Lang() lang: Locale,
    @Query('country') country?: string,
    @CurrentUser('id') userId?: string,
  ) {
    let c = canonicalCountry(country) ?? null;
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
  @ApiQuery(LANG_QUERY)
  random(
    @OptionalLang() lang?: Locale,
    @Query('format') format?: QuizFormat,
    @Query('difficulty') difficulty?: string,
  ) {
    return this.discovery.random(
      lang,
      format,
      isDifficultyLevel(difficulty) ? difficulty : undefined,
    );
  }

  @Get('creators/:username')
  creator(@Param('username') username: string) {
    return this.discovery.creator(username);
  }
}
