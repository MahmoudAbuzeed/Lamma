import type { Locale } from '../../i18n';
import { btn } from '../mail-layout';
import { BuiltTemplate, mailCopy } from './types';

export function welcomeTemplate(
  locale: Locale,
  name: string,
  frontendUrl: string,
): BuiltTemplate {
  const { html, plain } = mailCopy(locale, name, { url: frontendUrl });
  return {
    theme: {
      gradient: 'linear-gradient(135deg,#6366f1 0%,#8b5cf6 50%,#a78bfa 100%)',
      emoji: '\u{1F389}',
      title: plain('mail.welcome.title'),
      btnColor: '#6366f1',
      btnHover: '#4f46e5',
      accentColor: '#6366f1',
    },
    subject: plain('mail.welcome.subject'),
    preheader: html('mail.welcome.preheader'),
    body: `
        <h2 style="margin:0 0 8px;font-size:20px;color:#18181b;font-weight:700" class="text-main">${html('mail.common.greeting')}</h2>
        <p style="margin:0 0 20px;color:#52525b;line-height:1.7;font-size:15px" class="text-sub">
          ${html('mail.welcome.intro')}
        </p>
        ${btn(frontendUrl, html('mail.common.open_app'), '#6366f1', '#4f46e5')}
      `,
    text: plain('mail.welcome.text'),
  };
}
