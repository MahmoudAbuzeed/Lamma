import { SUPPORTED_LOCALES } from '../../i18n';
import { accountDeletedTemplate } from './account-deleted.template';
import { accountLockedTemplate } from './account-locked.template';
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

describe('mail templates', () => {
  for (const [name, build] of Object.entries(builders)) {
    for (const locale of SUPPORTED_LOCALES) {
      it(`${name} renders completely in ${locale}`, () => {
        const tpl = build(locale);
        for (const part of [
          tpl.subject,
          tpl.preheader,
          tpl.body,
          tpl.text,
          tpl.theme.title,
        ]) {
          expect(part.trim()).not.toBe('');
          expect(part).not.toMatch(/\{\w+\}/);
          expect(part).not.toMatch(/\bmail\.\w+\.\w+/);
        }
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
        expect(tpl.body).toMatch(new RegExp(`user-select:all">${code}</p>`));
        expect(tpl.body).not.toMatch(/mail\.common\.copy_hint/);
      },
    );
  });

  it('carries the lockout numbers', () => {
    const tpl = accountLockedTemplate('ar', 'Omar', URL, {
      attempts: 5,
      minutes: 15,
    });
    expect(tpl.text).toContain('5');
    expect(tpl.text).toContain('15');
    expect(tpl.text).toContain(`${URL}/forgot-password`);
  });
});
