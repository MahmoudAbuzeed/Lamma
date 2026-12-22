import {
  ParseIntPipe,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { QuizService } from './quiz.service';
import { QuizBankService } from './quiz-bank.service';
import {
  CheckItemDto,
  CreateQuizDto,
  LeaderboardQuery,
  ListQuizzesQuery,
  SubmitPlayDto,
  BingoCardQuery,
  GetQuizQuery,
  UpdateDraftDto,
  PublishQuizDto,
  QuizVisibilityDto,
  AddCollaboratorDto,
  DisputeDto,
  AnalyticsQuery,
} from './dto/quiz.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import {
  OptionalJwtAuthGuard,
  type MaybeExpiredRequest,
} from '../common/guards/optional-jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { searchQuery } from '../common/utils/search-term';
import { DIFFICULTY_LEVELS } from '../mode/difficulty';
import { ReqLocale } from '../i18n';
import type { Locale } from '../i18n';

@ApiTags('quizzes')
@Controller('quizzes')
export class QuizController {
  constructor(private readonly quizzes: QuizService) {}

  @Get()
  @ApiOperation({ summary: 'Browse published quizzes (cursor paginated)' })
  list(@Query() q: ListQuizzesQuery) {
    return this.quizzes.list(q);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id')
  // A question bank deals each player their own round: never a shared copy.
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Quiz card + sanitized document + answer keys + compatible modes; a question bank returns one round',
  })
  @ApiQuery({
    name: 'difficulty',
    enum: DIFFICULTY_LEVELS,
    required: false,
    description:
      'Question banks only: the level the round is dealt for; an unplayed round of another level is swapped',
  })
  get(
    @Param('id') id: string,
    @Query() q: GetQuizQuery,
    @Req() req: MaybeExpiredRequest,
    @CurrentUser('id') userId?: string,
  ) {
    return this.quizzes.getPublic(id, userId, {
      tokenExpired: req.tokenExpired === true,
      level: q.difficulty,
    });
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Get(':id/bingo-card')
  @ApiOperation({
    summary:
      'Deal a Trivia Bingo card for a solo play; send cardSeed back with the play',
  })
  bingoCard(
    @Param('id') id: string,
    @Query() q: BingoCardQuery,
    @CurrentUser('id') userId: string,
  ) {
    return this.quizzes.bingoCard(userId, id, q);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(OptionalJwtAuthGuard)
  @Get(':id/leaderboard')
  leaderboard(
    @Param('id') id: string,
    @Query() q: LeaderboardQuery,
    @CurrentUser('id') userId?: string,
  ) {
    return this.quizzes.leaderboard(id, q, userId);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Throttle({ short: { limit: 10, ttl: 1000 } })
  @Post(':id/check')
  @ApiOperation({
    summary: 'Server-side check of one item (slider, map, or any input)',
  })
  check(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: CheckItemDto,
  ) {
    return this.quizzes.checkItem(userId, id, dto);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Throttle({
    medium: { limit: 10, ttl: 10_000 },
    long: { limit: 300, ttl: 3_600_000 },
  })
  @Post(':id/plays')
  @ApiOperation({ summary: 'Submit a solo play; the server scores it' })
  play(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: SubmitPlayDto,
  ) {
    return this.quizzes.submitPlay(userId, id, dto);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Throttle({ short: { limit: 2, ttl: 1000 } })
  @Post(':id/disputes')
  @ApiOperation({
    summary:
      'AI referee: "I typed X, it should have counted" — an accepted alias applies to everyone',
  })
  dispute(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: DisputeDto,
    @ReqLocale() locale: Locale,
  ) {
    return this.quizzes.dispute(userId, id, dto, locale);
  }
}

@ApiTags('studio')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('studio/quizzes')
export class StudioController {
  constructor(private readonly quizzes: QuizService) {}

  @Get()
  @ApiOperation({
    summary: 'My quizzes (author or collaborator), last edited first',
  })
  @ApiQuery(searchQuery('Filter by title (case-insensitive substring)'))
  mine(@CurrentUser('id') userId: string, @Query('q') q?: string) {
    return this.quizzes.mine(userId, q);
  }

  @Post()
  @ApiOperation({ summary: 'Create a draft quiz' })
  create(@CurrentUser('id') userId: string, @Body() dto: CreateQuizDto) {
    return this.quizzes.createDraft(userId, dto);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Full draft document (answers included) with validation problems',
  })
  draft(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.quizzes.getDraft(userId, id);
  }

  @Put(':id/draft')
  update(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateDraftDto,
  ) {
    return this.quizzes.updateDraft(userId, id, dto);
  }

  @Post(':id/publish')
  @ApiOperation({
    summary:
      'Validate and publish the draft version; `visibility: private` keeps it for the author’s rooms',
  })
  publish(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: PublishQuizDto,
  ) {
    return this.quizzes.publish(userId, id, dto.visibility);
  }

  @Post(':id/visibility')
  @ApiOperation({
    summary:
      'Make a published quiz private (author’s rooms only) or public (goes through review)',
  })
  visibility(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: QuizVisibilityDto,
  ) {
    return this.quizzes.setVisibility(userId, id, dto.visibility);
  }

  @Delete(':id')
  remove(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.quizzes.remove(userId, id);
  }

  @Get(':id/collaborators')
  collaborators(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.quizzes.collaborators(userId, id);
  }

  @Post(':id/collaborators')
  @ApiOperation({
    summary: 'Author adds a co-author or editor by userId or username',
  })
  addCollaborator(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: AddCollaboratorDto,
  ) {
    return this.quizzes.addCollaborator(userId, id, dto);
  }

  @Delete(':id/collaborators/:userId')
  removeCollaborator(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Param('userId') target: string,
  ) {
    return this.quizzes.removeCollaborator(userId, id, target);
  }

  @Get(':id/versions')
  @ApiOperation({
    summary: 'Version history (draft, live and older published versions)',
  })
  versions(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.quizzes.versions(userId, id);
  }

  @Get(':id/versions/:n')
  version(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Param('n', ParseIntPipe) n: number,
  ) {
    return this.quizzes.version(userId, id, n);
  }

  @Post(':id/versions/:n/restore')
  @ApiOperation({ summary: 'Copy an older version into the current draft' })
  restore(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Param('n', ParseIntPipe) n: number,
  ) {
    return this.quizzes.restoreVersion(userId, id, n);
  }

  @Get(':id/analytics')
  @ApiOperation({
    summary:
      'Creator analytics: plays, completion, per-item correct rate, popular wrong answers',
  })
  analytics(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Query() q: AnalyticsQuery,
  ) {
    return this.quizzes.analytics(userId, id, q);
  }
}

@ApiTags('me')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('me')
export class MePlaysController {
  constructor(
    private readonly quizzes: QuizService,
    private readonly bank: QuizBankService,
  ) {}

  @Get('bank-progress')
  @ApiOperation({
    summary: 'My progress through each question bank I have opened',
  })
  bankProgress(@CurrentUser('id') userId: string) {
    return this.bank.progressFor(userId);
  }

  @Get('plays')
  @ApiOperation({ summary: 'My play history, newest first (cursor paginated)' })
  @ApiQuery(searchQuery('Filter by quiz title (case-insensitive substring)'))
  plays(
    @CurrentUser('id') userId: string,
    @Query('cursor') cursor?: string,
    @Query('q') q?: string,
  ) {
    return this.quizzes.myPlays(userId, cursor, 20, q);
  }
}
