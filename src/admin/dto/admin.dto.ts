import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { PageQuery } from '../../common/pagination';

export class UpdateUserDto {
  @IsOptional()
  @IsBoolean()
  isAdmin?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3)
  trustLevel?: number;

  /** Settable only with a token Architecto signed (the admin pages). */
  @IsOptional()
  @IsBoolean()
  isSuperAdmin?: boolean;

  @IsOptional()
  @IsBoolean()
  isBanned?: boolean;

  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(300)
  banReason?: string;
}

export class SetFlagDto {
  @IsBoolean()
  enabled: boolean;
}

export class AdminUsersQuery extends PageQuery {
  @ApiPropertyOptional({
    description: 'Email, name, @username or phone digits',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class AdminAuditQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'An action, or its prefix (`admin.`)' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  action?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  userId?: string;
}
