import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

export class AppleMobileDto {
  @IsString()
  @MinLength(20)
  identityToken: string;

  /**
   * From `POST apple/challenge`. With it the token must carry that
   * challenge's nonce, and the challenge is spent by this call.
   */
  @IsOptional()
  @IsUUID()
  challengeId?: string;

  /** Apple's single-use `authorizationCode` of the same sign-in. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(2048)
  authorizationCode?: string;

  // Apple only returns the name on the first authorization.
  @IsOptional()
  @IsString()
  @MaxLength(200)
  fullName?: string;

  @IsOptional()
  @IsUUID()
  guestUserId?: string;

  /** 13+ attestation from the app's age gate (recorded on first sign-in). */
  @IsOptional()
  @IsBoolean()
  ageConfirmed?: boolean;
}
