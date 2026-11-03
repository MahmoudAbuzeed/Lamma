import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CreateCommentDto } from './community.dto';

const check = (body: unknown) => {
  const dto = plainToInstance(CreateCommentDto, { body });
  return { dto, errors: validateSync(dto) };
};

describe('CreateCommentDto', () => {
  it.each(['', ' ', '   \n\t ', ' '])('rejects a blank body %j', (body) => {
    expect(check(body).errors.map((e) => e.property)).toEqual(['body']);
  });

  it('trims the body before validating', () => {
    const { dto, errors } = check('  hello  ');
    expect(errors).toEqual([]);
    expect(dto.body).toBe('hello');
  });

  it('measures the length after trimming', () => {
    expect(check(` ${'x'.repeat(1000)} `).errors).toEqual([]);
    expect(check('x'.repeat(1001)).errors).toHaveLength(1);
  });

  it('leaves a non-string for IsString to reject', () => {
    expect(check(42).errors.map((e) => Object.keys(e.constraints!))).toEqual([
      expect.arrayContaining(['isString']),
    ]);
  });
});
