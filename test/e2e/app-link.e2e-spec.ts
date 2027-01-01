import { ConfigService } from '@nestjs/config';
import { createTestApp, TestApp } from '../kit/app';
import { Actor, client, signUp } from '../kit/actors';
import { AppLinkService } from '../../src/app-link/app-link.service';
import { PrismaService } from '../../src/prisma/prisma.service';

// Served at the root of the host, outside `/api`, so none of these is an API route.
export const COVERS: string[] = [];

const LINK_ENV: Record<string, string> = {
  APPLE_TEAM_ID: 'TEAM123456',
  APPLE_BUNDLE_ID: 'app.lamma.lamma',
  ANDROID_PACKAGE_NAME: 'app.lamma.lammah',
  ANDROID_CERT_SHA256: 'AA:BB:CC',
  APP_STORE_URL: 'https://apps.apple.com/app/id0000000042',
  APP_LINK_BASE: 'https://link.lamma.test',
};

describe('app links (e2e)', () => {
  let t: TestApp;
  let host: Actor;

  beforeAll(async () => {
    t = await createTestApp({
      overrides: (builder) =>
        builder.overrideProvider(AppLinkService).useFactory({
          factory: (config: ConfigService, prisma: PrismaService) =>
            new AppLinkService(
              {
                get: (key: string) => LINK_ENV[key] ?? config.get(key),
              } as never,
              prisma,
            ),
          inject: [ConfigService, PrismaService],
        }),
    });
    host = await signUp(t, { name: 'Salma' });
  });
  afterAll(() => t.close());

  async function room(title?: string) {
    const res = await client(t, host).post('/rooms', {
      lang: 'ar-EG',
      ...(title && { title }),
    });
    expect(res.status).toBe(201);
    const invite = await client(t, host).post(
      `/rooms/${res.body.room.id}/invites`,
      {},
    );
    expect(invite.status).toBe(201);
    return {
      id: res.body.room.id as string,
      code: res.body.room.code as string,
      invite: invite.body.code as string,
    };
  }

  it('serves the Apple association file as JSON at the root', async () => {
    const res = await t.http.get('/.well-known/apple-app-site-association');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.body.applinks.details).toEqual([
      {
        appIDs: ['TEAM123456.app.lamma.lamma'],
        components: [{ '/': '/r/*' }, { '/': '/f/*' }, { '/': '/d/*' }],
      },
    ]);
  });

  it('serves the Android asset links at the root', async () => {
    const res = await t.http.get('/.well-known/assetlinks.json');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.body[0].target).toEqual({
      namespace: 'android_app',
      package_name: 'app.lamma.lammah',
      sha256_cert_fingerprints: ['AA:BB:CC'],
    });
  });

  it('a room link names who invited, keeps the code and hands the invite to the app', async () => {
    const r = await room('Thursday night');
    const res = await t.http
      .get(`/r/${r.code}?i=${r.invite}`)
      .set('Accept-Language', 'ar-EG');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    expect(res.text).toContain(`href="lamma://r/${r.code}?i=${r.invite}"`);
    // Chrome on Android gets an intent naming the package instead.
    expect(res.text).toContain(
      `data-android="intent://r/${r.code}?i=${r.invite}#Intent;scheme=lamma;package=app.lamma.lammah;`,
    );
    expect(res.text).toContain('dir="rtl"');
    expect(res.text).toContain('Salma عزمك على لمّة');
    expect(res.text).toContain('الروم: Thursday night');
    expect(res.text).toContain(`<output>${r.code}</output>`);
    expect(res.text).toContain(LINK_ENV.APP_STORE_URL);
    expect(res.text).toContain('content="app-id=0000000042, app-argument=');
    expect(res.text).toContain('<meta property="og:title"');
  });

  it('reads fusha for a Gulf browser and English for others', async () => {
    const r = await room();
    const msa = await t.http
      .get(`/r/${r.code}?i=${r.invite}`)
      .set('Accept-Language', 'ar-SA,ar;q=0.9');
    expect(msa.text).toContain('Salma يدعوك إلى لمّة');
    const en = await t.http
      .get(`/r/${r.code}?i=${r.invite}`)
      .set('Accept-Language', 'de-DE');
    expect(en.text).toContain('Salma invited you to a Lamma room');
    expect(en.text).toContain('dir="ltr"');
  });

  it('a made-up or closed room says the invite has ended, with the store still there', async () => {
    const made = await t.http.get('/r/ZZZZZZ').set('Accept-Language', 'en');
    expect(made.status).toBe(404);
    expect(made.headers['content-type']).toMatch(/^text\/html/);
    expect(made.text).toContain('This invite has ended');
    expect(made.text).toContain(LINK_ENV.APP_STORE_URL);

    const r = await room();
    await t.prisma.room.update({
      where: { id: r.id },
      data: { status: 'CLOSED', closedAt: new Date() },
    });
    const closed = await t.http
      .get(`/r/${r.code}?i=${r.invite}`)
      .set('Accept-Language', 'en');
    expect(closed.status).toBe(404);
    expect(closed.text).toContain('This invite has ended');
  });

  it('a friend link names the friend, and an unknown one has ended', async () => {
    const link = await client(t, host).post('/social/invite-link');
    expect(link.status).toBe(201);
    const res = await t.http
      .get(`/f/${link.body.code}`)
      .set('Accept-Language', 'en');
    expect(res.status).toBe(200);
    expect(res.text).toContain(`href="lamma://f/${link.body.code}"`);
    expect(res.text).toContain('Salma wants to add you on Lamma');

    const gone = await t.http.get('/f/NOPE00').set('Accept-Language', 'en');
    expect(gone.status).toBe(404);
    expect(gone.text).toContain('This link has expired');
  });

  it.each(['/r/ab.cd', '/r/' + encodeURIComponent('<script>x</script>')])(
    '%s is an HTML bad-link page that echoes nothing',
    async (path) => {
      const res = await t.http.get(path).set('Accept-Language', 'en');
      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toMatch(/^text\/html/);
      expect(res.text).toContain('This link is not valid');
      expect(res.text).not.toContain('ab.cd');
      expect(res.text).not.toContain('<script>x');
    },
  );

  it('a hosted checkout returns to a page that leads back into the app', async () => {
    const res = await t.http
      .get('/billing/return?success=true&pending=false&id=42&hmac=abc')
      .set('Accept-Language', 'ar-EG');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    expect(res.headers['cache-control']).toBe('no-store');
    // Not Paymob's signature, so the page promises nothing.
    expect(res.text).toContain('<h1>ارجع للمّة</h1>');
    expect(res.text).toContain('href="lamma://plans"');
    expect((await t.http.get('/api/billing/return')).status).toBe(404);
  });

  it('the root of the host is the landing page, in the language asked for', async () => {
    const res = await t.http.get('/').set('Accept-Language', 'en');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    expect(res.headers.vary).toContain('Accept-Language');
    expect(res.text).toContain('<title>Lamma: Trivia with Friends</title>');
    expect(res.text).toContain(`href="${LINK_ENV.APP_STORE_URL}"`);
    expect(res.text).toContain('data-soon="Google Play"');

    const arabic = await t.http.get('/?lang=ar').set('Accept-Language', 'en');
    expect(arabic.text).toContain('dir="rtl"');
  });

  it('its files are served under /site, kept for good when named by hash', async () => {
    const page = await t.http.get('/');
    const css = /href="(\/site\/landing\.css\?v=[0-9a-f]+)"/.exec(
      page.text,
    )![1];
    const hashed = await t.http.get(css);
    expect(hashed.status).toBe(200);
    expect(hashed.headers['content-type']).toMatch(/^text\/css/);
    expect(hashed.headers['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    );

    const bare = await t.http.get('/site/landing.js');
    expect(bare.status).toBe(200);
    expect(bare.headers['cache-control']).toBe('public, max-age=86400');
    expect((await t.http.get('/site/img/og.jpg')).headers['content-type']).toBe(
      'image/jpeg',
    );

    expect((await t.http.get('/site/nope.css')).status).toBe(404);
    expect((await t.http.get('/site/')).status).toBe(404);
    expect((await t.http.get('/api/site/landing.js')).status).toBe(404);
  });

  // A mail app asks for these from an origin of its own; helmet's default would have it drop them.
  it('the pictures and fonts of an email load from any origin, the page keeps its own', async () => {
    const banner = await t.http.get('/site/mail/nour-wow.gif');
    expect(banner.status).toBe(200);
    expect(banner.headers['content-type']).toBe('image/gif');
    expect(banner.headers['cross-origin-resource-policy']).toBe('cross-origin');

    const font = await t.http.get(
      '/site/fonts/readex-pro-arabic-wght-normal.woff2',
    );
    expect(font.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(font.headers['access-control-allow-origin']).toBe('*');

    const script = await t.http.get('/site/landing.js');
    expect(script.headers['cross-origin-resource-policy']).toBe('same-origin');
  });

  it('the same paths do not exist under /api', async () => {
    expect((await t.http.get('/api/r/AbC123')).status).toBe(404);
    expect(
      (await t.http.get('/api/.well-known/apple-app-site-association')).status,
    ).toBe(404);
  });

  it('the API itself still answers under /api, and its errors are JSON', async () => {
    expect((await t.http.get('/api/health')).status).toBe(200);
    expect((await t.http.get('/api')).body).toMatchObject({
      name: 'lamma-api',
    });
    const missing = await t.http.get('/api/nope');
    expect(missing.status).toBe(404);
    expect(missing.headers['content-type']).toMatch(/^application\/json/);
  });
});
