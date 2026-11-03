import { DEFAULT_LOCALE } from './locale';
import { localeOf } from './request-locale';

describe('localeOf', () => {
  it('defaults without a request, headers or user', () => {
    expect(localeOf(undefined)).toBe(DEFAULT_LOCALE);
    expect(localeOf({})).toBe(DEFAULT_LOCALE);
    expect(localeOf({ headers: {}, user: null })).toBe(DEFAULT_LOCALE);
  });

  it('uses Accept-Language before sign-in', () => {
    expect(localeOf({ headers: { 'accept-language': 'en-GB,ar;q=0.5' } })).toBe(
      'en',
    );
    expect(
      localeOf({ headers: { 'accept-language': ['fr', 'ar-SA;q=0.9'] } }),
    ).toBe('ar');
  });

  it('prefers the saved preference over the header', () => {
    expect(
      localeOf({
        headers: { 'accept-language': 'en' },
        user: { locale: 'ar-EG' },
      }),
    ).toBe('ar-EG');
  });

  it('falls back to the header when the saved locale is unusable', () => {
    for (const locale of [undefined, null, 'fr', 7])
      expect(
        localeOf({ headers: { 'accept-language': 'en' }, user: { locale } }),
      ).toBe('en');
  });
});
