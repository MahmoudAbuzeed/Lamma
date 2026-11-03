import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { RecognitionService } from './recognition.service';
import { HandwritingDto, VoiceDto } from './dto/recognition.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequireFeature } from '../common/decorators/require-feature.decorator';
import { FeatureFlagGuard } from '../common/guards/feature-flag.guard';

@ApiTags('recognition')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard, FeatureFlagGuard)
@Controller('recognition')
export class RecognitionController {
  constructor(private readonly recognition: RecognitionService) {}

  @RequireFeature('handwriting_input')
  @Throttle({
    short: { limit: 4, ttl: 1000 },
    long: { limit: 300, ttl: 60_000 },
  })
  @Post('handwriting')
  @ApiOperation({
    summary:
      'Server fallback for handwriting: strokes image → text candidates (+ match when item given)',
  })
  handwriting(@CurrentUser('id') userId: string, @Body() dto: HandwritingDto) {
    return this.recognition.handwriting(userId, dto);
  }

  @RequireFeature('voice_input')
  @Throttle({
    short: { limit: 4, ttl: 1000 },
    long: { limit: 300, ttl: 60_000 },
  })
  @Post('voice')
  @ApiOperation({
    summary:
      'Server fallback for voice answers: short clip → transcript candidates (+ match when item given)',
  })
  voice(@CurrentUser('id') userId: string, @Body() dto: VoiceDto) {
    return this.recognition.voice(userId, dto);
  }
}
