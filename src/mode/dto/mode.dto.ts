import { QuizFormat } from '@prisma/client';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsObject,
  IsOptional,
  IsString,
  Length,
  MaxLength,
} from 'class-validator';

export class CreateModeDto {
  @IsString()
  @Length(2, 40)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;

  /** Partial rules; merged over the defaults, then validated against the schema. */
  @IsObject()
  rules: Record<string, unknown>;

  @IsArray()
  @ArrayMinSize(1)
  @IsEnum(QuizFormat, { each: true })
  applicableFormats: QuizFormat[];

  @IsOptional()
  @IsBoolean()
  publish?: boolean;
}

export class UpdateModeDto {
  @IsOptional()
  @IsString()
  @Length(2, 40)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;

  @IsOptional()
  @IsObject()
  rules?: Record<string, unknown>;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsEnum(QuizFormat, { each: true })
  applicableFormats?: QuizFormat[];
}
