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
