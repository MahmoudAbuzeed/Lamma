import type { Locale } from '../../i18n';
import { button, lede } from '../mail-layout';
import { BuiltTemplate, mailCopy } from './types';

export function accountDeletedTemplate(
  locale: Locale,
  name: string,
  baseUrl: string,
): BuiltTemplate {
  const { html, plain } = mailCopy(locale, name, { url: baseUrl });
  return {
    scene: 'sad',
    subject: plain('mail.deleted.subject'),
    preheader: html('mail.deleted.preheader'),
    quip: html('mail.deleted.quip'),
    title: html('mail.deleted.title'),
    body: [
      lede(html('mail.deleted.intro')),
      lede(html('mail.deleted.door'), 2),
      button(baseUrl, html('mail.deleted.come_back'), 'brand'),
    ].join('\n'),
    text: plain('mail.deleted.text'),
  };
}
