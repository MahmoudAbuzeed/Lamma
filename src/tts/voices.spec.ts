import { SUPPORTED_LOCALES } from '../i18n';
import { AZURE_LOCALE, VOICES, defaultVoice, voiceById } from './voices';

describe('voices', () => {
  it('has unique ids', () => {
    expect(new Set(VOICES.map((v) => v.id)).size).toBe(VOICES.length);
  });

  it.each([...SUPPORTED_LOCALES])(
    '%s has a male and a female voice in its Azure locale',
    (locale) => {
      const mine = VOICES.filter((v) => v.locale === locale);
      expect(new Set(mine.map((v) => v.gender))).toEqual(
        new Set(['male', 'female']),
      );
      for (const v of mine) {
        expect(v.id.startsWith(`${AZURE_LOCALE[locale]}-`)).toBe(true);
        expect(v.id).toMatch(/Neural$/);
        expect(v.label.length).toBeGreaterThan(0);
      }
    },
  );

  it('defaultVoice picks the first voice of the locale', () => {
    expect(defaultVoice('ar-EG').id).toBe('ar-EG-ShakirNeural');
    expect(defaultVoice('ar').id).toBe('ar-SA-HamedNeural');
    expect(defaultVoice('en').id).toBe('en-US-GuyNeural');
  });

  it('defaultVoice normalizes tags and falls back to the default locale', () => {
    expect(defaultVoice('en-GB').locale).toBe('en');
    expect(defaultVoice('ar-SA').locale).toBe('ar');
    expect(defaultVoice('fr').id).toBe('ar-EG-ShakirNeural');
    expect(defaultVoice(undefined).id).toBe('ar-EG-ShakirNeural');
  });

  it('voiceById finds known voices only', () => {
    expect(voiceById('en-US-JennyNeural')).toMatchObject({
      locale: 'en',
      gender: 'female',
    });
    expect(voiceById('en-US-Nobody')).toBeUndefined();
    expect(voiceById('')).toBeUndefined();
  });
});
