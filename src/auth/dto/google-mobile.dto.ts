import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  MinLength,
} from 'class-validator';

export class GoogleMobileDto {
  @IsString()
  @MinLength(20)
  idToken: string;

  // When a guest signs in, their guest account is upgraded instead of creating
  // a second user, so progress and friendships carry over. Honoured only with
  // that guest's bearer on the request.
  @IsOptional()
  @IsUUID()
  guestUserId?: string;

  /** 13+ attestation from the app's age gate (recorded on first sign-in). */
  @IsOptional()
  @IsBoolean()
  ageConfirmed?: boolean;
}
