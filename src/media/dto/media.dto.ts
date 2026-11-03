import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
export const AUDIO_MIMES = [
  'audio/mpeg',
  'audio/mp4',
  'audio/aac',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
  'audio/x-m4a',
];
export const VIDEO_MIMES = ['video/mp4'];

export class PresignDto {
  @IsIn(['IMAGE', 'AUDIO', 'VIDEO'])
  kind: 'IMAGE' | 'AUDIO' | 'VIDEO';

  @IsString()
  @MaxLength(80)
  mime: string;

  @IsInt()
  @Min(1)
  @Max(60 * 1024 * 1024)
  bytes: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  attribution?: string;
}

export class CompleteDto {
  /** Audio trim window (ms); the pipeline caps the clip at 15 s. */
  @IsOptional()
  @IsInt()
  @Min(0)
  startMs?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  endMs?: number;
}
