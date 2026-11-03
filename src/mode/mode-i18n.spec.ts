import { SUPPORTED_LOCALES, hasMessage, t } from '../i18n';
import { localizeMode } from './mode-i18n';
import { OFFICIAL_MODES } from './mode-rules';

const ARABIC = /[؀-ۿ]/;

describe('localizeMode', () => {
  const official = (slug: string | null) => ({
    id: 'm1',
    slug,
    isOfficial: true,
    name: 'Classic',
    description: 'English text',
  });

  it('has a name and description for every official mode', () => {
    for (const m of OFFICIAL_MODES) {
      expect(hasMessage(`modes.${m.slug}.name`)).toBe(true);
      expect(hasMessage(`modes.${m.slug}.description`)).toBe(true);
    }
  });

  it.each(OFFICIAL_MODES.map((m) => m.slug))(
    'localizes %s in every locale and keeps other fields',
    (slug) => {
      const mode = { ...official(slug), extra: 42 };
      for (const locale of SUPPORTED_LOCALES) {
        const out = localizeMode(mode, locale);
        expect(out.name).toBe(t(locale, `modes.${slug}.name` as never));
        expect(out.description).toBe(
          t(locale, `modes.${slug}.description` as never),
        );
        expect(out.extra).toBe(42);
        expect(out.id).toBe('m1');
        if (locale === 'en') expect(out.name).not.toMatch(ARABIC);
        else expect(out.name).toMatch(ARABIC);
      }
      expect(mode.name).toBe('Classic');
    },
  );

  it('falls back to the default locale for an unknown one', () => {
    expect(localizeMode(official('classic'), 'xx').name).toBe(
      t('ar-EG', 'modes.classic.name'),
    );
  });

  it('returns user modes, slugless and unknown official modes unchanged', () => {
    const user = {
      slug: 'classic',
      isOfficial: false,
      name: 'Mine',
      description: null,
    };
    expect(localizeMode(user, 'ar')).toBe(user);
    const noSlug = official(null);
    expect(localizeMode(noSlug, 'ar')).toBe(noSlug);
    const unknown = official('not-a-mode');
    expect(localizeMode(unknown, 'ar')).toBe(unknown);
  });
});
