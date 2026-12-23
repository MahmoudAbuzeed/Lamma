import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { HEAD_TO_HEAD_LIST_MAX } from '../head-to-head.service';

export class HeadToHeadListQuery {
  @ApiPropertyOptional({
    description:
      'Only these players, as user ids separated by commas (at most 100)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  ids?: string;

  @ApiPropertyOptional({
    type: 'integer',
    minimum: 1,
    maximum: HEAD_TO_HEAD_LIST_MAX,
    description: 'How many players to answer; 50 when absent',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(HEAD_TO_HEAD_LIST_MAX)
  limit?: number;
}

export class HeadToHeadGamesQuery {
  @ApiPropertyOptional({ description: '`nextCursor` of the page before' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  cursor?: string;
}
