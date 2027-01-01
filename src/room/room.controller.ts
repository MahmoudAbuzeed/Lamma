import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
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
import {
  CreateInviteDto,
  CreateRoomDto,
  PinRoomDto,
  RenameRoomDto,
  StartMatchDto,
} from './dto/room.dto';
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
        // The host is in the room, so its code is in the state.
        state.room.code ?? '',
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

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Get('rooms/lobby')
  @ApiOperation({
    summary:
      'Home list: open public rooms and listed private rooms, with what you can do in each (`access`)',
  })
  @ApiQuery({ name: 'lang', required: false, enum: SUPPORTED_LOCALES })
  lobby(
    @CurrentUser('id') userId: string,
    @OptionalLang() lang?: Locale,
    @Query('cursor') cursor?: string,
  ) {
    return this.rooms.lobby(userId, lang, cursor);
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
  @Throttle({ medium: { limit: 10, ttl: 60_000 } })
  @Post('rooms/:id/requests')
  @ApiOperation({
    summary: "Ask a listed private room's host to let you in",
  })
  requestJoin(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.rooms.requestJoin(userId, id);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Delete('rooms/:id/requests/mine')
  @ApiOperation({ summary: 'Take back your request to join' })
  cancelJoinRequest(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
  ) {
    return this.rooms.cancelJoinRequest(userId, id);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Get('rooms/:id/requests')
  @ApiOperation({ summary: 'Host: requests to join waiting for an answer' })
  joinRequests(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.rooms.joinRequests(userId, id);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Post('rooms/:id/requests/:requestId/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Host: let a player in' })
  approveJoinRequest(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Param('requestId') requestId: string,
  ) {
    return this.rooms.decideJoinRequest(userId, id, requestId, true);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Post('rooms/:id/requests/:requestId/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'Host: turn a player down' })
  rejectJoinRequest(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Param('requestId') requestId: string,
  ) {
    return this.rooms.decideJoinRequest(userId, id, requestId, false);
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
      answerWay: dto.answerWay,
      targetScore: dto.targetScore,
      actSeconds: dto.actSeconds,
      length: dto.length,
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
    await this.rooms.assertCanClose(userId, id);
    return this.rooms.close(id);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Patch('rooms/:id')
  @ApiOperation({
    summary: 'Rename a room (its host, or the owner of a pinned one)',
  })
  rename(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: RenameRoomDto,
  ) {
    return this.rooms.rename(userId, id, dto.title);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Post('rooms/:id/pin')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Host: pin the room, so it stays when everyone leaves and its players find it again',
  })
  pin(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: PinRoomDto,
  ) {
    return this.rooms.pin(userId, id, dto.title);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Delete('rooms/:id/pin')
  @ApiOperation({
    summary: 'Owner: unpin the room; it closes when nobody is in it',
  })
  unpin(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.rooms.unpin(userId, id);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Delete('rooms/:id/pin/mine')
  @ApiOperation({ summary: 'Take a pinned room off your home' })
  forget(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.rooms.forget(userId, id);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Throttle({ long: { limit: 10, ttl: 3_600_000 } })
  @Post('rooms/:id/call')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Tell the players of a pinned room that you are in it',
  })
  call(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.rooms.callPlayers(userId, id);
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
