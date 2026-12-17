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
