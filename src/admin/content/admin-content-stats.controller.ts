import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminGuard } from '../../common/guards/admin.guard';
import { AdminContentStatsService } from './admin-content-stats.service';

@ApiTags('admin')
@ApiBearerAuth('bearer')
@UseGuards(AdminGuard)
@Controller('admin/content')
export class AdminContentStatsController {
  constructor(private readonly content: AdminContentStatsService) {}

  @Get('stats')
  @ApiOperation({
    summary:
      'How many questions the catalogue holds, by category, topic, level, language, format and answer type; and the quizzes outside it',
  })
  stats() {
    return this.content.stats();
  }
}
