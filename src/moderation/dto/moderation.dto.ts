import { ApiPropertyOptional } from '@nestjs/swagger';
import { RoomStatus, RoomVisibility } from '@prisma/client';
import {
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

/** Shown to the player as written; passes the content rules. */
export class WarnUserDto {
  @IsString()
  @MinLength(2)
  @MaxLength(500)
  reason: string;

  @ApiPropertyOptional({ description: 'The room the moderator was watching' })
  @IsOptional()
  @IsUUID()
  roomId?: string;
}

/** The reason is what the player reads when sign-in is refused. */
export class BanUserDto {
  @IsString()
  @MinLength(2)
  @MaxLength(300)
  reason: string;

  @ApiPropertyOptional({ description: 'The room the moderator was watching' })
  @IsOptional()
  @IsUUID()
  roomId?: string;
}

export class ModerationListQuery {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsString()
  cursor?: string;
}

export class ModerationRoomsQuery {
  /** Open and in-match rooms when absent. */
  @IsOptional()
  @IsEnum(RoomStatus)
  status?: RoomStatus;

  @IsOptional()
  @IsEnum(RoomVisibility)
  visibility?: RoomVisibility;

  /** A room's title or code, or its host's name or username. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsString()
  cursor?: string;
}
