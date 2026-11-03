import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { QuizFormat } from '@prisma/client';
import { StudioService } from './studio.service';
import {
  AiDraftDto,
  ParseTextDto,
  PhotoImportDto,
  TtsPromptDto,
  VoiceImportDto,
  AliasesDto,
  GridCluesDto,
  GridSlotsDto,
  ImageSuggestDto,
  MediaIdParam,
} from './dto/studio.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';

@ApiTags('studio')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('studio')
export class StudioController {
  constructor(private readonly studio: StudioService) {}

  @Post('aliases')
  @Throttle({ short: { limit: 5, ttl: 1000 } })
  @ApiOperation({
    summary: 'Suggest extra accepted spellings for typed answers (rules + AI)',
  })
  aliases(@Body() dto: AliasesDto) {
    return this.studio.aliases(dto);
  }

  @Post('grid/slots')
  @ApiOperation({ summary: 'Crossword numbering and runs for a grid layout' })
  gridSlots(@Body() dto: GridSlotsDto) {
    return this.studio.gridSlots(dto);
  }

  @Post('grid/clues')
  @Throttle({ short: { limit: 3, ttl: 1000 } })
  @ApiOperation({
    summary: 'AI clues for grid answers (503 when the AI is off)',
  })
  gridClues(@Body() dto: GridCluesDto) {
    return this.studio.gridClues(dto);
  }

  @Post('images/:mediaId/suggest')
  @Throttle({ short: { limit: 3, ttl: 1000 } })
  @ApiOperation({
    summary:
      'Answer, aliases, tags and decoys suggested from an uploaded image (AI vision)',
  })
  suggestFromImage(
    @CurrentUser('id') userId: string,
    @Param() params: MediaIdParam,
    @Body() dto: ImageSuggestDto,
  ) {
    return this.studio.suggestFromImage(userId, params.mediaId, dto);
  }

  @Post('imports/parse')
  @ApiOperation({
    summary: 'Pasted text or CSV → candidate items (+ suggested format)',
  })
  parse(@Body() dto: ParseTextDto) {
    return this.studio.parseText(dto);
  }

  @Post('imports/document')
  @ApiOperation({
    summary: 'Candidate items → a quiz document (CLASSIC or MULTIPLE_CHOICE)',
  })
  toDocument(
    @Body()
    body: {
      items: Parameters<StudioService['itemsToDocument']>[0];
      format?: QuizFormat;
    },
  ) {
    return this.studio.itemsToDocument(
      body.items ?? [],
      body.format ?? 'CLASSIC',
    );
  }

  @Throttle({ long: { limit: 30, ttl: 3_600_000 } })
  @Post('imports/photo')
  @ApiOperation({ summary: 'Photo of a list → candidate items (AI vision)' })
  photo(@Body() dto: PhotoImportDto) {
    return this.studio.importPhoto(dto);
  }

  @Throttle({ long: { limit: 60, ttl: 3_600_000 } })
  @Post('imports/voice')
  @ApiOperation({ summary: 'Dictated list → candidate items (speech to text)' })
  voice(@Body() dto: VoiceImportDto) {
    return this.studio.importVoice(dto);
  }

  @Throttle({ short: { limit: 2, ttl: 10_000 } })
  @Post('quizzes/:id/ai-draft')
  @ApiOperation({
    summary: 'Generate a draft document for this quiz from a topic (AI)',
  })
  aiDraft(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: AiDraftDto,
  ) {
    return this.studio.aiDraft(userId, id, dto);
  }

  @Get('voices')
  voices() {
    return this.studio.voices();
  }

  @Throttle({ long: { limit: 120, ttl: 3_600_000 } })
  @Post('tts')
  @ApiOperation({ summary: 'Render a host-voiced prompt to an audio asset' })
  tts(@CurrentUser('id') userId: string, @Body() dto: TtsPromptDto) {
    return this.studio.renderTts(userId, dto);
  }
}
