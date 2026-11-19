import {
  Equals,
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import { IsLocale } from '../../i18n';

export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @Length(2, 60)
  name?: string;

  // Lowercase handle, 3–24 chars, letters/digits/underscore.
  @IsOptional()
  @Matches(/^[a-z0-9_]{3,24}$/)
  username?: string;

  /** Only `null` (remove the picture). A picture is set with `avatarMediaId`. */
  @IsOptional()
  @Equals(null)
  avatarUrl?: null;

  /** A READY image asset the caller uploaded; `null` removes the picture. */
  @IsOptional()
  @IsUUID()
  avatarMediaId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(280)
  bio?: string | null;

  @IsOptional()
  @IsLocale()
  locale?: string;

  @IsOptional()
  @IsString()
  @Length(2, 2)
  country?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @IsOptional()
  @IsBoolean()
  pushEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  leaguesEnabled?: boolean;
}
