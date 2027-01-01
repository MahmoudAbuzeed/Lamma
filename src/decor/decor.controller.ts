import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { ReqLocale, type Locale } from '../i18n';
import { WearDto } from './dto/decor.dto';
import { DecorService } from './decor.service';

@ApiTags('decor')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('decor')
export class DecorController {
  constructor(private readonly decor: DecorService) {}

  @Get()
  @ApiOperation({
    summary:
      'The decorations coins buy, my coins, what I own and what I have on',
  })
  shop(@CurrentUser('id') userId: string, @ReqLocale() locale: Locale) {
    return this.decor.shop(userId, locale);
  }

  @Put('wearing')
  @ApiOperation({
    summary: 'Put on decorations I own, or take one off with null',
  })
  wear(
    @CurrentUser('id') userId: string,
    @Body() dto: WearDto,
    @ReqLocale() locale: Locale,
  ) {
    return this.decor.wear(userId, dto, locale);
  }

  @Throttle({ short: { limit: 3, ttl: 1000 } })
  @Post(':key/buy')
  @ApiOperation({ summary: 'Buy a decoration with coins and put it on' })
  buy(
    @CurrentUser('id') userId: string,
    @Param('key') key: string,
    @ReqLocale() locale: Locale,
  ) {
    return this.decor.buy(userId, key, locale);
  }
}
