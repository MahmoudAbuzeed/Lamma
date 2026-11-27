import { IsOptional, IsString, Length } from 'class-validator';
import { IsAccountEmail } from './account-email';

export class VerifyOtpDto {
  @IsAccountEmail()
  email: string;

  @IsString()
  @Length(6, 6)
  otp: string;
}

export class EmailOnlyDto {
  @IsAccountEmail()
  email: string;
}

export class ResetPasswordDto {
  @IsAccountEmail()
  email: string;

  @IsString()
  @Length(6, 6)
  code: string;

  @IsString()
  @Length(8, 128)
  password: string;
}

export class RefreshDto {
  @IsString()
  refreshToken: string;
}

export class LogoutDto {
  @IsOptional()
  @IsString()
  refreshToken?: string;

  /** Revoke every refresh token issued so far (all devices). */
  @IsOptional()
  everywhere?: boolean;
}
