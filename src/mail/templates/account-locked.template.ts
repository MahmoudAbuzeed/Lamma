import { btn } from '../mail-layout';
import type { BuiltTemplate } from './types';

export function accountLockedTemplate(
  name: string,
  frontendUrl: string,
): BuiltTemplate {
  return {
    theme: {
      gradient: 'linear-gradient(135deg,#dc2626 0%,#ef4444 50%,#f87171 100%)',
      emoji: '\u{1F6A8}',
      title: 'Account Locked',
      btnColor: '#dc2626',
      btnHover: '#b91c1c',
      accentColor: '#dc2626',
    },
    subject: '\u{1F6A8} Your account has been temporarily locked',
    preheader: `${name}, your Lamma account was locked due to multiple failed login attempts.`,
    body: `
        <h2 style="margin:0 0 8px;font-size:20px;color:#18181b;font-weight:700;text-align:center" class="text-main">Account Temporarily Locked</h2>
        <p style="margin:0 0 24px;color:#52525b;line-height:1.7;font-size:15px;text-align:center" class="text-sub">
          Hi ${name}, we detected 5 failed login attempts on your account. For your security, your account has been locked for 15 minutes.
        </p>
        <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:12px;padding:16px;text-align:center;margin:0 0 20px">
          <p style="margin:0;font-size:13px;color:#991b1b;font-weight:600">\u{26A0}\u{FE0F} Not you?</p>
          <p style="margin:4px 0 0;font-size:13px;color:#b91c1c">Someone may be trying to access your account. We recommend resetting your password.</p>
        </div>
        ${btn(`${frontendUrl}/forgot-password`, '\u{1F512} Reset Password', '#dc2626', '#b91c1c')}
      `,
    text: `Hi ${name}, your account was locked after 5 failed login attempts. It will unlock in 15 minutes. Reset password: ${frontendUrl}/forgot-password`,
  };
}
