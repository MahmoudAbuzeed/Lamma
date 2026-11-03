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
import { IsEnum, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { PushService } from './push.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { SUPPORTED_LOCALES } from '../common/constants/locales';

class RegisterDeviceDto {
  @IsString() @MaxLength(512) token: string;
  @IsEnum(DevicePlatform) platform: DevicePlatform;
  @IsOptional() @IsIn(SUPPORTED_LOCALES) lang?: string;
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
      dto.lang ?? 'ar-EG',
    );
  }

  @Delete('devices/:token')
  unregister(@Param('token') token: string) {
    return this.push.unregister(token);
  }
}
