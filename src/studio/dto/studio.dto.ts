import { Difficulty, QuizFormat } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { IsLocale } from '../../i18n';
import type { ParsedItem } from '../import-parser';

export class ParseTextDto {
  @IsString()
  @MaxLength(100_000)
  text: string;

  @IsOptional()
  @IsIn(['paste', 'csv'])
  kind?: 'paste' | 'csv';
}

export class PhotoImportDto {
  @IsString()
  @MaxLength(6_000_000)
  imageBase64: string;

  @IsIn(['image/png', 'image/jpeg', 'image/webp'])
  mime: 'image/png' | 'image/jpeg' | 'image/webp';

  @IsOptional()
  @IsLocale()
  lang?: string;
}

export class VoiceImportDto {
  @IsString()
  @MaxLength(4_000_000)
  audioBase64: string;

  @IsIn(['audio/wav', 'audio/ogg;codecs=opus', 'audio/webm;codecs=opus'])
  mime: string;

  @IsOptional()
  @IsLocale()
  lang?: string;
}

export class AiDraftDto {
  @IsString()
  @MaxLength(200)
  topic: string;

  @IsOptional()
  @IsInt()
  @Min(3)
  @Max(30)
  count?: number;

  @IsOptional()
  @IsLocale()
  lang?: string;

  @IsOptional()
  @IsEnum(Difficulty)
  difficulty?: Difficulty;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @IsIn(
    ['typed', 'mcq', 'true_false', 'slider', 'emoji', 'voice', 'handwriting'],
    { each: true },
  )
  inputKinds?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  instructions?: string;
}

export class TtsPromptDto {
  @IsString()
  @MaxLength(300)
  text: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  voice?: string;

  @IsOptional()
  @IsIn([
    'cheerful',
    'excited',
    'friendly',
    'sad',
    'whispering',
    'shouting',
    'newscast',
  ])
  style?: string;

  @IsOptional()
  @IsLocale()
  lang?: string;
}

export class AliasItemDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  id?: string;

  @IsString()
  @MaxLength(120)
  canonical: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  aliases?: string[];
}

export class AliasesDto {
  @IsOptional()
  @IsLocale()
  lang?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => AliasItemDto)
  items: AliasItemDto[];

  /** Skip the AI pass (rule-based variants only). */
  @IsOptional()
  @IsBoolean()
  useAi?: boolean;
}

export class GridLayoutCellDto {
  @IsInt()
  @Min(0)
  @Max(29)
  row: number;

  @IsInt()
  @Min(0)
  @Max(29)
  col: number;

  @IsOptional()
  @IsBoolean()
  block?: boolean;
}

export class GridSlotsDto {
  @IsInt()
  @Min(2)
  @Max(30)
  rows: number;

  @IsInt()
  @Min(2)
  @Max(30)
  cols: number;

  @IsArray()
  @ArrayMaxSize(900)
  @ValidateNested({ each: true })
  @Type(() => GridLayoutCellDto)
  cells: GridLayoutCellDto[];
}

export class GridWordDto {
  @IsString()
  @MaxLength(40)
  id: string;

  @IsString()
  @MaxLength(40)
  answer: string;

  @IsOptional()
  @IsIn(['across', 'down'])
  direction?: 'across' | 'down';
}

export class GridCluesDto {
  @IsOptional()
  @IsLocale()
  lang?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  theme?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => GridWordDto)
  words: GridWordDto[];
}

export class ImageSuggestDto {
  @IsOptional()
  @IsLocale()
  lang?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  context?: string;
}

export class MediaIdParam {
  @IsUUID()
  mediaId: string;
}

/** One candidate item as returned by the parse, photo and voice imports. */
export class ImportItemDto implements ParsedItem {
  @IsString()
  prompt: string;

  @IsString()
  answer: string;

  @IsArray()
  @IsString({ each: true })
  aliases: string[];

  @IsOptional()
  @IsString()
  hint?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  options?: string[];

  // The CSV parser can emit -1 (or NaN, serialized as null) for an unmatched
  // "correct" column, and clients send parse output back unchanged.
  @IsOptional()
  @IsInt()
  correctIndex?: number;
}

export class ImportDocumentDto {
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ImportItemDto)
  items?: ImportItemDto[];

  @IsOptional()
  @IsEnum(QuizFormat)
  format?: QuizFormat;
}
