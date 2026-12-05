import {
  Equals,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  MinLength,
} from 'class-validator';
import { IsLocale } from '../../i18n';

export class PhoneStartDto {
  /**
   * The number as the person typed it: with `+`, with `00`, or in national
   * form together with `country`.
   */
  @IsString()
  @MinLength(4)
  @MaxLength(32)
  phone: string;

  /** ISO 3166-1 alpha-2 region a number without `+` is read in. */
  @IsOptional()
  @IsString()
  @Length(2, 2)
  country?: string;

  /** Language of the message that carries the code. */
  @IsOptional()
  @IsLocale()
  locale?: string;

  @IsOptional()
  @IsString()
  turnstileToken?: string;

  @IsOptional()
  @IsString()
  powSolution?: string;
}

export class PhoneVerifyDto {
  /** E.164, as `phone/start` returned it. */
  @IsString()
  @MinLength(4)
  @MaxLength(32)
  phone: string;

  @IsString()
  @Length(6, 6)
  otp: string;

  // The app cannot know whether the number is new until this call, so it
  // shows the 13+ gate on the phone screen and always sends it.
  @Equals(true, { message: 'AGE_CONFIRMATION_REQUIRED' })
  ageConfirmed: boolean;

  /** Used only when the number has no account yet. */
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  signupSource?: string;

  // A guest keeps their id when the number is new. Honoured only with that
  // guest's bearer on the request.
  @IsOptional()
  @IsUUID()
  guestUserId?: string;
}
