import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PickType } from '@prisma/client';
import { AdminGuard } from '../../common/guards/admin.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CreateQuizDto } from '../../quiz/dto/quiz.dto';
import { AdminQuizService } from './admin-quiz.service';
import {
  AdminPickDto,
  AdminPremiumDto,
  AdminPublishDto,
  AdminQuizListQuery,
  AdminUpdateDraftDto,
} from './dto/admin-quiz.dto';

@ApiTags('admin')
@ApiBearerAuth('bearer')
@UseGuards(AdminGuard)
@Controller('admin/quizzes')
export class AdminQuizController {
  constructor(private readonly quizzes: AdminQuizService) {}

  @Get()
  @ApiOperation({ summary: 'Every quiz, any status, with filters' })
  list(@Query() q: AdminQuizListQuery) {
    return this.quizzes.list(q);
  }

  @Post()
  @ApiOperation({ summary: 'Start a pack authored by Lamma («لمّة»)' })
  create(@CurrentUser('id') adminId: string, @Body() dto: CreateQuizDto) {
    return this.quizzes.create(adminId, dto);
  }

  @Get(':id')
  detail(@Param('id') id: string) {
    return this.quizzes.detail(id);
  }

  @Get(':id/draft')
  @ApiOperation({
    summary: 'The draft with its problems (catalogue quizzes are read-only)',
  })
  draft(@Param('id') id: string) {
    return this.quizzes.draft(id);
  }

  @Put(':id/draft')
  saveDraft(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: AdminUpdateDraftDto,
  ) {
    return this.quizzes.saveDraft(adminId, id, dto);
  }

  @Post(':id/publish')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Publish the draft with the status the admin chose; no review',
  })
  publish(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: AdminPublishDto,
  ) {
    return this.quizzes.publish(adminId, id, dto.status);
  }

  @Put(':id/premium')
  @ApiOperation({
    summary:
      'Mark a pack premium (played with the premiumPacks capability) or open it again',
  })
  setPremium(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: AdminPremiumDto,
  ) {
    return this.quizzes.setPremium(adminId, id, dto.premium);
  }

  @Get(':id/versions/:n')
  version(@Param('id') id: string, @Param('n', ParseIntPipe) version: number) {
    return this.quizzes.version(id, version);
  }

  @Post(':id/versions/:n/restore')
  @HttpCode(200)
  restore(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Param('n', ParseIntPipe) version: number,
  ) {
    return this.quizzes.restore(adminId, id, version);
  }

  @Post(':id/picks')
  @HttpCode(200)
  addPick(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: AdminPickDto,
  ) {
    return this.quizzes.addPick(adminId, id, dto.type);
  }

  @Delete(':id/picks/:type')
  removePick(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Param('type') type: PickType,
  ) {
    return this.quizzes.removePick(adminId, id, type);
  }
}
