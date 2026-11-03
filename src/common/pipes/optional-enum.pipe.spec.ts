import { BadRequestException } from '@nestjs/common';
import { OptionalEnumPipe } from './optional-enum.pipe';

const meta = { type: 'query' as const, data: 'status' };

describe('OptionalEnumPipe', () => {
  const fromEnum = new OptionalEnumPipe({ A: 'A', B: 'B' } as const);
  const fromList = new OptionalEnumPipe(['OPEN', 'DONE'] as const);

  it.each([
    [undefined, undefined],
    ['', undefined],
    ['A', 'A'],
    ['B', 'B'],
  ])('passes %p through as %p', (input, out) => {
    expect(fromEnum.transform(input, meta)).toBe(out);
  });

  it('accepts a value list', () => {
    expect(fromList.transform('DONE', meta)).toBe('DONE');
  });

  it.each([['a'], ['C'], [['A']], [1]])(
    'rejects %p with a VALIDATION error naming the param',
    (input) => {
      let err: unknown;
      try {
        fromEnum.transform(input, meta);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as BadRequestException).getResponse()).toMatchObject({
        code: 'VALIDATION',
        details: ['status must be one of the following values: A, B'],
      });
    },
  );
});
