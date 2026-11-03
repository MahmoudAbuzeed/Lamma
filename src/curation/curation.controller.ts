import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { PickType, ReportStatus } from '@prisma/client';
import { CurationService } from './curation.service';
import {
  ApplyCuratorDto,
  AssignCuratorDto,
  AssignEditorDto,
  CreateReportDto,
  ModerateStatusDto,
  PickDto,
  ResolveReportDto,
} from './dto/curation.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { AdminGuard } from '../common/guards/admin.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { OptionalEnumPipe } from '../common/pipes/optional-enum.pipe';

@ApiTags('curation')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('curation')
export class CurationController {
  constructor(private readonly curation: CurationService) {}

  @Get('me')
  @ApiOperation({ summary: 'My curation roles' })
  me(@CurrentUser('id') userId: string) {
    return this.curation.rolesOf(userId);
  }

  @Get('queue')
  @ApiOperation({ summary: 'Quizzes awaiting a pick in my subcategories' })
  queue(
    @CurrentUser('id') userId: string,
    @Query('subcategoryId') subcategoryId?: string,
    @Query('cursor') cursor?: string,
  ) {
    return this.curation.queue(userId, subcategoryId, cursor);
  }

  @Post('quizzes/:id/pick')
  pick(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: PickDto,
  ) {
    return this.curation.pick(userId, id, dto);
  }

  @Delete('quizzes/:id/pick/:type')
  unpick(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Param('type') type: PickType,
  ) {
    return this.curation.unpick(userId, id, type);
  }

  @Throttle({ long: { limit: 5, ttl: 86_400_000 } })
  @Post('apply')
  @ApiOperation({ summary: 'Apply to curate a subcategory' })
  apply(@CurrentUser('id') userId: string, @Body() dto: ApplyCuratorDto) {
    return this.curation.apply(userId, dto);
  }
}

@ApiTags('reports')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('reports')
export class ReportController {
  constructor(private readonly curation: CurationService) {}

  @Throttle({ long: { limit: 30, ttl: 3_600_000 } })
  @Post()
  @ApiOperation({ summary: 'Report a quiz, comment, user, room or mode' })
  report(@CurrentUser('id') userId: string, @Body() dto: CreateReportDto) {
    return this.curation.report(userId, dto);
  }
}

@ApiTags('admin')
@ApiBearerAuth('bearer')
@UseGuards(AdminGuard)
@Controller('admin/curation')
export class AdminCurationController {
  constructor(private readonly curation: CurationService) {}

  @Post('quizzes/:id/status')
  moderate(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: ModerateStatusDto,
  ) {
    return this.curation.moderate(adminId, id, dto);
  }

  @Post('curators')
  assignCurator(
    @CurrentUser('id') adminId: string,
    @Body() dto: AssignCuratorDto,
  ) {
    return this.curation.assignCurator(adminId, dto);
  }

  @Delete('curators/:subcategoryId')
  removeCurator(@Param('subcategoryId') subcategoryId: string) {
    return this.curation.removeCurator(subcategoryId);
  }

  @Post('editors')
  assignEditor(
    @CurrentUser('id') adminId: string,
    @Body() dto: AssignEditorDto,
  ) {
    return this.curation.assignEditor(adminId, dto);
  }

  @Delete('editors/:userId/:categoryId')
  removeEditor(
    @Param('userId') userId: string,
    @Param('categoryId') categoryId: string,
  ) {
    return this.curation.removeEditor(userId, categoryId);
  }

  @Get('applications')
  applications(@Query('cursor') cursor?: string) {
    return this.curation.applications(cursor);
  }

  @Get('reports')
  reports(
    @Query('status', new OptionalEnumPipe(ReportStatus)) status?: ReportStatus,
    @Query('cursor') cursor?: string,
  ) {
    return this.curation.reports(status ?? 'OPEN', cursor);
  }

  @Post('reports/:id/resolve')
  resolve(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: ResolveReportDto,
  ) {
    return this.curation.resolve(adminId, id, dto);
  }
}
