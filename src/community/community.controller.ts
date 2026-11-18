import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CommunityService } from './community.service';
import { CreateCommentDto, RateDto } from './dto/community.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { searchQuery } from '../common/utils/search-term';

@ApiTags('community')
@Controller()
export class CommunityController {
  constructor(private readonly community: CommunityService) {}

  @Get('quizzes/:id/comments')
  comments(@Param('id') id: string, @Query('cursor') cursor?: string) {
    return this.community.comments(id, cursor);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Throttle({
    short: { limit: 2, ttl: 10_000 },
    long: { limit: 60, ttl: 3_600_000 },
  })
  @Post('quizzes/:id/comments')
  addComment(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: CreateCommentDto,
  ) {
    return this.community.addComment(userId, id, dto);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Delete('comments/:id')
  deleteComment(
    @CurrentUser() user: { id: string; isAdmin: boolean },
    @Param('id') id: string,
  ) {
    return this.community.deleteComment(user.id, user.isAdmin, id);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Put('quizzes/:id/rating')
  rate(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: RateDto,
  ) {
    return this.community.rate(userId, id, dto);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Post('quizzes/:id/favorite')
  favorite(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.community.favorite(userId, id);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Delete('quizzes/:id/favorite')
  unfavorite(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.community.unfavorite(userId, id);
  }

  @ApiBearerAuth('bearer')
  @UseGuards(JwtAuthGuard)
  @Get('me/favorites')
  @ApiQuery(searchQuery('Filter by quiz title (case-insensitive substring)'))
  myFavorites(
    @CurrentUser('id') userId: string,
    @Query('cursor') cursor?: string,
    @Query('q') q?: string,
  ) {
    return this.community.myFavorites(userId, cursor, 30, q);
  }
}
