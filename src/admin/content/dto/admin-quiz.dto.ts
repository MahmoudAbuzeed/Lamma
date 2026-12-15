import { PickType, QuizFormat, QuizStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { IsLocale } from '../../../i18n';
import { PresignDto } from '../../../media/dto/media.dto';
import { UpdateDraftDto } from '../../../quiz/dto/quiz.dto';

const commaList = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : value;

export const QUIZ_SOURCES = ['house', 'catalog', 'community', 'ai'] as const;
export type QuizSource = (typeof QUIZ_SOURCES)[number];

export class AdminQuizListQuery {
  /** Comma separated; every status when absent. */
  @IsOptional()
  @Transform(commaList)
  @IsArray()
  @IsEnum(QuizStatus, { each: true })
  status?: QuizStatus[];

  /** Comma separated. */
  @IsOptional()
  @Transform(commaList)
  @IsArray()
  @IsEnum(QuizFormat, { each: true })
  format?: QuizFormat[];

  @IsOptional()
  @IsLocale()
  lang?: string;

  @IsOptional()
  @IsUUID()
  categoryId?: string;

  /** house: Lamma's own packs; catalog: content/catalog; community: players'; ai: AI packs. */
  @IsOptional()
  @IsIn(QUIZ_SOURCES)
  source?: QuizSource;

  @IsOptional()
  @IsUUID()
  authorId?: string;

  /** `true`: only premium packs; `false`: only the others. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  premium?: boolean;

  /** Matches the title. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsIn(['new', 'updated', 'plays'])
  sort?: 'new' | 'updated' | 'plays';

  @IsOptional()
  @IsString()
  cursor?: string;

  /** Rows a page, 30 when absent: the whole catalogue (about 120) fits in one page of 200. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export const ADMIN_PUBLISH_STATUSES = [
  'LAB',
  'CURATOR_PICK',
  'EDITOR_PICK',
  'FEATURED',
  'UNLISTED',
  'PRIVATE',
] as const satisfies readonly QuizStatus[];
export type AdminPublishStatus = (typeof ADMIN_PUBLISH_STATUSES)[number];

export class AdminPublishDto {
  /** LAB lists it; a pick lists it and marks it; UNLISTED plays by link only; PRIVATE plays in its author's rooms. */
  @IsIn(ADMIN_PUBLISH_STATUSES)
  status: AdminPublishStatus;
}

export class AdminPremiumDto {
  /** true: only a plan with `premiumPacks` plays it; false: everyone does. */
  @IsBoolean()
  premium: boolean;
}

export class AdminPickDto {
  @IsEnum(PickType)
  type: PickType;
}

export class AdminPresignDto extends PresignDto {
  /** The quiz the file is for; its author owns the file. Lamma's own account when absent. */
  @IsOptional()
  @IsUUID()
  quizId?: string;
}

export class AdminUpdateDraftDto extends UpdateDraftDto {
  /** A ready picture shown on the quiz card; null takes it away. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  coverMediaId?: string | null;
}
