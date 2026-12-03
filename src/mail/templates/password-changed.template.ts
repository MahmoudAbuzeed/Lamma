import type { Locale } from '../../i18n';
import { lede, notice, textLink } from '../mail-layout';
import { BuiltTemplate, mailCopy } from './types';

export function passwordChangedTemplate(
  locale: Locale,
  name: string,
  baseUrl: string,
): BuiltTemplate {
  const url = `${baseUrl}/support`;
  const { html, plain } = mailCopy(locale, name, { url });
  return {
    scene: 'happy',
    subject: plain('mail.changed.subject'),
    preheader: html('mail.changed.preheader'),
    quip: html('mail.changed.quip'),
    title: html('mail.changed.title'),
    body: [
      lede(html('mail.changed.intro')),
      // The password is reset in the app: the link host has no page for it.
      notice(html('mail.changed.not_you'), html('mail.changed.not_you_hint')),
      textLink(url, html('mail.common.help')),
    ].join('\n'),
    text: plain('mail.changed.text'),
  };
}
