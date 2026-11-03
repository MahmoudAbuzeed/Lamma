import type { Locale } from '../../i18n';
import { btn } from '../mail-layout';
import { BuiltTemplate, mailCopy } from './types';

export function accountDeletedTemplate(
  locale: Locale,
  name: string,
  frontendUrl: string,
): BuiltTemplate {
  const url = `${frontendUrl}/register`;
  const { html, plain } = mailCopy(locale, name, { url });
  return {
    theme: {
      gradient: 'linear-gradient(135deg,#71717a 0%,#a1a1aa 100%)',
      emoji: '\u{1F44B}',
      title: plain('mail.deleted.title'),
      btnColor: '#6366f1',
      btnHover: '#4f46e5',
      accentColor: '#71717a',
    },
    subject: plain('mail.deleted.subject'),
    preheader: html('mail.deleted.preheader'),
    body: `
        <h2 style="margin:0 0 8px;font-size:20px;color:#18181b;font-weight:700;text-align:center" class="text-main">${html('mail.deleted.title')}</h2>
        <p style="margin:0 0 24px;color:#52525b;line-height:1.7;font-size:15px;text-align:center" class="text-sub">
          ${html('mail.deleted.intro')}
        </p>
        ${btn(url, html('mail.common.create_account'), '#6366f1', '#4f46e5')}
      `,
    text: plain('mail.deleted.text'),
  };
}
