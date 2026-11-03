import {
  Body,
  Controller,
  Headers,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExcludeEndpoint,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { SKIP_ALL_THROTTLERS } from '../common/throttlers';
import type { Request } from 'express';
import { LivekitService } from './livekit.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';

@ApiTags('livekit')
@Controller()
export class LivekitController {
  constructor(private readonly livekit: LivekitService) {}

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Post('rooms/:id/livekit/token')
  @ApiOperation({
    summary:
      'Mint a LiveKit token for this room (players publish, spectators subscribe)',
  })
  token(@CurrentUser('id') userId: string, @Param('id') roomId: string) {
    return this.livekit.token(userId, roomId);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Post('rooms/:id/livekit/mute')
  @ApiOperation({ summary: 'Host: mute one participant or everyone' })
  mute(
    @CurrentUser('id') userId: string,
    @Param('id') roomId: string,
    @Body() body: { userId?: string },
  ) {
    return this.livekit.mute(userId, roomId, body?.userId);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Post('rooms/:id/livekit/kick')
  kick(
    @CurrentUser('id') userId: string,
    @Param('id') roomId: string,
    @Body() body: { userId: string },
  ) {
    return this.livekit.kick(userId, roomId, body.userId);
  }

  @ApiExcludeEndpoint()
  @SkipThrottle(SKIP_ALL_THROTTLERS)
  @Post('livekit/webhook')
  webhook(
    @Req() req: Request,
    @Headers('authorization') authorization?: string,
  ) {
    const body = req.body as unknown;
    const raw = Buffer.isBuffer(body)
      ? body.toString('utf8')
      : ((req as Request & { rawBody?: Buffer }).rawBody?.toString('utf8') ??
        JSON.stringify(body ?? {}));
    return this.livekit.webhook(raw, authorization);
  }
}
