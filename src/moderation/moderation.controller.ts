import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ModeratorGuard } from '../common/guards/moderator.guard';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ModerationService, type ModerationScope } from './moderation.service';
import {
  BanUserDto,
  ModerationListQuery,
  ModerationRoomsQuery,
  WarnUserDto,
} from './dto/moderation.dto';

/**
 * The moderator tools: the admin pages (an Architecto admin's token) and the
 * app of a super admin (their own session) call the same routes.
 */
type StaffAwareActor = { id: string; isStaff?: boolean };

/**
 * An Architecto admin (staff token) acts as the admin pages do and may act on
 * an app admin or a moderator; a super admin in the app may not.
 */
const scopeOf = (actor: StaffAwareActor): ModerationScope =>
  actor.isStaff ? 'admin' : 'moderator';

@ApiTags('moderation')
@ApiBearerAuth('bearer')
@UseGuards(ModeratorGuard)
@Controller('admin/moderation')
export class ModerationController {
  constructor(private readonly moderation: ModerationService) {}

  @Get('banned')
  @ApiOperation({ summary: 'Banned accounts, most recent ban first' })
  banned(@Query() q: ModerationListQuery) {
    return this.moderation.banned(q);
  }

  @Get('warned')
  @ApiOperation({
    summary: 'Players with a warning, most recently warned first',
  })
  warned(@Query() q: ModerationListQuery) {
    return this.moderation.warned(q);
  }

  @Get('users/:id')
  @ApiOperation({ summary: 'A player’s ban and warnings' })
  user(@Param('id') id: string) {
    return this.moderation.card(id);
  }

  @Post('users/:id/warnings')
  @ApiOperation({
    summary: 'Warn a player; the app shows the reason until they read it',
  })
  warn(
    @CurrentUser() actor: StaffAwareActor,
    @Param('id') id: string,
    @Body() dto: WarnUserDto,
  ) {
    return this.moderation.warn(actor.id, id, dto, scopeOf(actor));
  }

  @Post('users/:id/ban')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Ban a player: signed out everywhere at once, and no sign-in or new account with the same email, phone, Google or Apple until unbanned',
  })
  ban(
    @CurrentUser() actor: StaffAwareActor,
    @Param('id') id: string,
    @Body() dto: BanUserDto,
  ) {
    return this.moderation.ban(actor.id, id, dto, scopeOf(actor));
  }

  @Post('users/:id/unban')
  @HttpCode(200)
  @ApiOperation({ summary: 'Lift a ban' })
  unban(@CurrentUser('id') actorId: string, @Param('id') id: string) {
    return this.moderation.unban(actorId, id);
  }

  @Get('rooms')
  @ApiOperation({
    summary: 'Every room, private and unlisted ones included',
  })
  rooms(@Query() q: ModerationRoomsQuery) {
    return this.moderation.liveRooms(q);
  }

  @Get('rooms/:id')
  @ApiOperation({
    summary: 'A reported room as an unseen watcher sees it (no call seat)',
  })
  room(@Param('id') id: string) {
    return this.moderation.roomView(id);
  }

  @Post('rooms/:id/watch')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Watch a reported room unseen (super admins only): its state, the running match and a hidden, listen-only call seat',
  })
  async watch(@CurrentUser() actor: StaffAwareActor, @Param('id') id: string) {
    const view = await this.moderation.watch(
      actor.id,
      id,
      actor.isStaff ? 'panel' : 'app',
    );
    return {
      ...view,
      livekit: await this.moderation.watchCallToken(actor.id, id, view.until),
    };
  }
}

/** A player's own warnings. */
@ApiTags('moderation')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('me/warnings')
export class MyWarningsController {
  constructor(private readonly moderation: ModerationService) {}

  @Get()
  @ApiOperation({ summary: 'Warnings you have not acknowledged yet' })
  mine(@CurrentUser('id') userId: string) {
    return this.moderation.myWarnings(userId);
  }

  @Post(':id/ack')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark a warning as read' })
  acknowledge(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.moderation.acknowledge(userId, id);
  }
}
