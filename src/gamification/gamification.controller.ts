import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { IsBoolean, IsOptional } from 'class-validator';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { GamificationService } from './gamification.service';
import { StreakService } from './streak.service';
import { LeagueService } from './league.service';
import { BadgeService } from './badge.service';
import { DailyService } from './daily.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { FeatureFlagGuard } from '../common/guards/feature-flag.guard';
import { RequireFeature } from '../common/decorators/require-feature.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Lang, ReqLocale, SUPPORTED_LOCALES } from '../i18n';
import type { Locale } from '../i18n';

class LeaguePreferenceDto {
  /** Omitted means opted in. */
  @IsOptional() @IsBoolean() enabled?: boolean;
}

@ApiTags('gamification')
@Controller()
export class GamificationController {
  constructor(
    private readonly gamification: GamificationService,
    private readonly streaks: StreakService,
    private readonly leagues: LeagueService,
    private readonly badges: BadgeService,
    private readonly daily: DailyService,
  ) {}

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Get('me/progress')
  @ApiOperation({
    summary: 'XP, coins, streak, league standing, unlocked badges',
  })
  summary(@CurrentUser('id') userId: string, @ReqLocale() locale: Locale) {
    return this.gamification.summary(userId, locale);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Get('me/streak')
  streak(@CurrentUser('id') userId: string) {
    return this.streaks.get(userId);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard, FeatureFlagGuard)
  @RequireFeature('badges')
  @Get('me/badges')
  myBadges(@CurrentUser('id') userId: string, @ReqLocale() locale: Locale) {
    return this.badges.list(userId, locale);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard, FeatureFlagGuard)
  @RequireFeature('leagues')
  @Get('leagues/me')
  league(@CurrentUser('id') userId: string) {
    return this.leagues.getMyLeague(userId);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard, FeatureFlagGuard)
  @RequireFeature('leagues')
  @Post('leagues/preference')
  async leaguePreference(
    @CurrentUser('id') userId: string,
    @Body() body: LeaguePreferenceDto,
  ) {
    const enabled = body.enabled !== false;
    await this.leagues['prisma'].user.update({
      where: { id: userId },
      data: { leaguesEnabled: enabled },
    });
    return { enabled };
  }

  @ApiBearerAuth('bearer')
  @UseGuards(OptionalJwtAuthGuard, FeatureFlagGuard)
  @RequireFeature('daily_dose')
  @Get('daily')
  @ApiOperation({
    summary:
      "Today's Daily Dose quiz and missions (with my progress when signed in)",
  })
  @ApiQuery({ name: 'lang', required: false, enum: SUPPORTED_LOCALES })
  today(
    @Lang() lang: Locale,
    @ReqLocale() locale: Locale,
    @CurrentUser('id') userId?: string,
  ) {
    return this.daily.today(lang, userId, locale);
  }
}
