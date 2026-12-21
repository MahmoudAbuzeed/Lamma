import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { SKIP_ALL_THROTTLERS } from '../common/throttlers';
import { MediaService } from './media.service';
import { CompleteDto, PresignDto } from './dto/media.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ReqLocale } from '../i18n';
import type { Locale } from '../i18n';

/**
 * An `<img>` on another origin (the admin pages, a web client) follows this
 * redirect, and helmet's same-origin resource policy would make the browser
 * drop the picture before it reaches storage.
 */
function pictureRedirect(res: Response, target: string): void {
  res.setHeader('cache-control', 'public, max-age=300');
  res.setHeader('cross-origin-resource-policy', 'cross-origin');
  res.redirect(302, target);
}

@ApiTags('media')
@Controller('media')
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Throttle({ medium: { limit: 30, ttl: 10_000 } })
  @Post('presign')
  @ApiOperation({ summary: 'Reserve an asset and get a presigned PUT URL' })
  presign(@CurrentUser('id') userId: string, @Body() dto: PresignDto) {
    return this.media.presign(userId, dto);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Post(':id/complete')
  @ApiOperation({
    summary: 'Mark the upload done; processing starts (poll GET /media/:id)',
  })
  complete(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: CompleteDto,
  ) {
    return this.media.complete(userId, id, dto);
  }

  // Image tags send no bearer, so a screen of avatars would count against one IP.
  @SkipThrottle(SKIP_ALL_THROTTLERS)
  @Get(':id/avatar')
  @ApiOperation({
    summary: 'Redirect to the profile-picture thumbnail; the link in avatarUrl',
  })
  async avatar(@Param('id') id: string, @Res() res: Response) {
    pictureRedirect(res, await this.media.avatarTarget(id));
  }

  // Cover art loads in lists of quiz cards: unthrottled, like avatars.
  @SkipThrottle(SKIP_ALL_THROTTLERS)
  @Get(':id/cover')
  @ApiOperation({
    summary:
      'Redirect to a quiz cover (the 800 px image); the link for coverMediaId',
  })
  async cover(@Param('id') id: string, @Res() res: Response) {
    pictureRedirect(res, await this.media.coverTarget(id));
  }

  @ApiBearerAuth('bearer')
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id')
  get(
    @Param('id') id: string,
    @ReqLocale() locale: Locale,
    @CurrentUser('id') userId?: string,
  ) {
    return this.media.get(userId, id, locale);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Delete(':id')
  remove(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.media.remove(userId, id);
  }
}
