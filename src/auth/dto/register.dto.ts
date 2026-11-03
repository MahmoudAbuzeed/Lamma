import {
  Equals,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { SUPPORTED_LOCALES } from '../../common/constants/locales';

export class RegisterDto {
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name: string;

  @IsEmail()
  email: string;

  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters' })
  @Matches(/(?=.*[a-zA-Z])/, { message: 'Password must contain a letter' })
  @Matches(/(?=.*\d)/, { message: 'Password must contain a number' })
  password: string;

  /** The app shows a 13+ age gate; registration is refused without it. */
  @Equals(true, { message: 'You must confirm you are 13 or older' })
  ageConfirmed: boolean;

  @IsOptional()
  @IsIn(SUPPORTED_LOCALES)
  locale?: string;

  @IsOptional()
  @IsString()
  @Length(2, 2)
  country?: string;

  @IsOptional()
  @IsString()
  turnstileToken?: string;

  @IsOptional()
  @IsString()
  powSolution?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  signupSource?: string;
}
