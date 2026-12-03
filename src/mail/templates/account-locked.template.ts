import type { Locale } from '../../i18n';
import { lede, notice, textLink } from '../mail-layout';
import { BuiltTemplate, mailCopy } from './types';

export function accountLockedTemplate(
  locale: Locale,
  name: string,
  baseUrl: string,
  lock: { attempts: number; minutes: number },
): BuiltTemplate {
  const url = `${baseUrl}/support`;
  const { html, plain } = mailCopy(locale, name, { url, ...lock });
  return {
    scene: 'oops',
    subject: plain('mail.locked.subject'),
    preheader: html('mail.locked.preheader'),
    quip: html('mail.locked.quip'),
    title: html('mail.locked.title'),
    body: [
      lede(html('mail.locked.intro')),
      lede(html('mail.locked.forgot'), 2),
      notice(html('mail.locked.not_you'), html('mail.locked.not_you_hint')),
      textLink(url, html('mail.common.help')),
    ].join('\n'),
    text: plain('mail.locked.text'),
  };
}
