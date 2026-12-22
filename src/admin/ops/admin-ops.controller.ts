import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminGuard } from '../../common/guards/admin.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AdminOpsService } from './admin-ops.service';
import { AdminPushService } from './admin-push.service';
import { PageQuery } from '../../common/pagination';
import {
  AdminCommentsQuery,
  BroadcastDto,
  DailyRangeQuery,
  DayLangParams,
  MissionsQuery,
  ReasonDto,
  RoomsQuery,
  SetBadgeDto,
  SetDailyDto,
  SubscriptionsQuery,
} from './dto/admin-ops.dto';

@ApiTags('admin')
@ApiBearerAuth('bearer')
@UseGuards(AdminGuard)
@Controller('admin')
export class AdminOpsController {
  constructor(
    private readonly ops: AdminOpsService,
    private readonly push: AdminPushService,
  ) {}

  @Post('users/:id/revoke-sessions')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign a player out on every phone' })
  revokeSessions(@CurrentUser('id') adminId: string, @Param('id') id: string) {
    return this.ops.revokeSessions(adminId, id);
  }

  @Delete('users/:id')
  @ApiOperation({
    summary: 'Delete a player’s account, as the app’s own delete does',
  })
  deleteUser(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: ReasonDto,
  ) {
    return this.ops.deleteUser(adminId, id, dto.reason);
  }

  @Get('comments')
  comments(@Query() q: AdminCommentsQuery) {
    return this.ops.comments(q);
  }

  @Delete('comments/:id')
  deleteComment(@CurrentUser('id') adminId: string, @Param('id') id: string) {
    return this.ops.deleteComment(adminId, id);
  }

  @Get('curation/assignments')
  @ApiOperation({
    summary: 'Who curates which subcategory and edits which category',
  })
  assignments() {
    return this.ops.assignments();
  }

  @Get('audit/actions')
  auditActions() {
    return this.ops.auditActions();
  }

  @Get('daily')
  @ApiOperation({
    summary:
      'The daily quiz per day and language (two weeks from today by default)',
  })
  daily(@Query() q: DailyRangeQuery) {
    return this.ops.daily(q);
  }

  @Put('daily/:date/:lang')
  setDaily(
    @CurrentUser('id') adminId: string,
    @Param() p: DayLangParams,
    @Body() dto: SetDailyDto,
  ) {
    return this.ops.setDaily(adminId, p.date, p.lang, dto.quizId, dto.modeId);
  }

  @Delete('daily/:date/:lang')
  clearDaily(@CurrentUser('id') adminId: string, @Param() p: DayLangParams) {
    return this.ops.clearDaily(adminId, p.date, p.lang);
  }

  @Get('badges')
  badges() {
    return this.ops.badges();
  }

  @Patch('badges/:slug')
  setBadge(
    @CurrentUser('id') adminId: string,
    @Param('slug') slug: string,
    @Body() dto: SetBadgeDto,
  ) {
    return this.ops.setBadge(adminId, slug, dto.isActive);
  }

  @Get('missions')
  missions(@Query() q: MissionsQuery) {
    return this.ops.missions(q);
  }

  @Get('billing/subscriptions')
  subscriptions(@Query() q: SubscriptionsQuery) {
    return this.ops.subscriptions(q);
  }

  @Get('rooms')
  @ApiOperation({ summary: 'Open rooms and running matches' })
  rooms(@Query() q: RoomsQuery) {
    return this.ops.liveRooms(q);
  }

  @Post('rooms/:id/close')
  @HttpCode(200)
  closeRoom(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: ReasonDto,
  ) {
    return this.ops.closeRoom(adminId, id, dto.reason);
  }

  @Post('push/broadcast')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Notify every player with the app on a phone (dryRun counts them)',
  })
  broadcast(@CurrentUser('id') adminId: string, @Body() dto: BroadcastDto) {
    return this.push.broadcast(adminId, dto);
  }

  @Get('push/broadcasts')
  broadcasts(@Query() q: PageQuery) {
    return this.push.history(q);
  }
}
