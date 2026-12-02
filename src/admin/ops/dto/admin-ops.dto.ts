import {
  PaymentProvider,
  RoomStatus,
  SubscriptionStatus,
} from '@prisma/client';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { IsLocale } from '../../../i18n';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class ReasonDto {
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason: string;
}

export class AdminCommentsQuery {
  @IsOptional()
  @IsUUID()
  quizId?: string;

  @IsOptional()
  @IsUUID()
  userId?: string;

  /** Matches the comment text. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  /** Deleted comments too. */
  @IsOptional()
  @IsIn(['true', 'false'])
  deleted?: 'true' | 'false';

  @IsOptional()
  @IsString()
  cursor?: string;
}

export class DailyRangeQuery {
  @IsOptional()
  @Matches(DAY)
  from?: string;

  @IsOptional()
  @Matches(DAY)
  to?: string;
}

export class SetDailyDto {
  @IsUUID()
  quizId: string;

  /** The classic mode when absent. */
  @IsOptional()
  @IsUUID()
  modeId?: string;
}

export class DayLangParams {
  @Matches(DAY)
  date: string;

  @IsLocale()
  lang: string;
}

export class SetBadgeDto {
  @IsBoolean()
  isActive: boolean;
}

export class MissionsQuery {
  @IsOptional()
  @Matches(DAY)
  date?: string;

  @IsOptional()
  @IsLocale()
  lang?: string;
}

export class SubscriptionsQuery {
  @IsOptional()
  @IsEnum(SubscriptionStatus)
  status?: SubscriptionStatus;

  @IsOptional()
  @IsEnum(PaymentProvider)
  provider?: PaymentProvider;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  planSlug?: string;

  @IsOptional()
  @IsString()
  cursor?: string;
}

export class RoomsQuery {
  /** Open and in-match rooms when absent. */
  @IsOptional()
  @IsEnum(RoomStatus)
  status?: RoomStatus;

  @IsOptional()
  @IsString()
  cursor?: string;
}

export const BROADCAST_LANGS = ['all', 'ar', 'en'] as const;

export class BroadcastDto {
  @IsString()
  @MinLength(2)
  @MaxLength(65)
  title: string;

  @IsString()
  @MinLength(2)
  @MaxLength(240)
  body: string;

  /** `ar` reaches ar and ar-EG phones. */
  @IsIn(BROADCAST_LANGS)
  lang: (typeof BROADCAST_LANGS)[number];

  /** Count who would get it; send nothing. */
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}
