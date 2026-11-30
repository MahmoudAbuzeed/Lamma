import type { Locale } from '../../i18n';
import { BuiltTemplate, mailCopy } from './types';

export const OTP_MINUTES = 10;

export function otpTemplate(
  locale: Locale,
  name: string,
  otp: string,
): BuiltTemplate {
  const { html, plain } = mailCopy(locale, name, { otp, minutes: OTP_MINUTES });
  return {
    theme: {
      gradient: 'linear-gradient(135deg,#6366f1 0%,#8b5cf6 50%,#a78bfa 100%)',
      emoji: '\u{1F510}',
      title: plain('mail.otp.title'),
      btnColor: '#6366f1',
      btnHover: '#4f46e5',
      accentColor: '#6366f1',
    },
    subject: plain('mail.otp.subject'),
    preheader: html('mail.otp.preheader'),
    body: `
        <h2 style="margin:0 0 8px;font-size:20px;color:#18181b;font-weight:700" class="text-main">${html('mail.common.greeting')}</h2>
        <p style="margin:0 0 20px;color:#52525b;line-height:1.7;font-size:15px" class="text-sub">
          ${html('mail.otp.intro')}
        </p>

        <div style="background:linear-gradient(135deg,#ede9fe,#e0e7ff);border-radius:12px;padding:24px;text-align:center;margin:0 0 20px">
          <p style="margin:0 0 8px;font-size:13px;color:#6366f1;font-weight:600;text-transform:uppercase;letter-spacing:1px">${html('mail.otp.code_label')}</p>
          <p dir="ltr" style="margin:0;font-size:36px;font-weight:800;color:#4c1d95;letter-spacing:8px;font-family:monospace;-webkit-user-select:all;user-select:all">${otp}</p>
          <p style="margin:10px 0 0;font-size:12px;color:#71717a">${html('mail.common.copy_hint')}</p>
        </div>

        <p style="margin:0;font-size:12px;color:#a1a1aa;text-align:center" class="text-sub">
          ${html('mail.otp.expires')}
        </p>
      `,
    text: plain('mail.otp.text'),
  };
}
