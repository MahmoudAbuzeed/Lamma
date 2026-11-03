import 'reflect-metadata';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsString,
  Min,
  ValidateNested,
  ValidationError,
  validateSync,
} from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { flattenValidationErrors } from './validation';

class Inner {
  @IsInt()
  @Min(1)
  n!: number;
}

class Outer {
  @IsString()
  name!: string;

  @ValidateNested()
  @Type(() => Inner)
  inner!: Inner;
}

describe('flattenValidationErrors', () => {
  it('returns nothing for no errors', () => {
    expect(flattenValidationErrors([])).toEqual([]);
  });

  it('lists every constraint, depth first, including nested children', () => {
    const errors: ValidationError[] = [
      {
        property: 'a',
        constraints: { isString: 'a must be a string', x: 'a is x' },
        children: [],
      },
      {
        property: 'b',
        children: [
          {
            property: 'c',
            constraints: { isInt: 'c must be an integer' },
            children: [
              { property: 'd', constraints: { min: 'd must be >= 1' } },
            ],
          },
        ],
      },
      { property: 'e' },
    ];
    expect(flattenValidationErrors(errors)).toEqual([
      'a must be a string',
      'a is x',
      'c must be an integer',
      'd must be >= 1',
    ]);
  });

  it('flattens real class-validator output', () => {
    const dto = plainToInstance(Outer, { name: 5, inner: { n: 0.5 } });
    const lines = flattenValidationErrors(validateSync(dto));
    expect(lines).toEqual(
      expect.arrayContaining([
        'name must be a string',
        'n must be an integer number',
        'n must not be less than 1',
      ]),
    );
    expect(lines).toHaveLength(3);
  });
});
