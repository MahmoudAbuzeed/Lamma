import { IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { IsLocale } from '../../i18n';

export class GuestDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @IsLocale()
  locale?: string;

  @IsOptional()
  @IsString()
  @Length(2, 2)
  country?: string;
}
