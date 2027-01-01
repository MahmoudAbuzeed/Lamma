import { Type } from 'class-transformer';
import {
  IsInt,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/** A choice (`optionId`) or a pin (`lat`, `lng`), whichever the night asks for. */
export class RiddlePayloadDto {
  @IsOptional()
  @IsString()
  @MaxLength(4)
  optionId?: string;

  @IsOptional()
  @IsLatitude()
  lat?: number;

  @IsOptional()
  @IsLongitude()
  lng?: number;
}

export class AnswerRiddleDto {
  @ValidateNested()
  @Type(() => RiddlePayloadDto)
  payload: RiddlePayloadDto;

  /** How long the picture had been showing, for a hidden picture. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3_600_000)
  latencyMs?: number;
}

export class RiddleTableQuery {
  /** A pinned room of mine: its players instead of my friends. */
  @IsOptional()
  @IsUUID()
  roomId?: string;
}

export class FirstNightDto {
  @Matches(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/)
  firstNight: string;
}
