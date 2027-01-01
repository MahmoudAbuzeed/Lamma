import {
  Body,
  Controller,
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
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AdminGuard } from '../common/guards/admin.guard';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import {
  AnswerRiddleDto,
  FirstNightDto,
  RiddleTableQuery,
} from './dto/riddles.dto';
import { RiddlesService } from './riddles.service';

@ApiTags('riddles')
@ApiBearerAuth('bearer')
@Controller('riddles')
export class RiddlesController {
  constructor(private readonly riddles: RiddlesService) {}

  @UseGuards(OptionalJwtAuthGuard)
  @Get()
  @ApiOperation({
    summary: 'The season of nightly riddles, and how far I am in it',
  })
  month(@CurrentUser('id') userId?: string) {
    return this.riddles.month(userId);
  }

  @UseGuards(JwtAuthGuard)
  @Get('table')
  @ApiOperation({
    summary: "The month's table: my friends, or a pinned room's players",
  })
  table(@CurrentUser('id') userId: string, @Query() q: RiddleTableQuery) {
    return this.riddles.table(userId, q.roomId);
  }

  @UseGuards(JwtAuthGuard)
  @Get(':night')
  @ApiOperation({
    summary: 'One open night, with its answer once I have given mine',
  })
  riddle(
    @CurrentUser('id') userId: string,
    @Param('night', ParseIntPipe) night: number,
  ) {
    return this.riddles.riddle(userId, night);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':night/answer')
  @HttpCode(200)
  @ApiOperation({ summary: 'My one answer to a night' })
  answer(
    @CurrentUser() user: { id: string; isGuest?: boolean },
    @Param('night', ParseIntPipe) night: number,
    @Body() dto: AnswerRiddleDto,
  ) {
    return this.riddles.answer(user, night, dto);
  }
}

@ApiTags('admin')
@ApiBearerAuth('bearer')
@UseGuards(AdminGuard)
@Controller('admin/riddles')
export class AdminRiddlesController {
  constructor(private readonly riddles: RiddlesService) {}

  @Get()
  @ApiOperation({ summary: 'The seasons of riddles and when each starts' })
  seasons() {
    return this.riddles.seasons();
  }

  @Put(':slug')
  @ApiOperation({ summary: "Set a season's first night" })
  setFirstNight(
    @CurrentUser('id') adminId: string,
    @Param('slug') slug: string,
    @Body() dto: FirstNightDto,
  ) {
    return this.riddles.setFirstNight(adminId, slug, dto.firstNight);
  }
}
