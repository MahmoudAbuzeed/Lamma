import {
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';

export class FriendRequestDto {
  @IsOptional() @IsUUID() userId?: string;
  @IsOptional() @Matches(/^[a-z0-9_]{3,24}$/) username?: string;
}

export class SearchUsersQuery {
  @IsString() @MaxLength(40) q: string;
}
