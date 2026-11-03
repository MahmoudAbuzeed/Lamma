import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { MediaService } from './media.service';
import { CompleteDto, PresignDto } from './dto/media.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ReqLocale } from '../i18n';
import type { Locale } from '../i18n';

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
