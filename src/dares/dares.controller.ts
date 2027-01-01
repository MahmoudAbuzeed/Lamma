import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { ReqLocale, type Locale } from '../i18n';
import { DaresService } from './dares.service';
import { CreateDareDto } from './dto/dares.dto';

@ApiTags('dares')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('dares')
export class DaresController {
  constructor(private readonly dares: DaresService) {}

  @Get()
  @ApiOperation({ summary: 'The dares I sent or answered this week' })
  mine(@CurrentUser('id') userId: string, @ReqLocale() locale: Locale) {
    return this.dares.mine(userId, locale);
  }

  @Throttle({ short: { limit: 3, ttl: 1000 } })
  @Post()
  @ApiOperation({
    summary: 'Keep the round I just finished for a day, behind a link',
  })
  create(@CurrentUser('id') userId: string, @Body() dto: CreateDareDto) {
    return this.dares.create(userId, dto);
  }

  @Get(':code')
  @ApiOperation({ summary: 'A dare: whose it is, their score and mine' })
  view(
    @CurrentUser('id') userId: string,
    @Param('code') code: string,
    @ReqLocale() locale: Locale,
  ) {
    return this.dares.view(userId, code, locale);
  }

  @Get(':code/round')
  @ApiOperation({
    summary: 'The quiz of a dare, with the very questions it was made on',
  })
  round(@CurrentUser('id') userId: string, @Param('code') code: string) {
    return this.dares.round(userId, code);
  }

  @Post(':code/plays')
  @ApiOperation({ summary: 'Start the game with no quiz a dare was made on' })
  play(@CurrentUser('id') userId: string, @Param('code') code: string) {
    return this.dares.play(userId, code);
  }
}
