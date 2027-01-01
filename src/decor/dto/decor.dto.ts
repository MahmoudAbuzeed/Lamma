import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { DECOR, type DecorKind } from '../decor';

const keysOf = (kind: DecorKind) =>
  DECOR.filter((l) => l.kind === kind).map((l) => l.key);

/** A kind left out stays as it is; `null` takes it off. */
export class WearDto {
  @ApiPropertyOptional({ enum: keysOf('frame'), nullable: true })
  @IsOptional()
  @IsIn(keysOf('frame'))
  frame?: string | null;

  @ApiPropertyOptional({ enum: keysOf('table'), nullable: true })
  @IsOptional()
  @IsIn(keysOf('table'))
  table?: string | null;

  @ApiPropertyOptional({ enum: keysOf('celebration'), nullable: true })
  @IsOptional()
  @IsIn(keysOf('celebration'))
  celebration?: string | null;
}
