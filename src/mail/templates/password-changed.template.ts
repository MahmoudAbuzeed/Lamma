import { btn } from '../mail-layout';
import type { BuiltTemplate } from './types';

export function passwordChangedTemplate(
  name: string,
  frontendUrl: string,
): BuiltTemplate {
  return {
    theme: {
      gradient: 'linear-gradient(135deg,#dc2626 0%,#ef4444 50%,#f87171 100%)',
      emoji: '\u{1F512}',
      title: 'Password Changed',
      btnColor: '#dc2626',
      btnHover: '#b91c1c',
      accentColor: '#dc2626',
    },
    subject: '\u{1F512} Your password was changed',
    preheader: `${name}, your Lamma password was just changed.`,
    body: `
        <h2 style="margin:0 0 8px;font-size:20px;color:#18181b;font-weight:700;text-align:center" class="text-main">Password Updated \u{2705}</h2>
        <p style="margin:0 0 24px;color:#52525b;line-height:1.7;font-size:15px;text-align:center" class="text-sub">
          Hi ${name}, your password was successfully changed. If you did not make this change, please reset your password immediately.
        </p>
        <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:12px;padding:16px;text-align:center;margin:0 0 20px">
          <p style="margin:0;font-size:13px;color:#991b1b;font-weight:600">\u{26A0}\u{FE0F} Didn't do this?</p>
          <p style="margin:4px 0 0;font-size:13px;color:#b91c1c">Reset your password immediately to secure your account.</p>
        </div>
        ${btn(`${frontendUrl}/forgot-password`, '\u{1F512} Reset Password', '#dc2626', '#b91c1c')}
      `,
    text: `Hi ${name}, your Lamma password was changed. If this wasn't you, reset it here: ${frontendUrl}/forgot-password`,
  };
}
