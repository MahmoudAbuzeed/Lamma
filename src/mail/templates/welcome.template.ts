import type { Locale } from '../../i18n';
import { button, finePrint, lede, steps, WAVE } from '../mail-layout';
import { BuiltTemplate, mailCopy } from './types';

export function welcomeTemplate(
  locale: Locale,
  name: string,
  baseUrl: string,
): BuiltTemplate {
  const { html, plain } = mailCopy(locale, name, { url: baseUrl });
  return {
    scene: 'celebrate',
    subject: plain('mail.welcome.subject'),
    preheader: html('mail.welcome.preheader'),
    quip: html('mail.welcome.quip'),
    title: `${html('mail.welcome.title')} ${WAVE}`,
    body: [
      lede(html('mail.welcome.intro')),
      steps(locale, [
        { emoji: '\u{1F3AF}', text: html('mail.welcome.step_daily') },
        { emoji: '\u{1F399}\u{FE0F}', text: html('mail.welcome.step_room') },
        { emoji: '\u{270D}\u{FE0F}', text: html('mail.welcome.step_pack') },
      ]),
      lede(html('mail.welcome.no_ads'), 3),
      button(baseUrl, html('mail.common.open_app')),
      finePrint(html('mail.welcome.ps')),
    ].join('\n'),
    text: plain('mail.welcome.text'),
  };
}
