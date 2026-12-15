import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  DIFFICULTY_LEVELS,
  type DifficultyLevel,
} from '../../../mode/difficulty';

export const QUESTION_STATES = ['all', 'edited', 'added', 'removed'] as const;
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

  /**
   * all: the questions players get; edited: those an admin rewrote; added:
   * those put in their quiz from another; removed: those taken out.
   */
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

export const TRANSFER_MODES = ['copy', 'move'] as const;
export type TransferMode = (typeof TRANSFER_MODES)[number];

/** The most questions one transfer takes: more than a page of the search. */
export const TRANSFER_MAX = 50;

export class TransferQuestionRef {
  /** The pack the question is in now. */
  @IsUUID()
  quizId: string;

  @IsString()
  @Matches(/^[a-zA-Z0-9_-]{1,40}$/)
  itemId: string;
}

export class AdminQuestionTransferDto {
  /** The pack the questions go to: a catalogue quiz or a pack made as «لمّة». */
  @IsUUID()
  toQuizId: string;

  /** copy: the question stays where it is too; move: it leaves its pack. */
  @IsIn(TRANSFER_MODES)
  mode: TransferMode;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(TRANSFER_MAX)
  @ValidateNested({ each: true })
  @Type(() => TransferQuestionRef)
  questions: TransferQuestionRef[];

  /** Why, for the audit log and the rows the change leaves. */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;

  /** The content-rule signs found on the questions were read: let them stand. */
  @IsOptional()
  @IsBoolean()
  keep?: boolean;
}
