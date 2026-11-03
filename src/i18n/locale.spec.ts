import {
  DEFAULT_LOCALE,
  localizedField,
  normalizeLocale,
  parseAcceptLanguage,
  resolveLocale,
  toLocale,
} from './locale';

describe('normalizeLocale', () => {
  it('keeps the supported tags', () => {
    expect(normalizeLocale('ar-EG')).toBe('ar-EG');
    expect(normalizeLocale('ar')).toBe('ar');
    expect(normalizeLocale('en')).toBe('en');
  });

  it('folds legacy and regional tags', () => {
    expect(normalizeLocale('ar-SA')).toBe('ar');
    expect(normalizeLocale('ar-KW')).toBe('ar');
    expect(normalizeLocale('AR_eg')).toBe('ar-EG');
    expect(normalizeLocale('en-US')).toBe('en');
    expect(normalizeLocale(' en-GB ')).toBe('en');
  });

  it('rejects unknown input', () => {
    expect(normalizeLocale('fr')).toBeUndefined();
    expect(normalizeLocale('')).toBeUndefined();
    expect(normalizeLocale(null)).toBeUndefined();
    expect(normalizeLocale(42)).toBeUndefined();
  });

  it('toLocale falls back to the default', () => {
    expect(toLocale('xx')).toBe(DEFAULT_LOCALE);
    expect(toLocale('ar-SA')).toBe('ar');
  });
});

describe('parseAcceptLanguage', () => {
  it('picks the highest q among supported tags', () => {
    expect(parseAcceptLanguage('en-US,en;q=0.9,ar;q=0.8')).toBe('en');
    expect(parseAcceptLanguage('fr-FR,ar-SA;q=0.5')).toBe('ar');
    expect(parseAcceptLanguage('ar-EG;q=0.3,en;q=0.9')).toBe('en');
  });

  it('keeps header order on ties and ignores wildcards', () => {
    expect(parseAcceptLanguage('ar-EG,en')).toBe('ar-EG');
    expect(parseAcceptLanguage('*')).toBeUndefined();
    expect(parseAcceptLanguage('*,ar;q=0.1')).toBe('ar');
  });

  it('treats a malformed q as 1 and accepts arrays', () => {
    expect(parseAcceptLanguage('ar;q=abc,en;q=0.5')).toBe('ar');
    expect(parseAcceptLanguage(['fr', 'en'])).toBe('en');
    expect(parseAcceptLanguage(undefined)).toBeUndefined();
    expect(parseAcceptLanguage('')).toBeUndefined();
  });
});

describe('resolveLocale', () => {
  it('prefers explicit, then the saved preference, then the header', () => {
    expect(
      resolveLocale({
        explicit: 'en',
        userLocale: 'ar',
        acceptLanguage: 'ar-EG',
      }),
    ).toBe('en');
    expect(resolveLocale({ userLocale: 'ar', acceptLanguage: 'en' })).toBe(
      'ar',
    );
    expect(resolveLocale({ acceptLanguage: 'en' })).toBe('en');
    expect(resolveLocale({})).toBe(DEFAULT_LOCALE);
  });

  it('skips unsupported values at every level', () => {
    expect(
      resolveLocale({
        explicit: 'fr',
        userLocale: 'xx',
        acceptLanguage: 'de,en;q=0.1',
      }),
    ).toBe('en');
  });
});

describe('localizedField', () => {
  it('serves Arabic to both Arabic locales', () => {
    expect(localizedField('ar-EG', 'ع', 'E')).toBe('ع');
    expect(localizedField('ar', 'ع', 'E')).toBe('ع');
    expect(localizedField('en', 'ع', 'E')).toBe('E');
    expect(localizedField(undefined, 'ع', 'E')).toBe('ع');
  });
});
