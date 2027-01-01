import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { OCCASIONS, OCCASION_NAME_MAX, type OccasionKind } from '../occasion';

export class DressPackDto {
  @ApiProperty({ enum: OCCASIONS })
  @IsIn(OCCASIONS)
  occasion: OccasionKind;

  @ApiProperty({ maxLength: OCCASION_NAME_MAX })
  @IsString()
  @MinLength(1)
  @MaxLength(OCCASION_NAME_MAX)
  name: string;

  /** An uploaded picture of the person; `null` takes the one there away. */
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsUUID()
  photoId?: string | null;
}
