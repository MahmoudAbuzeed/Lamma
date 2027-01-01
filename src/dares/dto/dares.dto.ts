import { IsIn, IsString, IsUUID } from 'class-validator';

export const DARE_KINDS = ['quiz', 'board'] as const;
export type DareKind = (typeof DARE_KINDS)[number];

/** The finished play to dare others with. */
export class CreateDareDto {
  @IsString() @IsUUID() playId: string;
  /** `quiz`: the `playId` of a submitted play; `board`: that of a game with no quiz. */
  @IsIn(DARE_KINDS) kind: DareKind;
}
