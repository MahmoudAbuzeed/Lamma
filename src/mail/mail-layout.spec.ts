import {
  baseLayout,
  btn,
  companyHeader,
  EmailTheme,
  escapeAttr,
  escapeHtml,
  footer,
  preheader,
} from './mail-layout';

const ctx = {
  year: 2026,
  frontendUrl: 'https://example.com',
  locale: 'en' as const,
};

const theme: EmailTheme = {
  gradient: 'linear-gradient(135deg,#6366f1,#a855f7)',
  emoji: '✨',
  title: 'Test Email',
  btnColor: '#6366f1',
  btnHover: '#4f46e5',
  accentColor: '#a855f7',
};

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

  describe('footer', () => {
    it('renders the year and frontend url from context', () => {
      const html = footer(ctx);
      expect(html).toContain('2026');
      expect(html).toContain('https://example.com');
    });

    it('does not interpolate undefined when called repeatedly', () => {
      expect(footer(ctx)).not.toContain('undefined');
    });
  });

  describe('btn', () => {
    it('builds a centered anchor with the given label and color', () => {
      const html = btn('https://x.co', 'Verify', '#6366f1', '#4f46e5');
      expect(html).toContain('href="https://x.co"');
      expect(html).toContain('>Verify<');
      expect(html).toContain('background:#6366f1');
    });
  });

  describe('baseLayout', () => {
    it('embeds theme, preheader, body, and footer', () => {
      const html = baseLayout(ctx, theme, 'Verify your email', '<p>Hello</p>');
      expect(html).toContain('<!DOCTYPE html>');
      expect(html).toContain('Verify your email');
      expect(html).toContain('Test Email');
      expect(html).toContain('<p>Hello</p>');
      expect(html).toContain('2026');
      expect(html).toContain(theme.gradient);
    });

    it('renders left-to-right English with the English footer', () => {
      const html = baseLayout(ctx, theme, 'p', '<p>Hello</p>');
      expect(html).toContain('<html lang="en" dir="ltr">');
      expect(html).toContain('Made with');
      expect(html).not.toContain('architecto');
    });

    it('renders right-to-left Arabic with the Arabic footer', () => {
      const html = baseLayout(
        { ...ctx, locale: 'ar-EG' },
        theme,
        'p',
        '<p>مرحبا</p>',
      );
      expect(html).toContain('<html lang="ar-EG" dir="rtl">');
      expect(html).toContain('text-align:right');
      expect(html).toContain('فريق لمّة');
      expect(html).toContain('© 2026 لمّة');
    });
  });

  describe('companyHeader', () => {
    it('returns empty string when neither name nor logo provided', () => {
      expect(companyName(null, null)).toBe('');
    });

    it('renders the company name when only name is provided', () => {
      const html = companyHeader('Acme Corp', null);
      expect(html).toContain('Acme Corp');
      expect(html).not.toContain('<img');
    });

    it('renders an image tag when a valid http(s) logo url is provided', () => {
      const html = companyHeader('Acme', 'https://cdn.example.com/logo.png');
      expect(html).toContain('<img');
      expect(html).toContain('https://cdn.example.com/logo.png');
    });

    it('rejects non-http(s) logo urls (no img tag emitted)', () => {
      const html = companyHeader('Acme', 'javascript:alert(1)');
      expect(html).not.toContain('<img');
      expect(html).toContain('Acme');
    });

    it('escapes special characters in company name', () => {
      const html = companyHeader(`<script>alert(1)</script>`, null);
      expect(html).not.toContain('<script>');
      expect(html).toContain('&lt;script&gt;');
    });
  });
});

// helper for the empty-args case so test reads cleanly
function companyName(
  ...args: Parameters<typeof companyHeader>
): ReturnType<typeof companyHeader> {
  return companyHeader(...args);
}
