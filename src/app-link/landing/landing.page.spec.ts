import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { loadCatalog } from '../../catalog/catalog';
import type { PageEnv } from '../app-link.pages';
import {
  SITE_DIR,
  SITE_PREFIX,
  siteAssets,
  siteCacheControl,
} from './landing.assets';
import { LANDING, LandingCopy, QUESTIONS_FLOOR } from './landing.copy';
import { landingPage } from './landing.page';

const NONE: PageEnv = { stores: [] };
const page = (locale: 'ar-EG' | 'ar' | 'en' = 'ar-EG', env: PageEnv = NONE) =>
  landingPage(locale, env, siteAssets());

/** Every `/site/…` path the markup asks for, without its `?v=`. */
const sitePaths = (html: string) => [
  ...new Set(
    [...html.matchAll(/\/site\/([^"'?)\s]+)/g)].map((match) => match[1]),
  ),
];

describe('landing page', () => {
  it('is Egyptian Arabic, right to left, for both Arabic locales', () => {
    for (const locale of ['ar-EG', 'ar'] as const) {
      const html = page(locale);
      expect(html).toContain(`<html lang="${locale}" dir="rtl">`);
      expect(html).toContain('<title>لمّة: لعبة أسئلة مع صحابك</title>');
      expect(html).toContain('لِمّ صحابك،');
      expect(html).toContain('href="/?lang=en"');
      expect(html).toContain('baloo-bhaijaan-2-arabic-wght-normal.woff2');
    }
  });

  it('is English, left to right, for anyone else', () => {
    const html = page('en');
    expect(html).toContain('<html lang="en" dir="ltr">');
    expect(html).toContain('<title>Lamma: Trivia with Friends</title>');
    expect(html).toContain('Gather your friends.');
    expect(html).toContain('href="/?lang=ar"');
    expect(html).toContain('href="/privacy?lang=en"');
    expect(html).toContain('baloo-bhaijaan-2-latin-wght-normal.woff2');
  });

  it('can be found by search engines and links the three legal pages', () => {
    const html = page();
    expect(html).not.toContain('noindex');
    expect(html).toContain('<a href="/privacy">سياسة الخصوصية</a>');
    expect(html).toContain('<a href="/terms">شروط الاستخدام</a>');
    expect(html).toContain('<a href="/support">المساعدة والدعم</a>');
  });

  describe('store buttons', () => {
    it('are placeholders that say so until a store link is set', () => {
      const html = page('en');
      expect(html.match(/class="store is-soon"/g)).toHaveLength(4);
      expect(html).toContain('data-soon="App Store"');
      expect(html).toContain('data-soon="Google Play"');
      expect(html).toContain('Soon on');
      expect(html).toContain(LANDING.en.store.soonNote);
      expect(html).not.toContain('apple-itunes-app');
    });

    it('turn into the links one by one', () => {
      const html = page('en', {
        stores: [
          { kind: 'app_store', href: 'https://apps.apple.com/app/id42' },
        ],
        appStoreId: '42',
      });
      expect(html).toContain(
        '<a class="store" href="https://apps.apple.com/app/id42" rel="noopener">',
      );
      expect(html).toContain('Download on the');
      expect(html).not.toContain('data-soon="App Store"');
      expect(html).toContain('data-soon="Google Play"');
      expect(html).toContain(LANDING.en.store.soonNote);
      expect(html).toContain('content="app-id=42"');
    });

    it('drop every placeholder once both are set, and name TestFlight as it is', () => {
      const html = page('en', {
        stores: [
          { kind: 'testflight', href: 'https://testflight.apple.com/join/x' },
          { kind: 'play', href: 'https://play.google.com/store/apps/x' },
        ],
      });
      expect(html).not.toContain('is-soon');
      expect(html).not.toContain(LANDING.en.store.soonNote);
      expect(html).toContain('Try it on');
      expect(html).toContain('<b>TestFlight</b>');
      expect(html).toContain('Get it on');
    });

    it('escape a store link', () => {
      const html = page('en', {
        stores: [{ kind: 'play', href: 'https://x.test/?a=1&b="2"' }],
      });
      expect(html).toContain('href="https://x.test/?a=1&amp;b=&quot;2&quot;"');
    });
  });

  it('names its own address for search engines and link previews', () => {
    const html = page('en', { stores: [], linkBase: 'https://lamma.test' });
    expect(html).toContain(
      '<link rel="canonical" href="https://lamma.test/?lang=en">',
    );
    expect(html).toContain('hreflang="ar" href="https://lamma.test/?lang=ar"');
    expect(html).toContain(
      '<meta property="og:image" content="https://lamma.test/site/img/og.jpg">',
    );
    expect(page('en')).not.toContain('og:image');
  });

  it('hands the script its strings as JSON that cannot close the element', () => {
    const html = page();
    const raw =
      /<script type="application\/json" id="landing-data">(.*?)<\/script>/s.exec(
        html,
      )![1];
    expect(raw).not.toContain('<');
    const data = JSON.parse(raw) as { cats: Record<string, string> };
    expect(Object.keys(data.cats).sort()).toEqual(
      LANDING.ar.nour.moods.map((m) => m.mood).sort(),
    );
  });

  it.each(['ar-EG', 'en'] as const)(
    'asks only for files that exist under site/ (%s)',
    (locale) => {
      const html = page(locale, { stores: [], linkBase: 'https://lamma.test' });
      const paths = sitePaths(html);
      expect(paths.length).toBeGreaterThan(40);
      expect(paths.filter((p) => !existsSync(resolve(SITE_DIR, p)))).toEqual(
        [],
      );
    },
  );

  it('ships every file its stylesheet names', () => {
    const css = readFileSync(resolve(SITE_DIR, 'landing.css'), 'utf8');
    const urls = [...css.matchAll(/url\((fonts\/[^)]+)\)/g)].map((m) => m[1]);
    expect(urls).toHaveLength(4);
    expect(urls.filter((u) => !existsSync(resolve(SITE_DIR, u)))).toEqual([]);
  });
});

describe('landing copy', () => {
  /** The keys and list lengths of a copy, without its words. */
  const shape = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(shape)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value).map(([k, v]) => [k, shape(v)]),
          )
        : typeof value;

  it('says the same things in both languages', () => {
    expect(shape(LANDING.en)).toEqual(shape(LANDING.ar));
    const fixed = (c: LandingCopy) => ({
      screens: c.party.steps.map((s) => s.screen),
      chips: c.formats.chips.map((chip) => chip.emoji),
      tiles: c.topics.tiles.map((t) => [t.emoji, t.hue]),
      moods: c.nour.moods.map((m) => m.mood),
      answers: [c.demo.questions[0].answer, c.demo.questions[1].answer],
    });
    expect(fixed(LANDING.en)).toEqual(fixed(LANDING.ar));
  });

  it('takes the typed answer in either language', () => {
    for (const lang of ['ar', 'en'] as const) {
      const [, , typed] = LANDING[lang].demo.questions;
      expect(typed.accept).toEqual(
        expect.arrayContaining(['القاهرة', 'Cairo']),
      );
      expect(typed.accept).toContain(typed.shown);
    }
  });

  it('does not promise more questions than the catalogue holds', () => {
    const questions = loadCatalog(resolve(SITE_DIR, '..')).reduce(
      (sum, entry) => sum + entry.doc.items.length,
      0,
    );
    expect(questions).toBeGreaterThanOrEqual(QUESTIONS_FLOOR);
    expect(page('en')).toContain('More than 24,000 questions');
    expect(page()).toContain('أكتر من 24 ألف سؤال');
  });
});

describe('site assets', () => {
  it('names a file by its content, and leaves a missing one bare', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lamma-site-'));
    writeFileSync(join(dir, 'a.css'), 'body{}');
    const asset = siteAssets(dir);
    const first = asset('a.css');
    expect(first).toMatch(/^\/site\/a\.css\?v=[0-9a-f]{10}$/);
    expect(asset('nope.js')).toBe(`${SITE_PREFIX}nope.js`);

    writeFileSync(join(dir, 'a.css'), 'body{margin:0}');
    // One instance reads a file once; a new one sees the change.
    expect(asset('a.css')).toBe(first);
    expect(siteAssets(dir)('a.css')).not.toBe(first);
  });

  it('lets a browser keep a hashed file, and asks again for a bare one', () => {
    expect(siteCacheControl(true)).toBe('public, max-age=31536000, immutable');
    expect(siteCacheControl(false)).toBe('public, max-age=86400');
  });
});
