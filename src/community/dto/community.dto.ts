import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CreateCommentDto {
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  body: string;

  @IsOptional()
  @IsUUID()
  parentId?: string;
}

export class RateDto {
  @IsInt()
  @Min(1)
  @Max(5)
  stars: number;
}
