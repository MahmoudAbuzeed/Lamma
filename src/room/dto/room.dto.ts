import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { IsLocale } from '../../i18n';
import {
  DIFFICULTY_CHOICES,
  type DifficultyChoice,
} from '../../mode/difficulty';

export class RoomSettingsDto {
  /** `null` asks for no player limit (plans that allow it). */
  @IsOptional() @IsInt() @Min(2) @Max(12) maxPlayers?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(50) maxSpectators?: number;
  @IsOptional() @IsBoolean() videoEnabled?: boolean;
  @IsOptional() @IsBoolean() allowLateJoin?: boolean;
  @IsOptional() @IsLocale() lang?: string;
  @IsOptional() @IsString() @MaxLength(60) hostVoice?: string;
  @IsOptional() @IsBoolean() autoRematch?: boolean;
  @IsOptional() @IsString() @MaxLength(64) nextQuizId?: string | null;
  @IsOptional() @IsString() @MaxLength(64) nextModeId?: string | null;
  @IsOptional()
  @IsIn(DIFFICULTY_CHOICES)
  nextDifficulty?: DifficultyChoice | null;
}

export class CreateRoomDto {
  @IsOptional() @IsString() @MaxLength(80) title?: string;
  @IsOptional() @IsLocale() lang?: string;
  @IsOptional() @IsIn(['PRIVATE', 'PUBLIC']) visibility?: 'PRIVATE' | 'PUBLIC';
  @IsOptional() @IsObject() settings?: RoomSettingsDto;
}

export class StartMatchDto {
  @IsString() quizId: string;
  @IsString() modeId: string;
  @IsOptional() @IsIn(['ROOM', 'LIVE5']) kind?: 'ROOM' | 'LIVE5';
  /** Falls back to settings.nextDifficulty, then MEDIUM; RANDOM is drawn at start. */
  @IsOptional() @IsIn(DIFFICULTY_CHOICES) difficulty?: DifficultyChoice;
}

export class CreateInviteDto {
  @IsOptional() @IsString() toUserId?: string;
}
