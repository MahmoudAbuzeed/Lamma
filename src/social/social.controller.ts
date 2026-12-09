import {
  Body,
  Controller,
  Delete,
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
import { SocialService } from './social.service';
import { FriendRequestDto, SearchUsersQuery } from './dto/social.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { searchQuery } from '../common/utils/search-term';

@ApiTags('social')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('social')
export class SocialController {
  constructor(private readonly social: SocialService) {}

  @Get('friends')
  @ApiOperation({ summary: 'Friends with live presence (online first)' })
  @ApiQuery(searchQuery('Filter by name or @username'))
  friends(@CurrentUser('id') userId: string, @Query('q') q?: string) {
    return this.social.friends(userId, q);
  }

  @Get('requests')
  requests(@CurrentUser('id') userId: string) {
    return this.social.requests(userId);
  }

  @Throttle({ long: { limit: 60, ttl: 3_600_000 } })
  @Post('requests')
  @ApiOperation({
    summary:
      'Send a friend request by userId or username (auto-accepts a pending reverse request)',
  })
  request(@CurrentUser('id') userId: string, @Body() dto: FriendRequestDto) {
    return this.social.request(userId, dto);
  }

  @Post('requests/:id/accept')
  accept(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.social.accept(userId, id);
  }

  @Post('requests/:id/decline')
  decline(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.social.decline(userId, id);
  }

  @Delete('friends/:userId')
  remove(@CurrentUser('id') userId: string, @Param('userId') friendId: string) {
    return this.social.remove(userId, friendId);
  }

  @Get('blocked')
  @ApiOperation({ summary: 'The people I blocked, newest first' })
  blocked(@CurrentUser('id') userId: string) {
    return this.social.blocked(userId);
  }

  @Post('block/:userId')
  block(@CurrentUser('id') userId: string, @Param('userId') targetId: string) {
    return this.social.block(userId, targetId);
  }

  @Delete('block/:userId')
  unblock(
    @CurrentUser('id') userId: string,
    @Param('userId') targetId: string,
  ) {
    return this.social.unblock(userId, targetId);
  }

  @Get('users')
  search(@CurrentUser('id') userId: string, @Query() q: SearchUsersQuery) {
    return this.social.search(userId, q.q);
  }

  @Get('presence')
  presence(@Query('ids') ids = '') {
    return this.social.presence(ids.split(',').filter(Boolean));
  }

  @Post('invite-link')
  inviteLink(@CurrentUser('id') userId: string) {
    return this.social.inviteLink(userId);
  }

  @Post('invite-link/:code/accept')
  acceptInvite(@CurrentUser('id') userId: string, @Param('code') code: string) {
    return this.social.acceptInviteLink(userId, code);
  }
}
