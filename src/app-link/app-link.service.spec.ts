import { AppLinkService } from './app-link.service';

const make = (env: Record<string, string> = {}) =>
  new AppLinkService({ get: (key: string) => env[key] } as never);

describe('AppLinkService', () => {
  describe('apple-app-site-association', () => {
    it('is absent until the team and bundle ids are set', () => {
      expect(make().appleAssociation()).toBeNull();
      expect(
        make({ APPLE_BUNDLE_ID: 'app.lamma.lamma' }).appleAssociation(),
      ).toBeNull();
      expect(make({ APPLE_TEAM_ID: 'TEAM' }).appleAssociation()).toBeNull();
    });

    it('claims the room and friend links for every bundle id', () => {
      const body = make({
        APPLE_TEAM_ID: 'TEAM',
        APPLE_BUNDLE_ID: 'app.lamma.lamma, app.lamma.partner',
      }).appleAssociation();
      expect(body).toEqual({
        applinks: {
          details: [
            {
              appIDs: ['TEAM.app.lamma.lamma', 'TEAM.app.lamma.partner'],
              components: [{ '/': '/r/*' }, { '/': '/f/*' }],
            },
          ],
        },
      });
    });
  });

  describe('assetlinks.json', () => {
    it('is absent until the package and a fingerprint are set', () => {
      expect(make().androidAssociation()).toBeNull();
      expect(
        make({ ANDROID_PACKAGE_NAME: 'app.lamma.lamma' }).androidAssociation(),
      ).toBeNull();
    });

    it('lists the package with its signing fingerprints', () => {
      expect(
        make({
          ANDROID_PACKAGE_NAME: 'app.lamma.lamma',
          ANDROID_CERT_SHA256: 'AA:BB, CC:DD',
        }).androidAssociation(),
      ).toEqual([
        {
          relation: ['delegate_permission/common.handle_all_urls'],
          target: {
            namespace: 'android_app',
            package_name: 'app.lamma.lamma',
            sha256_cert_fingerprints: ['AA:BB', 'CC:DD'],
          },
        },
      ]);
    });
  });

  describe('landing page', () => {
    it('opens the room in the app, keeping the invite', () => {
      const html = make().landingPage('r', 'Ab_c-9', 'inv123', 'ar-EG')!;
      expect(html).toContain('href="lamma://r/Ab_c-9?i=inv123"');
      expect(html).toContain('dir="rtl"');
      expect(html).toContain('افتح في لمّة');
    });

    it('opens a friend link and reads left to right in English', () => {
      const html = make().landingPage('f', 'XYZ', undefined, 'en')!;
      expect(html).toContain('href="lamma://f/XYZ"');
      expect(html).toContain('dir="ltr"');
      expect(html).toContain('Open in Lamma');
    });

    it('uses the configured scheme and offers the stores that exist', () => {
      const html = make({
        APP_LINK_SCHEME: 'lammadev',
        APP_STORE_URL: 'https://apps.apple.com/app/id1?a=1&b=2',
      }).landingPage('r', 'ROOM', undefined, 'en')!;
      expect(html).toContain('href="lammadev://r/ROOM"');
      expect(html).toContain(
        'href="https://apps.apple.com/app/id1?a=1&amp;b=2"',
      );
      expect(html).not.toContain('Google Play');
    });

    it('shows no store links when none are configured', () => {
      expect(make().landingPage('r', 'ROOM', undefined, 'en')).not.toContain(
        'App Store',
      );
    });

    it.each(['<script>', 'a b', 'a/b', '', 'x'.repeat(65), '"onload="'])(
      'refuses the code %p',
      (code) => {
        expect(make().landingPage('r', code, undefined, 'en')).toBeNull();
      },
    );

    it('drops an invite that is not a code', () => {
      const html = make().landingPage('r', 'ROOM', '"><script>', 'en')!;
      expect(html).toContain('href="lamma://r/ROOM"');
      expect(html).not.toContain('<script>');
    });
  });
});
