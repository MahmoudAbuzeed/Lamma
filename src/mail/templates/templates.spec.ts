import { SUPPORTED_LOCALES } from '../../i18n';
import { MAIL_SCENES } from '../mail-layout';
import { accountDeletedTemplate } from './account-deleted.template';
import { accountLockedTemplate } from './account-locked.template';
import { newUserNotificationTemplate } from './new-user-notification.template';
import { reportNotificationTemplate } from './report-notification.template';
import { otpTemplate } from './otp.template';
import { passwordChangedTemplate } from './password-changed.template';
import { passwordResetCodeTemplate } from './password-reset-code.template';
import { welcomeTemplate } from './welcome.template';
import type { BuiltTemplate } from './types';
import type { Locale } from '../../i18n';

const URL = 'https://app.example.com';
const NAME = 'سارة <b>';

const builders: Record<string, (locale: Locale) => BuiltTemplate> = {
  otp: (l) => otpTemplate(l, NAME, '123456'),
  welcome: (l) => welcomeTemplate(l, NAME, URL),
  reset: (l) => passwordResetCodeTemplate(l, NAME, '654321'),
  changed: (l) => passwordChangedTemplate(l, NAME, URL),
  locked: (l) =>
    accountLockedTemplate(l, NAME, URL, { attempts: 5, minutes: 15 }),
  deleted: (l) => accountDeletedTemplate(l, NAME, URL),
};

/** What a mail app shows or reads out: the markup without its tags. */
const textOf = (html: string) => html.replace(/<[^>]+>/g, '');

/** Every `href` of a piece of markup. */
const linksOf = (html: string) =>
  [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);

describe('mail templates', () => {
  for (const [name, build] of Object.entries(builders)) {
    for (const locale of SUPPORTED_LOCALES) {
      it(`${name} renders completely in ${locale}`, () => {
        const tpl = build(locale);
        for (const part of [
          tpl.subject,
          tpl.preheader,
          tpl.quip,
          tpl.title,
          tpl.body,
          tpl.text,
        ]) {
          expect(part.trim()).not.toBe('');
          expect(part).not.toMatch(/\{\w+\}/);
          expect(part).not.toMatch(/\bmail\.\w+\.\w+/);
        }
        expect(MAIL_SCENES).toContain(tpl.scene);
        const arabic = /[؀-ۿ]/;
        if (locale === 'en') expect(tpl.subject).not.toMatch(arabic);
        else expect(tpl.subject).toMatch(arabic);
      });
    }
  }

  it('escapes the name in markup but not in plain text', () => {
    const tpl = otpTemplate('en', NAME, '123456');
    expect(tpl.body).toContain('سارة &lt;b&gt;');
    expect(tpl.text).toContain('سارة <b>');
    expect(tpl.text).toContain('123456');
    expect(welcomeTemplate('en', NAME, URL).title).toContain('سارة &lt;b&gt;');
  });

  describe.each([
    ['otp', (l: Locale) => otpTemplate(l, NAME, '123456'), '123456'],
    [
      'reset',
      (l: Locale) => passwordResetCodeTemplate(l, NAME, '654321'),
      '654321',
    ],
  ])('the %s code', (_name, build, code) => {
    it.each(SUPPORTED_LOCALES)(
      'leads the subject and copies as one piece (%s)',
      (locale) => {
        const tpl = build(locale);
        // The digits right after the emoji: what a notification shows first.
        expect(tpl.subject).toMatch(new RegExp(`^\\S+ ${code} `));
        const tiles = /<p dir="ltr" class="lm-code"[^>]*>(.*?)<\/p>/s.exec(
          tpl.body,
        )!;
        expect(tiles[0]).toContain('user-select:all');
        expect(textOf(tiles[1])).toBe(code);
        expect(tpl.text).toContain(code);
        expect(tpl.body).not.toMatch(/mail\.common\.copy_hint/);
      },
    );
  });

  it('carries the lockout numbers', () => {
    const tpl = accountLockedTemplate('ar', 'Omar', URL, {
      attempts: 5,
      minutes: 15,
    });
    for (const part of [tpl.subject, tpl.title, tpl.body, tpl.text]) {
      expect(part).toContain('15');
    }
    expect(tpl.quip).toContain('5');
    expect(tpl.text).toContain('5');
    expect(tpl.text).toContain(`${URL}/support`);
  });

  // The link host serves the landing page, the legal pages and the share links
  // (APP_LINK_ROUTES); it has no reset or sign-up page, those are in the app.
  it.each(Object.keys(builders))(
    '%s links only to pages the link host serves',
    (name) => {
      for (const locale of SUPPORTED_LOCALES) {
        const tpl = builders[name](locale);
        for (const href of linksOf(tpl.body)) {
          expect([URL, `${URL}/support`]).toContain(href);
        }
        for (const url of tpl.text.match(/https?:\/\/\S+/g) ?? []) {
          expect([URL, `${URL}/support`]).toContain(url);
        }
      }
    },
  );

  it.each(SUPPORTED_LOCALES)(
    'a security mail names the forgot-password link as the app does (%s)',
    (locale) => {
      const label = {
        'ar-EG': '«نسيت الباسورد؟»',
        ar: '«نسيت كلمة المرور؟»',
        en: '“Forgot your password?”',
      }[locale];
      expect(passwordChangedTemplate(locale, NAME, URL).body).toContain(label);
      const locked = accountLockedTemplate(locale, NAME, URL, {
        attempts: 5,
        minutes: 15,
      });
      expect(locked.body).toContain(label);
      expect(locked.text).toContain(label);
    },
  );

  describe('the team notice of a sign-up', () => {
    const at = new Date('2026-12-03T08:57:10Z');
    const build = (method: string) =>
      newUserNotificationTemplate(
        { name: 'Sara <i>', email: 'sara@example.org', method },
        at,
      );

    it('names the player, the address, the way in and the time', () => {
      const tpl = build('google');
      expect(tpl.subject).toBe('🏆 New player: Sara <i> (sara@example.org)');
      expect(tpl.body).toContain('href="mailto:sara@example.org"');
      expect(tpl.body).toContain('Signed up with Google');
      expect(tpl.body).toContain('2026-12-03 08:57 UTC');
      expect(tpl.text).toContain('Signed up with: Google');
      expect(build('apple').body).toContain('Signed up with Apple');
      expect(build('email').body).toContain('Signed up with Email and code');
    });

    it('escapes what the player typed', () => {
      const tpl = build('<script>');
      expect(tpl.title).toBe('Sara &lt;i&gt;');
      expect(tpl.preheader).toContain('Sara &lt;i&gt;');
      expect(tpl.body).not.toContain('<script>');
      expect(tpl.body).toContain('&lt;script&gt;');
    });

    it('links to no page at all', () => {
      expect(linksOf(build('google').body)).toEqual([
        'mailto:sara@example.org',
      ]);
    });

    it('shows the number of a phone sign-up as it was given, with no address', () => {
      const tpl = newUserNotificationTemplate(
        { name: 'Sara', phone: '+20******4567', method: 'phone' },
        at,
      );
      expect(tpl.subject).toBe('🏆 New player: Sara (+20******4567)');
      expect(tpl.body).toContain('+20******4567');
      expect(tpl.body).toContain('Signed up with Phone and code');
      expect(tpl.text).toContain('Phone: +20******4567');
      expect(tpl.text).not.toContain('Email:');
      expect(linksOf(tpl.body)).toEqual([]);
    });
  });

  it('the report notice escapes what players wrote and says how to act on a room', () => {
    const at = new Date('2026-12-22T18:00:00Z');
    const room = reportNotificationTemplate(
      {
        targetType: 'ROOM',
        target: '<b>Sara</b>',
        reason: 'harassment',
        details: '<script>x</script>',
        reporter: 'Omar',
      },
      at,
    );
    expect(room.subject).toBe('🚩 Lamma report: room, harassment');
    expect(room.body).toContain('&lt;script&gt;');
    expect(room.body).not.toContain('<script>');
    expect(room.text).toContain('30 minutes');
    const quiz = reportNotificationTemplate(
      { targetType: 'QUIZ', target: null, reason: 'spam', reporter: null },
      at,
    );
    expect(quiz.text).toContain('About: a quiz');
    expect(quiz.text).not.toContain('Details');
  });
});
