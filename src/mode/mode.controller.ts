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
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { OptionalEnumPipe } from '../common/pipes/optional-enum.pipe';
import { ReqLocale } from '../i18n';
import type { Locale } from '../i18n';

@ApiTags('modes')
@Controller('modes')
export class ModeController {
  constructor(private readonly modes: ModeService) {}

  @ApiBearerAuth('bearer')
  @UseGuards(OptionalJwtAuthGuard)
  @Get()
  @ApiOperation({
    summary: 'Published modes (official first), optionally for one format',
  })
  @ApiQuery({ name: 'format', required: false, enum: QuizFormat })
  list(
    @ReqLocale() locale: Locale,
    @Query('format', new OptionalEnumPipe(QuizFormat)) format?: QuizFormat,
  ) {
    return this.modes.list(format, locale);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Get('mine')
  mine(@CurrentUser('id') userId: string) {
    return this.modes.mine(userId);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':ref')
  @ApiOperation({ summary: 'One mode by id or official slug' })
  get(@Param('ref') ref: string, @ReqLocale() locale: Locale) {
    return this.modes.getBySlugOrId(ref, locale);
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

/** `GET /game/modes`: the same catalog as `GET /modes`. */
@ApiTags('modes')
@Controller('game')
export class GameModesController {
  constructor(private readonly modes: ModeService) {}

  @ApiBearerAuth('bearer')
  @UseGuards(OptionalJwtAuthGuard)
  @Get('modes')
  @ApiOperation({ summary: 'Alias of GET /modes' })
  @ApiQuery({ name: 'format', required: false, enum: QuizFormat })
  list(
    @ReqLocale() locale: Locale,
    @Query('format', new OptionalEnumPipe(QuizFormat)) format?: QuizFormat,
  ) {
    return this.modes.list(format, locale);
  }
}
