import { resolve } from 'path';
import { SITE_DIR, siteAssets, siteHeaders } from './landing.assets';

const headersOf = (path: string, versioned = false) => {
  const headers: Record<string, string> = {};
  siteHeaders(
    { setHeader: (name, value) => (headers[name] = value) },
    resolve(SITE_DIR, path),
    versioned,
  );
  return headers;
};

describe('siteHeaders', () => {
  it('keeps a file named by its hash for good, another for a day', () => {
    expect(headersOf('landing.css', true)['Cache-Control']).toBe(
      'public, max-age=31536000, immutable',
    );
    expect(headersOf('landing.css')['Cache-Control']).toBe(
      'public, max-age=86400',
    );
  });

  // A mail app loads these from an origin of its own.
  it.each([
    'mail/nour-wow.gif',
    'mail/mark.png',
    'fonts/readex-pro-latin-wght-normal.woff2',
  ])('opens %s to every origin', (path) => {
    expect(headersOf(path)).toMatchObject({
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Access-Control-Allow-Origin': '*',
    });
  });

  it.each(['landing.css', 'img/og.jpg', 'cat/idle.json', 'mailer.js'])(
    'leaves %s to the page that owns it',
    (path) => {
      const headers = headersOf(path);
      expect(headers).not.toHaveProperty('Cross-Origin-Resource-Policy');
      expect(headers).not.toHaveProperty('Access-Control-Allow-Origin');
    },
  );
});

describe('siteAssets', () => {
  it('names a file by a hash of what it holds, and a missing one plainly', () => {
    const asset = siteAssets();
    expect(asset('mail/mark.png')).toMatch(
      /^\/site\/mail\/mark\.png\?v=[0-9a-f]{10}$/,
    );
    expect(asset('mail/mark.png')).toBe(asset('mail/mark.png'));
    expect(asset('nope.png')).toBe('/site/nope.png');
  });
});
