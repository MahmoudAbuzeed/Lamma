import {
  Equals,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class DeleteAccountDto {
  @IsString()
  @Equals('DELETE MY ACCOUNT')
  confirmation: string;

  /**
   * A fresh `authorizationCode` from Sign in with Apple, for an Apple account
   * the server holds no token of (409 `APPLE_CONFIRM_REQUIRED`): it is what
   * lets the server ask Apple to revoke the sign-in.
   */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(2048)
  appleAuthorizationCode?: string;
}
