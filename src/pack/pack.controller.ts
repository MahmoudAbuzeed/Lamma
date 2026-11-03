import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AiPackStatus } from '@prisma/client';
import { PackService } from './pack.service';
import {
  MinePacksQuery,
  PackFeedbackDto,
  RequestPackDto,
} from './dto/pack.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { AdminGuard } from '../common/guards/admin.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { OptionalEnumPipe } from '../common/pipes/optional-enum.pipe';

@ApiTags('packs')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('packs/ai')
export class PackController {
  constructor(private readonly packs: PackService) {}

  @Post()
  @Throttle({ short: { limit: 1, ttl: 10_000 } })
  @ApiOperation({
    summary:
      'Ask for a surprise pack; READY right away (rules) or PENDING while the AI builds it',
  })
  request(@CurrentUser('id') userId: string, @Body() dto: RequestPackDto) {
    return this.packs.request(userId, dto);
  }

  @Get('mine')
  mine(@CurrentUser('id') userId: string, @Query() q: MinePacksQuery) {
    return this.packs.mine(userId, q.cursor, q.limit ?? 20);
  }

  @Get(':id')
  get(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.packs.get(userId, id);
  }

  @Post(':id/feedback')
  @Throttle({ short: { limit: 5, ttl: 10_000 } })
  feedback(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: PackFeedbackDto,
  ) {
    return this.packs.feedback(userId, id, dto);
  }
}

@ApiTags('admin')
@ApiBearerAuth('bearer')
@UseGuards(AdminGuard)
@Controller('admin/ai-packs')
export class AdminPackController {
  constructor(private readonly packs: PackService) {}

  @Get()
  list(
    @Query('status', new OptionalEnumPipe(AiPackStatus)) status?: AiPackStatus,
    @Query('cursor') cursor?: string,
  ) {
    return this.packs.adminList(status, cursor);
  }

  @Post(':id/retract')
  retract(@CurrentUser('id') adminId: string, @Param('id') id: string) {
    return this.packs.adminRetract(adminId, id);
  }
}
