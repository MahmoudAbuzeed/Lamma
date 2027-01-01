import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ReqLocale, type Locale } from '../i18n';
import { GamesService } from './games.service';

@ApiTags('games')
@Controller('games')
export class GamesController {
  constructor(private readonly games: GamesService) {}

  @Get()
  @ApiOperation({
    summary: 'The games shelf: the games that are on, in order',
  })
  list(@ReqLocale() locale: Locale) {
    return this.games.list(locale);
  }
}
