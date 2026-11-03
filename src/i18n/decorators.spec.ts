import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { IsOptional, validateSync } from 'class-validator';
import { IsLocale } from './decorators';

class Dto {
  @IsOptional()
  @IsLocale()
  locale?: string;
}

const build = (locale?: unknown) =>
  plainToInstance(Dto, { locale }, { enableImplicitConversion: false });

describe('IsLocale', () => {
  it('normalizes legacy tags before validating', () => {
    const dto = build('ar-SA');
    expect(dto.locale).toBe('ar');
    expect(validateSync(dto)).toHaveLength(0);
  });

  it('accepts the supported tags and an absent value', () => {
    for (const locale of ['ar-EG', 'ar', 'en', undefined]) {
      expect(validateSync(build(locale))).toHaveLength(0);
    }
  });

  it('rejects unknown tags with the LOCALE_UNSUPPORTED constraint', () => {
    const errors = validateSync(build('fr'));
    expect(errors).toHaveLength(1);
    expect(Object.values(errors[0].constraints ?? {})).toContain(
      'LOCALE_UNSUPPORTED',
    );
  });
});
