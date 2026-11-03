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
import { SUPPORTED_LOCALES } from '../../common/constants/locales';

export class RoomSettingsDto {
  @IsOptional() @IsInt() @Min(2) @Max(12) maxPlayers?: number;
  @IsOptional() @IsInt() @Min(0) @Max(50) maxSpectators?: number;
  @IsOptional() @IsBoolean() videoEnabled?: boolean;
  @IsOptional() @IsBoolean() allowLateJoin?: boolean;
  @IsOptional() @IsIn(SUPPORTED_LOCALES) lang?: string;
  @IsOptional() @IsString() @MaxLength(60) hostVoice?: string;
  @IsOptional() @IsBoolean() autoRematch?: boolean;
}

export class CreateRoomDto {
  @IsOptional() @IsString() @MaxLength(80) title?: string;
  @IsOptional() @IsIn(SUPPORTED_LOCALES) lang?: string;
  @IsOptional() @IsIn(['PRIVATE', 'PUBLIC']) visibility?: 'PRIVATE' | 'PUBLIC';
  @IsOptional() @IsObject() settings?: RoomSettingsDto;
}

export class StartMatchDto {
  @IsString() quizId: string;
  @IsString() modeId: string;
  @IsOptional() @IsIn(['ROOM', 'LIVE5']) kind?: 'ROOM' | 'LIVE5';
}
