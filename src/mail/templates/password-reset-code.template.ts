import type { Locale } from '../../i18n';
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
    theme: {
      gradient: 'linear-gradient(135deg,#f59e0b 0%,#f97316 50%,#fb923c 100%)',
      emoji: '\u{1F511}',
      title: plain('mail.reset.title'),
      btnColor: '#f97316',
      btnHover: '#ea580c',
      accentColor: '#f97316',
    },
    subject: plain('mail.reset.subject'),
    preheader: html('mail.reset.preheader'),
    body: `
        <h2 style="margin:0 0 8px;font-size:20px;color:#18181b;font-weight:700" class="text-main">${html('mail.common.greeting_plain')}</h2>
        <p style="margin:0 0 20px;color:#52525b;line-height:1.7;font-size:15px" class="text-sub">
          ${html('mail.reset.intro')}
        </p>
        <div style="background:linear-gradient(135deg,#ffedd5,#fef3c7);border-radius:12px;padding:24px;text-align:center;margin:0 0 20px">
          <p style="margin:0 0 8px;font-size:13px;color:#f97316;font-weight:600;text-transform:uppercase;letter-spacing:1px">${html('mail.reset.code_label')}</p>
          <p dir="ltr" style="margin:0;font-size:36px;font-weight:800;color:#7c2d12;letter-spacing:8px;font-family:monospace;-webkit-user-select:all;user-select:all">${code}</p>
          <p style="margin:10px 0 0;font-size:12px;color:#71717a">${html('mail.common.copy_hint')}</p>
        </div>
        <p style="margin:0;font-size:12px;color:#a1a1aa;text-align:center" class="text-sub">
          ${html('mail.reset.expires')}
        </p>
      `,
    text: plain('mail.reset.text'),
  };
}
