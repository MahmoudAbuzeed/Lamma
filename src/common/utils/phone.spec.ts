import { dialCountries, maskPhone, parseMobile, phoneCountries } from './phone';

describe('parseMobile', () => {
  it.each([
    ['+20 100 123 4567', undefined],
    ['+201001234567', undefined],
    ['01001234567', 'EG'],
    ['1001234567', 'EG'],
    ['00201001234567', 'EG'],
    ['٠١٠٠١٢٣٤٥٦٧', 'EG'],
    ['  010-0123-4567 ', 'eg'],
  ])('reads %s as the same Egyptian mobile', (input, country) => {
    expect(parseMobile(input, country)).toEqual({
      e164: '+201001234567',
      country: 'EG',
    });
  });

  it('takes the country from the number, not from the hint, when it has a +', () => {
    expect(parseMobile('+201001234567', 'SA')).toEqual({
      e164: '+201001234567',
      country: 'EG',
    });
    expect(parseMobile('0501234567', 'SA')).toEqual({
      e164: '+966501234567',
      country: 'SA',
    });
  });

  it('lets through a plan that cannot tell a mobile from a landline', () => {
    expect(parseMobile('+14155552671')).toEqual({
      e164: '+14155552671',
      country: 'US',
    });
  });

  it.each([
    ['a landline', '+20223456789', undefined],
    ['a prefix no operator has', '+201301234567', undefined],
    ['a national number with no country', '01001234567', undefined],
    ['a national number with an unknown country', '01001234567', 'XX'],
    ['letters', 'abc', 'EG'],
    ['nothing', '', 'EG'],
    ['spaces', '   ', 'EG'],
    ['too few digits', '+2010012', undefined],
  ])('refuses %s', (_what, input, country) => {
    expect(parseMobile(input, country)).toBeNull();
  });

  it('knows one country for Palestine, under either calling code', () => {
    const jawwal = { e164: '+970599123456', country: 'PS' };
    expect(parseMobile('+970599123456')).toEqual(jawwal);
    expect(parseMobile('0599123456', 'PS')).toEqual(jawwal);
    expect(parseMobile('0599123456', 'IL')).toEqual(jawwal);
    expect(parseMobile('+972599123456', 'EG')).toEqual({
      e164: '+972599123456',
      country: 'PS',
    });
    // A number of the other plan, typed without its calling code.
    expect(parseMobile('0502345678', 'PS')).toEqual({
      e164: '+972502345678',
      country: 'PS',
    });
  });

  it('refuses a value that is not a string', () => {
    expect(parseMobile(undefined as unknown as string, 'EG')).toBeNull();
    expect(parseMobile(201001234567 as unknown as string, 'EG')).toBeNull();
  });
});

describe('phoneCountries', () => {
  it('reads a comma-separated list, upper-cased and without repeats', () => {
    expect(phoneCountries('EG, sa ,AE,eg')).toEqual(['EG', 'SA', 'AE']);
  });

  it('drops what is not a country', () => {
    expect(phoneCountries('EG,XX,,Egypt')).toEqual(['EG']);
  });

  it('lists Palestine for any code of its land, once', () => {
    expect(phoneCountries('IL,EG,ps')).toEqual(['PS', 'EG']);
    const all = phoneCountries('*');
    expect(all).toContain('PS');
    expect(all).not.toContain('IL');
  });

  it('is empty for nothing', () => {
    expect(phoneCountries(undefined)).toEqual([]);
    expect(phoneCountries('')).toEqual([]);
  });

  it('opens every country for *, Egypt first and once', () => {
    const all = phoneCountries(' * ');
    expect(all[0]).toBe('EG');
    expect(all.filter((c) => c === 'EG')).toHaveLength(1);
    expect(all).toEqual(expect.arrayContaining(['SA', 'AE', 'US', 'GB']));
    expect(all.length).toBeGreaterThan(200);
  });
});

describe('dialCountries', () => {
  it('gives each country its dial code and its name in the language asked', () => {
    expect(dialCountries(['EG', 'SA'], 'en')).toEqual([
      { code: 'EG', dialCode: '+20', name: 'Egypt' },
      { code: 'SA', dialCode: '+966', name: 'Saudi Arabia' },
    ]);
    const ar = dialCountries(['EG', 'SA'], 'ar-EG');
    expect(ar.map((c) => c.name)).toEqual([
      expect.stringContaining('السعودية'),
      'مصر',
    ]);
  });

  it('names Palestine as Lamma does and never lists its land otherwise', () => {
    expect(dialCountries(['IL', 'PS'], 'en')).toEqual([
      { code: 'PS', dialCode: '+970', name: 'Palestine' },
    ]);
    expect(dialCountries(['PS'], 'ar-EG')[0].name).toBe('فلسطين');
    expect(dialCountries(['PS'], 'ar')[0].name).toBe('فلسطين');
    for (const locale of ['ar-EG', 'ar', 'en']) {
      const text = JSON.stringify(dialCountries(phoneCountries('*'), locale));
      expect(text).not.toMatch(/israel|إسرائيل|"IL"/iu);
    }
  });

  it('sorts by the name in that language and drops what is not a country', () => {
    const names = dialCountries(['US', 'XX', 'AE', 'EG'], 'en').map(
      (c) => c.code,
    );
    expect(names).toEqual(['EG', 'AE', 'US']);
  });
});

describe('maskPhone', () => {
  it('keeps the country code and the last four digits', () => {
    expect(maskPhone('+201001234567')).toBe('+20******4567');
    expect(maskPhone('+14155552671')).toBe('+14*****2671');
  });

  it('hides a value too short to be a number', () => {
    expect(maskPhone('+20123')).toBe('******');
  });
});
