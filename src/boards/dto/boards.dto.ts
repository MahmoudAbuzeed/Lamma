import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class StartBoardDto {
  /** An extra set of the game (`GET /games` names them), which takes a plan. */
  @IsOptional() @IsString() @MaxLength(32) set?: string;
}

/** One move of a player alone: a place on the photo, a card to turn over, or a doodle's name. */
export class BoardMoveDto {
  /** Spot the difference: both photos are on screen, so the clock starts. */
  @IsOptional() @IsBoolean() ready?: boolean;
  @IsOptional() @IsNumber() @Min(0) @Max(1) x?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(1) y?: number;
  @IsOptional() @IsInt() @Min(0) @Max(63) card?: number;
  /** Draw and guess: which doodle, its name (or `pass`), and how long it was on screen. */
  @IsOptional() @IsInt() @Min(0) @Max(63) item?: number;
  @IsOptional() @IsString() @MaxLength(60) text?: string;
  @IsOptional() @IsBoolean() pass?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(600_000) ms?: number;
}

export class EyeTapDto {
  @IsString() @MaxLength(16) symbol: string;
  /** Milliseconds from the start of the game. */
  @IsInt() @Min(0) @Max(120_000) at: number;
}

export class FinishBoardDto {
  /** Quick Eye: every tap, in order. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(600)
  @ValidateNested({ each: true })
  @Type(() => EyeTapDto)
  taps?: EyeTapDto[];
}
