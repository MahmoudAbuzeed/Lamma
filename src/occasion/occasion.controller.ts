import { Body, Controller, Get, Param, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { DressPackDto } from './dto/occasion.dto';
import { OccasionService } from './occasion.service';

@ApiTags('occasions')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('occasions')
export class OccasionController {
  constructor(private readonly occasions: OccasionService) {}

  @Get('mine')
  @ApiOperation({
    summary: 'My occasion kits: how many wait, and my dressed packs',
  })
  mine(@CurrentUser('id') userId: string) {
    return this.occasions.mine(userId);
  }

  @Put(':quizId')
  @ApiOperation({
    summary:
      'Dress a private pack of mine for an occasion; the first time uses a kit',
  })
  dress(
    @CurrentUser('id') userId: string,
    @Param('quizId') quizId: string,
    @Body() dto: DressPackDto,
  ) {
    return this.occasions.dress(userId, quizId, dto);
  }
}
