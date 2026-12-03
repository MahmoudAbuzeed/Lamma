// A look at every email without the database, Redis or a mail provider:
//   npm run mail:preview        http://127.0.0.1:4781  (?lang=ar or ?lang=en for the other two)
// Each frame is the HTML a mail app receives; the pictures come from site/ on this server.
import express from 'express';
import {
  SITE_DIR,
  SITE_PREFIX,
  siteAssets,
  siteHeaders,
} from '../../src/app-link/landing/landing.assets';
import { Locale, normalizeLocale, SUPPORTED_LOCALES } from '../../src/i18n';
import { escapeHtml, renderMail } from '../../src/mail/mail-layout';
import { accountDeletedTemplate } from '../../src/mail/templates/account-deleted.template';
import { accountLockedTemplate } from '../../src/mail/templates/account-locked.template';
import { newUserNotificationTemplate } from '../../src/mail/templates/new-user-notification.template';
import { otpTemplate } from '../../src/mail/templates/otp.template';
import { passwordChangedTemplate } from '../../src/mail/templates/password-changed.template';
import { passwordResetCodeTemplate } from '../../src/mail/templates/password-reset-code.template';
import type { BuiltTemplate } from '../../src/mail/templates/types';
import { welcomeTemplate } from '../../src/mail/templates/welcome.template';

const port = Number(process.env.PORT ?? 4781);
const base = `http://127.0.0.1:${port}`;
const nameFor = (locale: Locale) => (locale === 'en' ? 'Sara' : 'سارة');

const MAILS: Record<string, (locale: Locale) => BuiltTemplate> = {
  otp: (l) => otpTemplate(l, nameFor(l), '482913'),
  welcome: (l) => welcomeTemplate(l, nameFor(l), base),
  reset: (l) => passwordResetCodeTemplate(l, nameFor(l), '905174'),
  changed: (l) => passwordChangedTemplate(l, nameFor(l), base),
  locked: (l) =>
    accountLockedTemplate(l, nameFor(l), base, { attempts: 5, minutes: 15 }),
  deleted: (l) => accountDeletedTemplate(l, nameFor(l), base),
  'new-user': () =>
    newUserNotificationTemplate({
      name: 'Sara Adel',
      email: 'sara@example.com',
      method: 'google',
    }),
};

const localeOf = (lang: unknown): Locale => normalizeLocale(lang) ?? 'ar-EG';

const app = express();

app.get('/', (req, res) => {
  const locale = localeOf(req.query.lang);
  const frames = Object.keys(MAILS)
    .map(
      (kind) =>
        `<figure><figcaption><a href="/m/${kind}?lang=${locale}">${kind}</a> · ${escapeHtml(MAILS[kind](locale).subject)}</figcaption><iframe src="/m/${kind}?lang=${locale}" title="${kind}" loading="lazy"></iframe></figure>`,
    )
    .join('\n');
  res.type('html')
    .send(`<!doctype html><meta charset="utf-8"><title>Lamma emails</title>
<style>
body { margin: 0; padding: 20px; font: 14px/1.5 system-ui, sans-serif; color-scheme: light dark; }
nav a { margin-inline-end: 12px; }
main { display: flex; flex-wrap: wrap; gap: 20px; margin-top: 16px; }
figure { margin: 0; }
figcaption { max-width: 390px; margin-bottom: 6px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
iframe { width: 390px; height: 860px; border: 1px solid #8884; border-radius: 12px; }
</style>
<nav>${SUPPORTED_LOCALES.map((l) => (l === locale ? `<b>${l}</b>` : `<a href="/?lang=${l}">${l}</a>`)).join(' ')}</nav>
<main>
${frames}
</main>`);
});

app.get('/m/:kind', (req, res) => {
  const build = MAILS[req.params.kind];
  if (!build) return res.status(404).send('no such email');
  const locale =
    req.params.kind === 'new-user' ? 'en' : localeOf(req.query.lang);
  // A fresh hash on every request, so a rebuilt picture shows on reload.
  const site = siteAssets();
  res.type('html').send(
    renderMail(
      {
        year: new Date().getFullYear(),
        baseUrl: base,
        locale,
        asset: (path) => `${base}${site(path)}`,
      },
      build(locale),
    ),
  );
});

app.use(
  SITE_PREFIX,
  express.static(SITE_DIR, {
    index: false,
    setHeaders: (res, file) => siteHeaders(res, file, false),
  }),
);

app.listen(port, '127.0.0.1', () => console.log(`emails on ${base}`));
