import { IsString } from 'class-validator';
import { IsAccountEmail } from './account-email';

export class LoginDto {
  @IsAccountEmail()
  email: string;

  @IsString()
  password: string;
}
