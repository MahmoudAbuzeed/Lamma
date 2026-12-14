import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { makePrisma } from '../../test/kit/mocks';
import { PrismaService } from '../prisma/prisma.service';
import { APP_LINK_ROUTES, AppLinkController } from './app-link.controller';
import { LAMMA_SUPPORT_EMAIL } from './app-link.legal';
import { AppLinkService } from './app-link.service';

describe('AppLinkController legal pages', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AppLinkController],
      providers: [
        AppLinkService,
        { provide: ConfigService, useValue: { get: () => undefined } },
        { provide: PrismaService, useValue: makePrisma() },
      ],
    }).compile();
    app = module.createNestApplication();
    // As `configureApp` mounts them: at the host's root, outside `/api`.
    app.setGlobalPrefix('api', { exclude: APP_LINK_ROUTES });
    await app.init();
  });
  afterAll(() => app.close());

  it.each([
    ['/privacy', 'سياسة الخصوصية', 'Privacy policy'],
    ['/terms', 'شروط الاستخدام', 'Terms of use'],
    ['/support', 'المساعدة والدعم', 'Help and support'],
  ])(
    '%s answers 200 HTML in Arabic and English',
    async (path, arTitle, enTitle) => {
      const ar = await request(app.getHttpServer()).get(path);
      expect(ar.status).toBe(200);
      expect(ar.headers['content-type']).toMatch(/^text\/html; charset=utf-8/);
      expect(ar.headers['cache-control']).toBe('public, max-age=300');
      expect(ar.headers['vary']).toMatch(/Accept-Language/);
      expect(ar.text).toContain('dir="rtl"');
      expect(ar.text).toContain(`<h1>${arTitle}</h1>`);
      expect(ar.text).toContain(LAMMA_SUPPORT_EMAIL);

      const en = await request(app.getHttpServer()).get(`${path}?lang=en`);
      expect(en.status).toBe(200);
      expect(en.text).toContain('dir="ltr"');
      expect(en.text).toContain(`<h1>${enTitle}</h1>`);
      expect(en.text).toContain(LAMMA_SUPPORT_EMAIL);

      const browser = await request(app.getHttpServer())
        .get(path)
        .set('Accept-Language', 'en-GB,en;q=0.9');
      expect(browser.text).toContain(`<h1>${enTitle}</h1>`);

      expect(
        (await request(app.getHttpServer()).get(`/api${path}`)).status,
      ).toBe(404);
    },
  );

  it('/billing/return answers a page that is never kept, outside /api', async () => {
    const res = await request(app.getHttpServer())
      .get('/billing/return?success=true&id=7&hmac=abc')
      .set('Accept-Language', 'en');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html; charset=utf-8/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.text).toContain('<h1>Back to Lamma</h1>');
    expect(res.text).toContain('href="lamma://plans"');
    expect(
      (await request(app.getHttpServer()).get('/api/billing/return')).status,
    ).toBe(404);
  });
});
