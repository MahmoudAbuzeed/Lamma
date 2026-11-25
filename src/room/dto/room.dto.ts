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
import type { PartyFlow } from '../../mode/mode-rules';
import {
  ITEM_COUNT_RANGE,
  ITEM_SECONDS_RANGE,
  PARTY_FLOWS,
} from '../../match/start-options';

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
  @IsOptional()
  @IsInt()
  @Min(ITEM_COUNT_RANGE.min)
  @Max(ITEM_COUNT_RANGE.max)
  nextItemCount?: number | null;
  @IsOptional()
  @IsInt()
  @Min(ITEM_SECONDS_RANGE.min)
  @Max(ITEM_SECONDS_RANGE.max)
  nextItemSeconds?: number | null;
  @IsOptional() @IsIn(PARTY_FLOWS) nextPartyFlow?: PartyFlow | null;
  @IsOptional() @IsBoolean() nextHostPlays?: boolean | null;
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
  /** Each falls back to its `next…` room setting, then to the quiz and the mode as written. */
  @IsOptional()
  @IsInt()
  @Min(ITEM_COUNT_RANGE.min)
  @Max(ITEM_COUNT_RANGE.max)
  itemCount?: number;
  @IsOptional()
  @IsInt()
  @Min(ITEM_SECONDS_RANGE.min)
  @Max(ITEM_SECONDS_RANGE.max)
  itemSeconds?: number;
  @IsOptional() @IsIn(PARTY_FLOWS) partyFlow?: PartyFlow;
  @IsOptional() @IsBoolean() hostPlays?: boolean;
}

export class CreateInviteDto {
  @IsOptional() @IsString() toUserId?: string;
}
