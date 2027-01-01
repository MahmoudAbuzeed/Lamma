import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  PickType,
  QuizStatus,
  ReportStatus,
  ReportTarget,
} from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PageQuery } from '../../common/pagination';

export class PickDto {
  @IsEnum(PickType)
  type: PickType;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class ModerateStatusDto {
  /**
   * `LAB` approves (listed); `PRIVATE` declines a player's quiz back to its
   * author's own rooms; `UNLISTED` and `REMOVED` hide it.
   */
  @IsIn(['LAB', 'PRIVATE', 'UNLISTED', 'REMOVED'])
  status: Extract<QuizStatus, 'LAB' | 'PRIVATE' | 'UNLISTED' | 'REMOVED'>;

  /** Shown to the author when a quiz waiting for review is declined. */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class AssignCuratorDto {
  @IsUUID()
  userId: string;

  @IsUUID()
  subcategoryId: string;
}

export class AssignEditorDto {
  @IsUUID()
  userId: string;

  @IsUUID()
  categoryId: string;
}

export class ApplyCuratorDto {
  @IsUUID()
  subcategoryId: string;

  @IsString()
  @MaxLength(600)
  note: string;
}

export class ReportedDrawingDto {
  @IsUUID()
  matchId: string;

  /** The turn it was drawn in (`board.round`). */
  @IsInt()
  @Min(0)
  @Max(999)
  round: number;
}

export class CreateReportDto {
  @IsEnum(ReportTarget)
  targetType: ReportTarget;

  @IsString()
  @MaxLength(64)
  targetId: string;

  @IsIn([
    'wrong_answer',
    'offensive',
    'copyright',
    'spam',
    'cheating',
    'harassment',
    'other',
  ])
  reason: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  details?: string;

  /** With a USER: the drawing of theirs in «ارسم وخمّن» that the report is about. */
  @IsOptional()
  @ValidateNested()
  @Type(() => ReportedDrawingDto)
  drawing?: ReportedDrawingDto;
}

export class ResolveReportDto {
  @IsIn([
    'dismiss',
    'unlist',
    'remove',
    'ban_user',
    'warn_user',
    'delete_comment',
  ])
  action:
    | 'dismiss'
    | 'unlist'
    | 'remove'
    | 'ban_user'
    | 'warn_user'
    | 'delete_comment';

  /** For `ban_user` and `warn_user`, what the player reads (the report's reason when absent). */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class ReportsQuery extends PageQuery {
  /** OPEN when absent or empty. */
  @ApiPropertyOptional({ enum: ReportStatus })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === '' ? undefined : value,
  )
  @IsEnum(ReportStatus)
  status?: ReportStatus;
}
