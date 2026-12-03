// A look at the landing page without the database or Redis:
//   npm run landing:preview        http://127.0.0.1:4780  (?lang=en for English)
//   STORES=1 npm run landing:preview   with both store links set, as after launch
import express from 'express';
import {
  SITE_DIR,
  SITE_PREFIX,
  siteAssets,
  siteCacheControl,
} from '../../src/app-link/landing/landing.assets';
import { landingPage } from '../../src/app-link/landing/landing.page';
import { normalizeLocale, parseAcceptLanguage } from '../../src/i18n';
import type { PageEnv } from '../../src/app-link/app-link.pages';

const port = Number(process.env.PORT ?? 4780);
const env: PageEnv = {
  linkBase: `http://127.0.0.1:${port}`,
  stores: process.env.STORES
    ? [
        { kind: 'app_store', href: 'https://apps.apple.com/app/id0' },
        {
          kind: 'play',
          href: 'https://play.google.com/store/apps/details?id=x',
        },
      ]
    : [],
};

const app = express();
app.get('/', (req, res) => {
  const locale =
    normalizeLocale(req.query.lang) ??
    parseAcceptLanguage(req.headers['accept-language'] ?? '') ??
    'ar-EG';
  // A fresh hash on every request, so an edited file shows on reload.
  res.type('html').send(landingPage(locale, env, siteAssets()));
});
app.use(
  SITE_PREFIX,
  express.static(SITE_DIR, {
    index: false,
    setHeaders: (res) =>
      res.setHeader('Cache-Control', siteCacheControl(false)),
  }),
);
app.listen(port, '127.0.0.1', () =>
  console.log(`landing page on http://127.0.0.1:${port}`),
);
