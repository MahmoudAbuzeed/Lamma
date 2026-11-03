import { IsOptional, IsString } from 'class-validator';

export class MuteDto {
  /** Omit to mute everyone except the host. */
  @IsOptional() @IsString() userId?: string;
}

export class KickDto {
  @IsString() userId: string;
}
