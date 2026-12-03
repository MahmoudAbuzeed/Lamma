import type { Locale } from '../../i18n';
import { codeTiles, finePrint, lede } from '../mail-layout';
import { BuiltTemplate, mailCopy } from './types';

export const RESET_CODE_MINUTES = 10;

export function passwordResetCodeTemplate(
  locale: Locale,
  name: string,
  code: string,
): BuiltTemplate {
  const { html, plain } = mailCopy(locale, name, {
    code,
    minutes: RESET_CODE_MINUTES,
  });
  return {
    scene: 'idle',
    subject: plain('mail.reset.subject'),
    preheader: html('mail.reset.preheader'),
    quip: html('mail.reset.quip'),
    title: html('mail.reset.title'),
    body: [
      lede(html('mail.reset.intro')),
      codeTiles(
        code,
        html('mail.reset.code_label'),
        html('mail.common.copy_hint'),
      ),
      finePrint(html('mail.common.code_expires')),
      finePrint(html('mail.reset.ignore')),
      finePrint(html('mail.common.keep_secret')),
    ].join('\n'),
    text: plain('mail.reset.text'),
  };
}
