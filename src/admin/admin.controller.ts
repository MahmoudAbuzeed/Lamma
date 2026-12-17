import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AdminService } from './admin.service';
import { SetFlagDto, UpdateUserDto } from './dto/admin.dto';
import { AdminGuard } from '../common/guards/admin.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';

@ApiTags('admin')
@ApiBearerAuth('bearer')
@UseGuards(AdminGuard)
@Controller('admin')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('me')
  me(@CurrentUser('id') adminId: string) {
    return this.admin.me(adminId);
  }

  @Get('stats')
  stats() {
    return this.admin.stats();
  }

  @Get('users')
  users(@Query('search') search?: string, @Query('cursor') cursor?: string) {
    return this.admin.users(search, cursor);
  }

  @Get('users/:id')
  user(@Param('id') id: string) {
    return this.admin.user(id);
  }

  @Patch('users/:id')
  updateUser(
    @CurrentUser() actor: { id: string; isStaff?: boolean },
    @Param('id') id: string,
    @Body() dto: UpdateUserDto,
  ) {
    return this.admin.updateUser(actor, id, dto);
  }

  @Get('feature-flags')
  flags() {
    return this.admin.listFlags();
  }

  @Put('feature-flags/:key')
  setFlag(
    @CurrentUser('id') adminId: string,
    @Param('key') key: string,
    @Body() dto: SetFlagDto,
  ) {
    return this.admin.setFlag(adminId, key, dto.enabled);
  }

  @Get('ai-usage')
  aiUsage() {
    return this.admin.aiUsage();
  }

  @Get('review-queue')
  reviewQueue(@Query('cursor') cursor?: string) {
    return this.admin.reviewQueue(cursor);
  }

  @Get('review-queue/:id')
  reviewItem(@Param('id') id: string) {
    return this.admin.reviewItem(id);
  }

  @Get('audit')
  audits(
    @Query('action') action?: string,
    @Query('userId') userId?: string,
    @Query('cursor') cursor?: string,
  ) {
    return this.admin.audits(action, userId, cursor);
  }
}
