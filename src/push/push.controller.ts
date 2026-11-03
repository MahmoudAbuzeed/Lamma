import {
  Body,
  Controller,
  Delete,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { DevicePlatform } from '@prisma/client';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { PushService } from './push.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { DEFAULT_LOCALE, IsLocale } from '../i18n';

class RegisterDeviceDto {
  @IsString() @MaxLength(512) token: string;
  @IsEnum(DevicePlatform) platform: DevicePlatform;
  @IsOptional() @IsLocale() lang?: string;
}

@ApiTags('push')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('push')
export class PushController {
  constructor(private readonly push: PushService) {}

  @Post('devices')
  register(@CurrentUser('id') userId: string, @Body() dto: RegisterDeviceDto) {
    return this.push.register(
      userId,
      dto.token,
      dto.platform,
      dto.lang ?? DEFAULT_LOCALE,
    );
  }

  @Delete('devices/:token')
  unregister(@CurrentUser('id') userId: string, @Param('token') token: string) {
    return this.push.unregister(userId, token);
  }
}
