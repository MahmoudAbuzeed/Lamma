import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { IsLocale } from '../../i18n';
import { DIFFICULTY_LEVELS, type DifficultyLevel } from '../../mode/difficulty';

export class RequestPackDto {
  @IsOptional()
  @IsLocale()
  lang?: string;

  /** Constrain the theme to one category; the AI still picks the subcategory. */
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  /** Overrides the adaptive pick (the player's recent accuracy) for the generated quiz. */
  @IsOptional()
  @IsIn(DIFFICULTY_LEVELS)
  difficulty?: DifficultyLevel;
}

export const PACK_FEEDBACK_REASONS = [
  'wrong_answer',
  'offensive',
  'boring',
  'other',
] as const;

export class PackFeedbackDto {
  @IsIn(['up', 'down'])
  reaction: 'up' | 'down';

  /** Without a quizId the reaction applies to the whole pack. */
  @IsOptional()
  @IsUUID()
  quizId?: string;

  @IsOptional()
  @IsIn(PACK_FEEDBACK_REASONS)
  reason?: (typeof PACK_FEEDBACK_REASONS)[number];
}

export class MinePacksQuery {
  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}
