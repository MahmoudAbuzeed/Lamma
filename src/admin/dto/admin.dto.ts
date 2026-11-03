import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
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

  @IsOptional()
  @IsBoolean()
  isBanned?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  banReason?: string;
}

export class SetFlagDto {
  @IsBoolean()
  enabled: boolean;
}
