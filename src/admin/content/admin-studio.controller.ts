import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminGuard } from '../../common/guards/admin.guard';
import { StudioService } from '../../studio/studio.service';
import {
  AliasesDto,
  GridCluesDto,
  GridSlotsDto,
  ImportDocumentDto,
  ParseTextDto,
} from '../../studio/dto/studio.dto';
import { CompleteDto } from '../../media/dto/media.dto';
import { AdminMediaService } from './admin-media.service';
import { AdminPresignDto } from './dto/admin-quiz.dto';

/** The studio's helpers and uploads for the admin pack editor; same bodies as /studio and /media. */
@ApiTags('admin')
@ApiBearerAuth('bearer')
@UseGuards(AdminGuard)
@Controller('admin')
export class AdminStudioController {
  constructor(
    private readonly studio: StudioService,
    private readonly media: AdminMediaService,
  ) {}

  @Post('studio/imports/parse')
  parse(@Body() dto: ParseTextDto) {
    return this.studio.parseText(dto);
  }

  @Post('studio/imports/document')
  toDocument(@Body() dto: ImportDocumentDto) {
    return this.studio.itemsToDocument(
      dto.items ?? [],
      dto.format ?? 'CLASSIC',
    );
  }

  @Post('studio/aliases')
  aliases(@Body() dto: AliasesDto) {
    return this.studio.aliases(dto);
  }

  @Post('studio/grid/slots')
  gridSlots(@Body() dto: GridSlotsDto) {
    return this.studio.gridSlots(dto);
  }

  @Post('studio/grid/clues')
  gridClues(@Body() dto: GridCluesDto) {
    return this.studio.gridClues(dto);
  }

  @Post('media/presign')
  @ApiOperation({
    summary: 'Upload a file owned by the quiz author (or «لمّة»)',
  })
  presign(@Body() dto: AdminPresignDto) {
    return this.media.presign(dto);
  }

  @Post('media/:id/complete')
  complete(@Param('id') id: string, @Body() dto: CompleteDto) {
    return this.media.complete(id, dto);
  }

  @Get('media/:id')
  get(@Param('id') id: string) {
    return this.media.get(id);
  }
}
