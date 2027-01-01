import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { BoardsService } from './boards.service';
import { BoardMoveDto, FinishBoardDto, StartBoardDto } from './dto/boards.dto';

@ApiTags('boards')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('boards')
export class BoardsController {
  constructor(private readonly boards: BoardsService) {}

  @Get('best')
  @ApiOperation({ summary: 'My best score in each game with no quiz' })
  best(@CurrentUser('id') userId: string) {
    return this.boards.best(userId);
  }

  @Post('plays/:id/move')
  @HttpCode(200)
  @ApiOperation({ summary: 'A move in a game I play alone' })
  move(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: BoardMoveDto,
  ) {
    return this.boards.move(userId, id, dto);
  }

  @Post('plays/:id/finish')
  @HttpCode(200)
  @ApiOperation({ summary: 'The end of a game I play alone, and its score' })
  finish(
    @CurrentUser() user: { id: string; isGuest?: boolean },
    @Param('id') id: string,
    @Body() dto: FinishBoardDto,
  ) {
    return this.boards.finish(user, id, dto);
  }

  @Post(':game/plays')
  @ApiOperation({ summary: 'Start a game with no quiz, alone' })
  start(
    @CurrentUser('id') userId: string,
    @Param('game') game: string,
    @Body() dto: StartBoardDto,
  ) {
    return this.boards.start(userId, game, dto?.set);
  }
}
