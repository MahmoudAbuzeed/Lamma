import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { SUPPORTED_LOCALES } from '../../common/constants/locales';

class MatchContextDto {
  @IsOptional()
  @IsString()
  quizId?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  version?: number;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  itemId?: string;

  @IsOptional()
  @IsIn(SUPPORTED_LOCALES)
  lang?: string;
}

export class HandwritingDto extends MatchContextDto {
  /** PNG or JPEG of the strokes on a plain background, base64 (≤ 2 MB). */
  @IsString()
  @MaxLength(2_800_000)
  imageBase64: string;

  @IsIn(['image/png', 'image/jpeg', 'image/webp'])
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
}

export class VoiceDto extends MatchContextDto {
  /** ≤ 5 s clip, base64 (≤ 1.5 MB): audio/wav (16 kHz mono PCM) or Opus in ogg/webm. */
  @IsString()
  @MaxLength(2_100_000)
  audioBase64: string;

  @IsIn(['audio/wav', 'audio/ogg;codecs=opus', 'audio/webm;codecs=opus'])
  mime: string;
}
