import { createTestApp, TestApp } from '../kit/app';
import { AppLinkService } from '../../src/app-link/app-link.service';

// Served at the root of the host, outside `/api`, so none of these is an API route.
export const COVERS: string[] = [];

const LINK_ENV = {
  APPLE_TEAM_ID: 'TEAM123456',
  APPLE_BUNDLE_ID: 'app.lamma.lamma',
  ANDROID_PACKAGE_NAME: 'app.lamma.lamma',
  ANDROID_CERT_SHA256: 'AA:BB:CC',
  APP_STORE_URL: 'https://apps.apple.com/app/id0000000000',
};

describe('app links (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({
      overrides: (builder) =>
        builder.overrideProvider(AppLinkService).useValue(
          new AppLinkService({
            get: (key: keyof typeof LINK_ENV) => LINK_ENV[key],
          } as never),
        ),
    });
  });
  afterAll(() => t.close());

  it('serves the Apple association file as JSON at the root', async () => {
    const res = await t.http.get('/.well-known/apple-app-site-association');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.body.applinks.details).toEqual([
      {
        appIDs: ['TEAM123456.app.lamma.lamma'],
        components: [{ '/': '/r/*' }, { '/': '/f/*' }],
      },
    ]);
  });

  it('serves the Android asset links at the root', async () => {
    const res = await t.http.get('/.well-known/assetlinks.json');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.body[0].target).toEqual({
      namespace: 'android_app',
      package_name: 'app.lamma.lamma',
      sha256_cert_fingerprints: ['AA:BB:CC'],
    });
  });

  it('a room link opens a page that hands the invite to the app', async () => {
    const res = await t.http.get('/r/AbC123?i=inv_9');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    expect(res.text).toContain('href="lamma://r/AbC123?i=inv_9"');
    expect(res.text).toContain('dir="rtl"');
    expect(res.text).toContain(LINK_ENV.APP_STORE_URL);
  });

  it('a friend link follows the browser language', async () => {
    const res = await t.http.get('/f/XyZ').set('Accept-Language', 'en');
    expect(res.status).toBe(200);
    expect(res.text).toContain('href="lamma://f/XyZ"');
    expect(res.text).toContain('dir="ltr"');
  });

  it('a link that cannot be a code is 404', async () => {
    const res = await t.http.get('/r/' + encodeURIComponent('<script>'));
    expect(res.status).toBe(404);
  });

  it('the same paths do not exist under /api', async () => {
    expect((await t.http.get('/api/r/AbC123')).status).toBe(404);
    expect(
      (await t.http.get('/api/.well-known/apple-app-site-association')).status,
    ).toBe(404);
  });

  it('the API itself still answers under /api', async () => {
    expect((await t.http.get('/api/health')).status).toBe(200);
  });
});
