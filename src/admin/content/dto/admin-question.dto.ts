import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  DIFFICULTY_LEVELS,
  type DifficultyLevel,
} from '../../../mode/difficulty';

export const QUESTION_STATES = ['all', 'edited', 'removed'] as const;
export type QuestionState = (typeof QUESTION_STATES)[number];

export class AdminQuestionSearchQuery {
  /**
   * Words of the question, its choices, answer or explanation, or a question id.
   * Tashkil, tatweel and the forms of alef, yaa and taa marbuta are ignored.
   */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  /** One catalogue quiz; every one when absent. */
  @IsOptional()
  @IsUUID()
  quizId?: string;

  /** The question's level (EXPERT counts as HARD). */
  @IsOptional()
  @IsIn(DIFFICULTY_LEVELS)
  difficulty?: DifficultyLevel;

  /** all: the questions players get; edited: those an admin rewrote; removed: those taken out. */
  @IsOptional()
  @IsIn(QUESTION_STATES)
  state?: QuestionState;

  /** From 0; 30 questions a page. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(5000)
  page?: number;
}

export class AdminQuestionEditDto {
  /**
   * The question in full, as the quiz document holds it (prompt, input,
   * difficulty, explanation…). Its id stays, and so do its pictures.
   */
  @IsObject()
  item: Record<string, unknown>;

  /** Why, for the audit log and the next reader of the files. */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;

  /** The content-rule signs found on the question were read: let them stand. */
  @IsOptional()
  @IsBoolean()
  keep?: boolean;
}

export class AdminQuestionRemoveDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}
