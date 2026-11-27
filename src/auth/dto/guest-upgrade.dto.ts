import {
  Equals,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { IsAccountEmail } from './account-email';
import { IsLocale } from '../../i18n';

/** Register's fields without the anti-bot ones: the caller already holds a guest session. */
export class GuestUpgradeDto {
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name: string;

  @IsAccountEmail()
  email: string;

  @IsString()
  @MinLength(8, { message: 'PASSWORD_TOO_SHORT' })
  @Matches(/(?=.*[a-zA-Z])/, { message: 'PASSWORD_NEEDS_LETTER' })
  @Matches(/(?=.*\d)/, { message: 'PASSWORD_NEEDS_DIGIT' })
  password: string;

  @Equals(true, { message: 'AGE_CONFIRMATION_REQUIRED' })
  ageConfirmed: boolean;

  @IsOptional()
  @IsLocale()
  locale?: string;

  @IsOptional()
  @IsString()
  @Length(2, 2)
  country?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  signupSource?: string;
}

export class GuestUpgradeVerifyDto {
  @IsString()
  @Length(6, 6)
  otp: string;
}
