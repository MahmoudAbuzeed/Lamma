import { SUPPORTED_LOCALES } from './locale';
import { MESSAGES } from './messages';
import { createTranslator, PLACEHOLDER } from './translator';
import { t, tryT } from './index';
import { authErrors } from './messages/errors/auth';
import { commonErrors } from './messages/errors/common';
import { contentErrors } from './messages/errors/content';
import { liveErrors } from './messages/errors/live';
import { mediaErrors } from './messages/errors/media';
import { platformErrors } from './messages/errors/platform';

const placeholders = (text: string) =>
  [...text.matchAll(PLACEHOLDER)].map((m) => m[1]).sort();

describe('message catalogue', () => {
  const keys = Object.keys(MESSAGES);

  it('has at least the framework keys', () => {
    expect(keys).toEqual(
      expect.arrayContaining(['errors.INTERNAL', 'errors.VALIDATION']),
    );
  });

  it.each(keys)('%s has every locale', (key) => {
    const entry = MESSAGES[key as keyof typeof MESSAGES];
    for (const locale of SUPPORTED_LOCALES) {
      expect(typeof entry[locale]).toBe('string');
      expect(entry[locale].trim().length).toBeGreaterThan(0);
    }
  });

  it.each(keys)('%s uses the same placeholders in every locale', (key) => {
    const entry = MESSAGES[key as keyof typeof MESSAGES];
    const reference = placeholders(entry.en);
    for (const locale of SUPPORTED_LOCALES) {
      expect(placeholders(entry[locale])).toEqual(reference);
    }
  });

  it('Arabic entries contain Arabic script and English entries do not', () => {
    for (const key of keys) {
      const entry = MESSAGES[key as keyof typeof MESSAGES];
      expect(entry['ar-EG']).toMatch(/[؀-ۿ]/);
      expect(entry.ar).toMatch(/[؀-ۿ]/);
      expect(entry.en).not.toMatch(/[؀-ۿ]/);
    }
  });
});

describe('t', () => {
  it('interpolates and normalizes the locale', () => {
    expect(t('en', 'errors.ROOM_SIZE_PLAN', { max: 8 })).toBe(
      'Rooms are limited to 8 players on your plan.',
    );
    expect(t('ar-SA', 'errors.NOT_HOST')).toBe(t('ar', 'errors.NOT_HOST'));
    expect(t('xx', 'errors.NOT_HOST')).toBe(t('ar-EG', 'errors.NOT_HOST'));
  });

  it('returns the key for an unknown key and undefined from tryT', () => {
    expect(t('en', 'nope' as never)).toBe('nope');
    expect(tryT('en', 'nope')).toBeUndefined();
    expect(tryT('en', 'errors.NOT_HOST')).toBe('Host only.');
  });

  it('falls back across locales when a text is missing', () => {
    const { t: tt } = createTranslator({
      'x.only_en': { en: 'E' } as never,
      'x.only_ar': { ar: 'ع' } as never,
    });
    expect(tt('ar-EG', 'x.only_en')).toBe('E');
    expect(tt('en', 'x.only_ar')).toBe('ع');
  });

  it('leaves missing vars empty', () => {
    expect(t('en', 'errors.ROOM_SIZE_PLAN')).toBe(
      'Rooms are limited to  players on your plan.',
    );
  });
});

describe('error catalogue files', () => {
  it('never define the same code twice', () => {
    const groups: Record<string, Record<string, unknown>> = {
      common: commonErrors,
      auth: authErrors,
      content: contentErrors,
      live: liveErrors,
      media: mediaErrors,
      platform: platformErrors,
    };
    const seen = new Map<string, string>();
    const duplicates: string[] = [];
    for (const [name, messages] of Object.entries(groups)) {
      for (const code of Object.keys(messages)) {
        const owner = seen.get(code);
        if (owner) duplicates.push(`${code} in ${owner} and ${name}`);
        else seen.set(code, name);
      }
    }
    expect(duplicates).toEqual([]);
  });
});
