import type { Locale } from '../../i18n';
import { btn } from '../mail-layout';
import { BuiltTemplate, mailCopy } from './types';

export function passwordChangedTemplate(
  locale: Locale,
  name: string,
  frontendUrl: string,
): BuiltTemplate {
  const url = `${frontendUrl}/forgot-password`;
  const { html, plain } = mailCopy(locale, name, { url });
  return {
    theme: {
      gradient: 'linear-gradient(135deg,#dc2626 0%,#ef4444 50%,#f87171 100%)',
      emoji: '\u{1F512}',
      title: plain('mail.changed.title'),
      btnColor: '#dc2626',
      btnHover: '#b91c1c',
      accentColor: '#dc2626',
    },
    subject: plain('mail.changed.subject'),
    preheader: html('mail.changed.preheader'),
    body: `
        <h2 style="margin:0 0 8px;font-size:20px;color:#18181b;font-weight:700;text-align:center" class="text-main">${html('mail.changed.heading')}</h2>
        <p style="margin:0 0 24px;color:#52525b;line-height:1.7;font-size:15px;text-align:center" class="text-sub">
          ${html('mail.changed.intro')}
        </p>
        <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:12px;padding:16px;text-align:center;margin:0 0 20px">
          <p style="margin:0;font-size:13px;color:#991b1b;font-weight:600">${html('mail.changed.not_you')}</p>
          <p style="margin:4px 0 0;font-size:13px;color:#b91c1c">${html('mail.changed.not_you_hint')}</p>
        </div>
        ${btn(url, html('mail.common.reset_password'), '#dc2626', '#b91c1c')}
      `,
    text: plain('mail.changed.text'),
  };
}
