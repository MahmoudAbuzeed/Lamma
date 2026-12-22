import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { PageQuery } from '../../common/pagination';

export class SetCapabilityDto {
  @IsBoolean() enabled: boolean;
}

export class PaymentsPreviewDto {
  @IsBoolean() enabled: boolean;
}

export class PaymentEventsQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Only this user’s events' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  userId?: string;
}
