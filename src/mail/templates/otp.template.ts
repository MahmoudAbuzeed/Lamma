import type { Locale } from '../../i18n';
import { codeTiles, finePrint, lede } from '../mail-layout';
import { BuiltTemplate, mailCopy } from './types';

export const OTP_MINUTES = 10;

export function otpTemplate(
  locale: Locale,
  name: string,
  otp: string,
): BuiltTemplate {
  const { html, plain } = mailCopy(locale, name, { otp, minutes: OTP_MINUTES });
  return {
    scene: 'wow',
    subject: plain('mail.otp.subject'),
    preheader: html('mail.otp.preheader'),
    quip: html('mail.otp.quip'),
    title: html('mail.otp.title'),
    body: [
      lede(html('mail.otp.intro')),
      codeTiles(
        otp,
        html('mail.otp.code_label'),
        html('mail.common.copy_hint'),
      ),
      finePrint(html('mail.common.code_expires')),
      finePrint(html('mail.otp.ignore')),
      finePrint(html('mail.common.keep_secret')),
    ].join('\n'),
    text: plain('mail.otp.text'),
  };
}
