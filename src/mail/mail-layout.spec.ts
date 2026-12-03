import { existsSync } from 'fs';
import { resolve } from 'path';
import { SITE_DIR } from '../app-link/landing/landing.assets';
import {
  button,
  codeTiles,
  escapeAttr,
  escapeHtml,
  footer,
  MAIL_SCENES,
  MailContext,
  MailParts,
  notice,
  preheader,
  renderMail,
  steps,
} from './mail-layout';

const ctx: MailContext = {
  year: 2026,
  baseUrl: 'https://lamma.example',
  locale: 'en',
  asset: (path) => `https://lamma.example/site/${path}?v=abc`,
};

const mail: MailParts = {
  scene: 'wow',
  subject: 'Subject & <b>',
  preheader: 'Verify your email',
  quip: 'I opened the chest',
  title: 'Your code is here',
  body: '<p>Hello</p>',
};

/** What a mail app shows or reads out: the markup without its tags. */
const textOf = (html: string) => html.replace(/<[^>]+>/g, '');

describe('mail-layout', () => {
  describe('escapeHtml', () => {
    it('escapes the five HTML-significant characters', () => {
      expect(escapeHtml(`<a href="x">y & 'z'</a>`)).toBe(
        `&lt;a href=&quot;x&quot;&gt;y &amp; &#39;z&#39;&lt;/a&gt;`,
      );
    });
  });

  describe('escapeAttr', () => {
    it('escapes ampersands, quotes, and angle brackets', () => {
      expect(escapeAttr(`a&b"c<d>e`)).toBe(`a&amp;b&quot;c&lt;d&gt;e`);
    });
  });

  describe('preheader', () => {
    it('hides preheader text from visible rendering', () => {
      const html = preheader('Reset your password now');
      expect(html).toContain('display:none');
      expect(html).toContain('Reset your password now');
    });
  });

  describe('codeTiles', () => {
    const html = codeTiles('482913', 'Code', 'Hold to copy');
    const code = /<p dir="ltr" class="lm-code"[^>]*>(.*?)<\/p>/s.exec(html)!;

    it('draws one tile per character, left to right in every locale', () => {
      expect(code[1].match(/class="lm-tile/g)).toHaveLength(6);
    });

    it('keeps the code one piece: nothing but tags between the characters', () => {
      expect(textOf(code[1])).toBe('482913');
      expect(code[0]).toContain('user-select:all');
    });

    it('escapes what it is given', () => {
      expect(codeTiles('<&', 'Code', 'Hint')).toContain('&lt;</span>');
    });
  });

  describe('button', () => {
    it('is a link with the label, on the ledge of its tone', () => {
      const accent = button('https://x.co/?a=1&b=2', 'Open Lamma');
      expect(accent).toContain('href="https://x.co/?a=1&amp;b=2"');
      expect(accent).toContain('>Open Lamma</a>');
      expect(accent).toContain('border-bottom:5px solid #AD7720');
      expect(button('https://x.co', 'Back', 'brand')).toContain(
        'border-bottom:5px solid #0F5A52',
      );
    });
  });

  describe('notice', () => {
    it('holds a heading and a text', () => {
      const html = notice('Not you?', 'Change your password.');
      expect(html).toContain('Not you?');
      expect(html).toContain('Change your password.');
    });
  });

  describe('steps', () => {
    const rows = [
      { emoji: '🎯', text: 'One' },
      { emoji: '✍️', text: 'Two' },
    ];

    it('reads from the left in English and from the right in Arabic', () => {
      expect(steps('en', rows)).toContain('text-align:left');
      const arabic = steps('ar-EG', rows);
      expect(arabic).toContain('dir="rtl"');
      expect(arabic).toContain('text-align:right');
    });

    it('draws every row', () => {
      expect(steps('en', rows).match(/<tr>/g)).toHaveLength(2);
    });
  });

  describe('footer', () => {
    it('carries the year and the three legal pages of the link host', () => {
      const html = footer(ctx);
      expect(html).toContain('© 2026 Lamma');
      for (const page of ['privacy', 'terms', 'support']) {
        expect(html).toContain(`href="https://lamma.example/${page}?lang=en"`);
      }
      expect(html).not.toContain('undefined');
    });

    it('links the Arabic pages for an Arabic reader', () => {
      const html = footer({ ...ctx, locale: 'ar-EG' });
      expect(html).toContain('href="https://lamma.example/privacy"');
      expect(html).toContain('سياسة الخصوصية');
    });
  });

  describe('renderMail', () => {
    const html = renderMail(ctx, mail);

    it('is a whole document with every part of the mail', () => {
      expect(html).toMatch(/^<!DOCTYPE html>/);
      expect(html).toContain('<title>Subject &amp; &lt;b&gt;</title>');
      expect(html).toContain('Verify your email');
      expect(html).toContain('I opened the chest');
      expect(html).toContain('Your code is here');
      expect(html).toContain('<p>Hello</p>');
      expect(html).toContain('© 2026 Lamma');
    });

    it("opens with the scene's banner and the mark, from the link host", () => {
      expect(html).toContain(
        'src="https://lamma.example/site/mail/nour-wow.gif?v=abc"',
      );
      expect(html).toContain(
        'src="https://lamma.example/site/mail/mark.png?v=abc"',
      );
      expect(html).toContain('alt="Nour from Lamma"');
    });

    it('renders left-to-right English with the English footer', () => {
      expect(html).toContain('<html lang="en" dir="ltr">');
      expect(html).toContain('Made with');
      expect(html).toContain('>Lamma</span>');
    });

    it('renders right-to-left Arabic with the Arabic footer', () => {
      const arabic = renderMail({ ...ctx, locale: 'ar-EG' }, mail);
      expect(arabic).toContain('<html lang="ar-EG" dir="rtl">');
      expect(arabic).toContain('<body dir="rtl"');
      expect(arabic).toContain('فريق لمّة');
      expect(arabic).toContain('© 2026 لمّة');
    });

    // Gmail drops a <style> it cannot parse whole, and reads none at all for some
    // accounts: the dark theme must not share a block with fonts and keyframes.
    it('keeps what Gmail reads apart from the fonts and the motion', () => {
      const [adapt, motion] = [...html.matchAll(/<style>(.*?)<\/style>/gs)].map(
        (m) => m[1],
      );
      expect(adapt).toContain('prefers-color-scheme:dark');
      expect(adapt).not.toMatch(/@font-face|@keyframes/);
      expect(motion).toContain('@font-face');
      expect(motion).toContain('@keyframes');
      expect(motion).toContain('prefers-reduced-motion:reduce');
    });

    // An app that plays no animation leaves an element where its inline style puts it.
    it('hides nothing inline but the preheader', () => {
      const shown = html.replace(preheader(mail.preheader), '');
      expect(shown).not.toBe(html);
      const hidden = [...shown.matchAll(/style="([^"]*)"/g)]
        .map((m) => m[1])
        .filter((style) =>
          /opacity:0|visibility:hidden|display:none/.test(style),
        );
      expect(hidden).toEqual([]);
    });

    it('stays far under the size at which Gmail clips a message', () => {
      expect(Buffer.byteLength(html)).toBeLessThan(40_000);
    });
  });

  it.each(MAIL_SCENES)('has a banner for %s in site/mail', (scene) => {
    expect(existsSync(resolve(SITE_DIR, 'mail', `nour-${scene}.gif`))).toBe(
      true,
    );
  });

  it('has the mark as a PNG in site/mail', () => {
    expect(existsSync(resolve(SITE_DIR, 'mail/mark.png'))).toBe(true);
  });
});
