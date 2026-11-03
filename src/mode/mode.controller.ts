import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { QuizFormat } from '@prisma/client';
import { ModeService } from './mode.service';
import { CreateModeDto, UpdateModeDto } from './dto/mode.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';

@ApiTags('modes')
@Controller('modes')
export class ModeController {
  constructor(private readonly modes: ModeService) {}

  @Get()
  @ApiOperation({
    summary: 'Published modes (official first), optionally for one format',
  })
  @ApiQuery({ name: 'format', required: false, enum: QuizFormat })
  list(@Query('format') format?: QuizFormat) {
    return this.modes.list(format);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Get('mine')
  mine(@CurrentUser('id') userId: string) {
    return this.modes.mine(userId);
  }

  @Get(':ref')
  @ApiOperation({ summary: 'One mode by id or official slug' })
  get(@Param('ref') ref: string) {
    return this.modes.getBySlugOrId(ref);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Post()
  @ApiOperation({ summary: 'Author a mode (Mode Builder)' })
  create(@CurrentUser('id') userId: string, @Body() dto: CreateModeDto) {
    return this.modes.create(userId, dto);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Patch(':id')
  update(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateModeDto,
  ) {
    return this.modes.update(userId, id, dto);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Post(':id/publish')
  publish(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.modes.publish(userId, id);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Delete(':id')
  remove(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.modes.remove(userId, id);
  }
}
