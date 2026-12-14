import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { RoomService } from './room.service';
import { CreateInviteDto, CreateRoomDto, StartMatchDto } from './dto/room.dto';
import { MatchEngine } from '../match/match.engine';
import { PushService } from '../push/push.service';
import { runInBackground } from '../common/utils/run-in-background';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { OptionalLang, SUPPORTED_LOCALES } from '../i18n';
import type { Locale } from '../i18n';

@ApiTags('rooms')
@Controller()
export class RoomController {
  constructor(
    private readonly rooms: RoomService,
    private readonly engine: MatchEngine,
    private readonly push: PushService,
  ) {}

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Throttle({ long: { limit: 30, ttl: 3_600_000 } })
  @Post('rooms')
  @ApiOperation({ summary: 'Create a room (you become host)' })
  async create(@CurrentUser('id') userId: string, @Body() dto: CreateRoomDto) {
    const state = await this.rooms.create(userId, dto);
    runInBackground(
      this.push.notifyFriendsRoomOpened(
        userId,
        state.room.id,
        state.room.code,
        state.room.title,
      ),
      'push.room_opened',
    );
    return state;
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Get('rooms/mine')
  mine(@CurrentUser('id') userId: string) {
    return this.rooms.myRooms(userId);
  }

  @Get('rooms/public')
  @ApiOperation({ summary: 'Public lobby' })
  @ApiQuery({ name: 'lang', required: false, enum: SUPPORTED_LOCALES })
  publicRooms(@OptionalLang() lang?: Locale, @Query('cursor') cursor?: string) {
    return this.rooms.publicRooms(lang, cursor);
  }

  @Get('rooms/code/:code')
  @ApiOperation({ summary: 'Resolve a room code (from a deep link)' })
  async byCode(@Param('code') code: string) {
    const room = await this.rooms.byCode(code);
    return this.rooms.state(room.id);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Get('rooms/:id')
  state(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.rooms.state(id, userId);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Post('rooms/:id/invites')
  @ApiOperation({
    summary: 'Create an invite code + deep link (WhatsApp-ready)',
  })
  invite(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: CreateInviteDto,
  ) {
    return this.rooms.createInvite(userId, id, dto.toUserId);
  }

  @Get('invites/:code')
  resolveInvite(@Param('code') code: string) {
    return this.rooms.resolveInvite(code);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Post('rooms/:id/start')
  @ApiOperation({
    summary:
      'Host: start a match (also available over the socket as room:start)',
  })
  async start(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: StartMatchDto,
  ) {
    const res = await this.engine.start(userId, id, {
      quizId: dto.quizId,
      modeId: dto.modeId,
      kind: dto.kind,
      difficulty: dto.difficulty,
      itemCount: dto.itemCount,
      itemSeconds: dto.itemSeconds,
      partyFlow: dto.partyFlow,
      hostPlays: dto.hostPlays,
      targetScore: dto.targetScore,
      actSeconds: dto.actSeconds,
    });
    runInBackground(
      this.push.notifyMatchStarting(id, res.matchId),
      'push.match_starting',
    );
    return res;
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Post('rooms/:id/close')
  async close(@CurrentUser('id') userId: string, @Param('id') id: string) {
    await this.rooms.assertHost(userId, id);
    return this.rooms.close(id);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Get('matches/:id')
  @ApiOperation({
    summary: 'Match snapshot (same shape as the socket match:snapshot)',
  })
  match(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.engine.snapshot(id, userId);
  }
}
