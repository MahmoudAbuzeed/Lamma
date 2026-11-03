import { IsString, Equals } from 'class-validator';

export class DeleteAccountDto {
  @IsString()
  @Equals('DELETE MY ACCOUNT')
  confirmation: string;
}
