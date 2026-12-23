import {
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { HeadToHeadService } from './head-to-head.service';
import {
  HeadToHeadGamesQuery,
  HeadToHeadListQuery,
} from './dto/head-to-head.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ReqLocale } from '../i18n';

@ApiTags('social')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('social/head-to-head')
export class HeadToHeadController {
  constructor(private readonly headToHead: HeadToHeadService) {}

  @Get()
  @ApiOperation({
    summary:
      'My record against each player I finished a live match with, the latest opponent first',
  })
  list(@CurrentUser('id') userId: string, @Query() q: HeadToHeadListQuery) {
    return this.headToHead.list(userId, {
      ids: q.ids === undefined ? undefined : q.ids.split(',').filter(Boolean),
      limit: q.limit,
    });
  }

  @Get(':userId')
  @ApiOperation({
    summary:
      'My record against one player since our last reset, and a reset that waits for an answer',
  })
  get(@CurrentUser('id') userId: string, @Param('userId') otherId: string) {
    return this.headToHead.get(userId, otherId);
  }

  @Get(':userId/games')
  @ApiOperation({
    summary: 'The matches behind the record, newest first, 20 a page',
  })
  games(
    @CurrentUser('id') userId: string,
    @Param('userId') otherId: string,
    @Query() q: HeadToHeadGamesQuery,
    @ReqLocale() locale: string,
  ) {
    return this.headToHead.games(userId, otherId, q.cursor, locale);
  }

  @Throttle({ long: { limit: 30, ttl: 3_600_000 } })
  @Post(':userId/reset')
  @ApiOperation({
    summary:
      'Agree to reset the record: PENDING until the other player agrees too, RESET once both have',
  })
  reset(@CurrentUser('id') userId: string, @Param('userId') otherId: string) {
    return this.headToHead.requestReset(userId, otherId);
  }

  @Delete(':userId/reset')
  @ApiOperation({
    summary: "Take back my request to reset, or decline the other player's",
  })
  cancelReset(
    @CurrentUser('id') userId: string,
    @Param('userId') otherId: string,
  ) {
    return this.headToHead.cancelReset(userId, otherId);
  }
}
