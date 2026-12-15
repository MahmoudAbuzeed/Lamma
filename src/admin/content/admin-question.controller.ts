import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminGuard } from '../../common/guards/admin.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AdminQuestionService } from './admin-question.service';
import { AdminQuestionTransferService } from './admin-question-transfer.service';
import {
  AdminQuestionEditDto,
  AdminQuestionRemoveDto,
  AdminQuestionSearchQuery,
  AdminQuestionTransferDto,
} from './dto/admin-question.dto';

@ApiTags('admin')
@ApiBearerAuth('bearer')
@UseGuards(AdminGuard)
@Controller('admin/questions')
export class AdminQuestionController {
  constructor(
    private readonly questions: AdminQuestionService,
    private readonly transfers: AdminQuestionTransferService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Catalogue questions by their words, quiz and level; edited or removed ones too',
  })
  search(@Query() q: AdminQuestionSearchQuery) {
    return this.questions.search(q);
  }

  @Post('transfer')
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Copy or move questions into another of Lamma's packs: a catalogue quiz publishes its next version, a pack made as «لمّة» takes them in its draft",
  })
  transfer(
    @CurrentUser('id') adminId: string,
    @Body() dto: AdminQuestionTransferDto,
  ) {
    return this.transfers.transfer(adminId, dto);
  }

  @Put(':quizId/:itemId')
  @ApiOperation({
    summary:
      'Rewrite a catalogue question; the next version is published and the seed keeps the change',
  })
  edit(
    @CurrentUser('id') adminId: string,
    @Param('quizId') quizId: string,
    @Param('itemId') itemId: string,
    @Body() dto: AdminQuestionEditDto,
  ) {
    return this.questions.edit(adminId, quizId, itemId, dto);
  }

  @Delete(':quizId/:itemId')
  @ApiOperation({
    summary:
      'Take a catalogue question out; players are no longer dealt it (one that was added leaves for good: `question` is null)',
  })
  remove(
    @CurrentUser('id') adminId: string,
    @Param('quizId') quizId: string,
    @Param('itemId') itemId: string,
    @Body() dto: AdminQuestionRemoveDto,
  ) {
    return this.questions.remove(adminId, quizId, itemId, dto.reason);
  }

  @Post(':quizId/:itemId/restore')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Undo an edit or a removal: the question as the files have it',
  })
  restore(
    @CurrentUser('id') adminId: string,
    @Param('quizId') quizId: string,
    @Param('itemId') itemId: string,
  ) {
    return this.questions.restore(adminId, quizId, itemId);
  }
}
