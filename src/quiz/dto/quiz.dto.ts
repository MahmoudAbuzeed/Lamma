import { Difficulty, QuizFormat } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { IsLocale } from '../../i18n';
import { DIFFICULTY_LEVELS, type DifficultyLevel } from '../../mode/difficulty';

export class CreateQuizDto {
  @IsString()
  @Length(3, 120)
  title: string;

  @IsEnum(QuizFormat)
  format: QuizFormat;

  @IsOptional()
  @IsLocale()
  lang?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @IsOptional()
  @IsUUID()
  subcategoryId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(30, { each: true })
  tags?: string[];

  @IsOptional()
  @IsEnum(Difficulty)
  difficulty?: Difficulty;

  /** Initial document; when omitted an empty document for the format is created. */
  @IsOptional()
  @IsObject()
  doc?: Record<string, unknown>;
}

export class UpdateDraftDto {
  @IsOptional()
  @IsString()
  @Length(3, 120)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @IsOptional()
  @IsUUID()
  categoryId?: string | null;

  @IsOptional()
  @IsUUID()
  subcategoryId?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsEnum(Difficulty)
  difficulty?: Difficulty;

  @IsOptional()
  @IsUUID()
  defaultModeId?: string | null;

  @IsOptional()
  @IsObject()
  doc?: Record<string, unknown>;
}

export class PlayAnswerDto {
  @IsString()
  @MaxLength(40)
  itemId: string;

  @IsObject()
  payload: Record<string, unknown>;

  @IsInt()
  @Min(0)
  @Max(3_600_000)
  latencyMs: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  wager?: number;
}

export class SubmitPlayDto {
  @IsInt()
  @Min(1)
  version: number;

  @IsString()
  modeId: string;

  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => PlayAnswerDto)
  answers: PlayAnswerDto[];

  @IsInt()
  @Min(0)
  @Max(7_200_000)
  durationMs: number;

  @IsOptional()
  @IsBoolean()
  finished?: boolean;

  @IsOptional()
  @IsBoolean()
  gaveUp?: boolean;

  @IsOptional()
  @IsIn(['SOLO', 'DAILY', 'PACK'])
  context?: 'SOLO' | 'DAILY' | 'PACK';

  /** AI pack this play belongs to (marks the pack item as played). */
  @IsOptional()
  @IsUUID()
  packId?: string;

  /** Trivia Bingo: the seed returned by GET /quizzes/:id/bingo-card. */
  @IsOptional()
  @IsString()
  @Length(8, 64)
  cardSeed?: string;

  /**
   * The level the play was set up at (contracts/difficulty.md); MEDIUM when
   * omitted. RANDOM is resolved by the app before it plays.
   */
  @IsOptional()
  @IsIn(DIFFICULTY_LEVELS)
  difficulty?: DifficultyLevel;
}

export class BingoCardQuery {
  @IsString()
  modeId: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version?: number;

  /** The level the play will be scored at; the line bonus follows its base points. */
  @IsOptional()
  @IsIn(DIFFICULTY_LEVELS)
  difficulty?: DifficultyLevel;
}

export class CheckItemDto {
  @IsInt()
  @Min(1)
  version: number;

  @IsString()
  @MaxLength(40)
  itemId: string;

  @IsObject()
  payload: Record<string, unknown>;

  @IsOptional()
  @IsString()
  modeId?: string;
}

export class ListQuizzesQuery {
  @IsOptional()
  @IsLocale()
  lang?: string;

  @IsOptional()
  @IsEnum(QuizFormat)
  format?: QuizFormat;

  @IsOptional()
  @IsString()
  categoryId?: string;

  @IsOptional()
  @IsString()
  subcategoryId?: string;

  @IsOptional()
  @IsString()
  authorId?: string;

  @IsOptional()
  @IsIn(['new', 'popular', 'rating', 'featured'])
  sort?: 'new' | 'popular' | 'rating' | 'featured';

  /** Only quizzes tagged with this level (HARD also matches EXPERT). */
  @IsOptional()
  @IsIn(DIFFICULTY_LEVELS)
  difficulty?: DifficultyLevel;

  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @Transform(({ value }) => Number(value))
  @IsNumber()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class LeaderboardQuery {
  @IsOptional()
  @IsString()
  modeId?: string;

  @IsOptional()
  @IsIn(['global', 'country'])
  scope?: 'global' | 'country';

  @IsOptional()
  @Transform(({ value }) => Number(value))
  @IsNumber()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class AddCollaboratorDto {
  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @IsString()
  @Length(3, 30)
  username?: string;

  @IsOptional()
  @IsIn(['CO_AUTHOR', 'EDITOR'])
  role?: 'CO_AUTHOR' | 'EDITOR';
}

export class DisputeDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  version?: number;

  @IsString()
  @MaxLength(40)
  itemId: string;

  /** What the player typed and believes should have counted. */
  @IsString()
  @Length(1, 120)
  typed: string;
}

export class AnalyticsQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  days?: number;
}
