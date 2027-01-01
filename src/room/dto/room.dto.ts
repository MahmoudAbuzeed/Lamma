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
import {
  BOARD_LENGTHS,
  type AnswerWay,
  type BoardLength,
  type PartyFlow,
} from '../../mode/mode-rules';
import {
  ANSWER_WAYS,
  ITEM_COUNT_RANGE,
  ITEM_SECONDS_RANGE,
  PARTY_FLOWS,
} from '../../match/start-options';
import {
  ACT_SECONDS_RANGE,
  TARGET_SCORE_RANGE,
} from '../../match/aflam/aflam-rules';

export class RoomSettingsDto {
  /** `null` asks for no player limit (plans that allow it). */
  @IsOptional() @IsInt() @Min(2) @Max(12) maxPlayers?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(50) maxSpectators?: number;
  @IsOptional() @IsBoolean() videoEnabled?: boolean;
  @IsOptional() @IsBoolean() allowLateJoin?: boolean;
  @IsOptional() @IsLocale() lang?: string;
  @IsOptional() @IsString() @MaxLength(60) hostVoice?: string;
  @IsOptional() @IsBoolean() autoRematch?: boolean;
  @IsOptional() @IsBoolean() reactions?: boolean;
  /** A private room on the home list, where players ask to join it. */
  @IsOptional() @IsBoolean() listed?: boolean;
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
  @IsOptional() @IsIn(ANSWER_WAYS) nextAnswerWay?: AnswerWay | null;
  @IsOptional()
  @IsInt()
  @Min(TARGET_SCORE_RANGE.min)
  @Max(TARGET_SCORE_RANGE.max)
  nextTargetScore?: number | null;
  @IsOptional()
  @IsInt()
  @Min(ACT_SECONDS_RANGE.min)
  @Max(ACT_SECONDS_RANGE.max)
  nextActSeconds?: number | null;
  @IsOptional() @IsIn(BOARD_LENGTHS) nextBoardLength?: BoardLength | null;
  @IsOptional() @IsString() @MaxLength(32) nextGameSet?: string | null;
}

export class CreateRoomDto {
  @IsOptional() @IsString() @MaxLength(80) title?: string;
  @IsOptional() @IsLocale() lang?: string;
  @IsOptional() @IsIn(['PRIVATE', 'PUBLIC']) visibility?: 'PRIVATE' | 'PUBLIC';
  @IsOptional() @IsObject() settings?: RoomSettingsDto;
}

export class PinRoomDto {
  /** The name it is kept under; the one it has when absent. */
  @IsOptional() @IsString() @MaxLength(80) title?: string;
}

export class RenameRoomDto {
  /** Empty takes the name off. */
  @IsString() @MaxLength(80) title: string;
}

export class StartMatchDto {
  /** Every mode but Aflam and the board games plays a quiz. */
  @IsOptional() @IsString() quizId?: string;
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
  /** Choices or typing, for every choice question of the match. */
  @IsOptional() @IsIn(ANSWER_WAYS) answerWay?: AnswerWay;
  /** Aflam only; each falls back to its `next…` room setting, then to the mode. */
  @IsOptional()
  @IsInt()
  @Min(TARGET_SCORE_RANGE.min)
  @Max(TARGET_SCORE_RANGE.max)
  targetScore?: number;
  @IsOptional()
  @IsInt()
  @Min(ACT_SECONDS_RANGE.min)
  @Max(ACT_SECONDS_RANGE.max)
  actSeconds?: number;
  /** Games with no quiz only; falls back to `nextBoardLength`, then to NORMAL. */
  @IsOptional() @IsIn(BOARD_LENGTHS) length?: BoardLength;
  /** An extra set of a game with no quiz; falls back to `nextGameSet`. */
  @IsOptional() @IsString() @MaxLength(32) set?: string;
}

export class CreateInviteDto {
  @IsOptional() @IsString() toUserId?: string;
}
