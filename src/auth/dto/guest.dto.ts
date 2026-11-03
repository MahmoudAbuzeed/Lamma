import { IsIn, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { SUPPORTED_LOCALES } from '../../common/constants/locales';

export class GuestDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @IsIn(SUPPORTED_LOCALES)
  locale?: string;

  @IsOptional()
  @IsString()
  @Length(2, 2)
  country?: string;
}
