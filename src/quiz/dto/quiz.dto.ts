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
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { DARE_CODE } from '../../dares/dares';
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

  /** The language the questions are written in. */
  @IsOptional()
  @IsLocale()
  lang?: string;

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

  /**
   * The player's app went to the background while a question was open. Under
   * a per-item timer the app takes that question away and the play still
   * ranks; under any other timer the play is saved but kept off the
   * leaderboard.
   */
  @IsOptional()
  @IsBoolean()
  leftApp?: boolean;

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

  /** The dare whose round this is (`GET /dares/:code/round`): the play answers it. */
  @IsOptional()
  @Matches(DARE_CODE)
  dare?: string;
}

export class GetQuizQuery {
  /** The level a question bank's round is dealt for; without it the round mixes the levels. */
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

export const QUIZ_SOURCES = ['community'] as const;
export type QuizSource = (typeof QUIZ_SOURCES)[number];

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

  /** Several formats at once, comma separated (what a party can play); replaces `format`. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string'
      ? value
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : value,
  )
  @IsArray()
  @IsEnum(QuizFormat, { each: true })
  formats?: QuizFormat[];

  /** Only quizzes carrying this tag (`party`: the starter packs for parties). */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  tag?: string;

  /** `community`: only what players made and shared, never Lamma's own catalogue. */
  @IsOptional()
  @IsIn(QUIZ_SOURCES)
  source?: QuizSource;

  /** `true`: only premium packs; `false`: only the others; both when absent. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  premium?: boolean;

  /** `true`: only question banks (topics); `false`: only quizzes played whole; both when absent. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  bank?: boolean;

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

export const QUIZ_VISIBILITIES = ['private', 'public'] as const;
export type QuizVisibility = (typeof QUIZ_VISIBILITIES)[number];

export class PublishQuizDto {
  /**
   * `private`: a pack for the author's own rooms, never listed and not counted
   * against the monthly publish quota. Omitted: public, as before.
   */
  @IsOptional()
  @IsIn(QUIZ_VISIBILITIES)
  visibility?: QuizVisibility;
}

export class QuizVisibilityDto {
  @IsIn(QUIZ_VISIBILITIES)
  visibility!: QuizVisibility;
}
