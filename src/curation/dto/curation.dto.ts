import { PickType, QuizStatus, ReportTarget } from '@prisma/client';
import {
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class PickDto {
  @IsEnum(PickType)
  type: PickType;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class ModerateStatusDto {
  @IsIn(['LAB', 'UNLISTED', 'REMOVED'])
  status: Extract<QuizStatus, 'LAB' | 'UNLISTED' | 'REMOVED'>;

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
}

export class ResolveReportDto {
  @IsIn(['dismiss', 'unlist', 'remove', 'ban_user', 'delete_comment'])
  action: 'dismiss' | 'unlist' | 'remove' | 'ban_user' | 'delete_comment';

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}
