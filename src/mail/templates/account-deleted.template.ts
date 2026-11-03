import { btn } from '../mail-layout';
import type { BuiltTemplate } from './types';

export function accountDeletedTemplate(
  name: string,
  frontendUrl: string,
): BuiltTemplate {
  return {
    theme: {
      gradient: 'linear-gradient(135deg,#71717a 0%,#a1a1aa 100%)',
      emoji: '\u{1F44B}',
      title: 'Account Deleted',
      btnColor: '#6366f1',
      btnHover: '#4f46e5',
      accentColor: '#71717a',
    },
    subject: '\u{1F44B} Your Lamma account has been deleted',
    preheader: `${name}, your Lamma account has been permanently deleted.`,
    body: `
        <h2 style="margin:0 0 8px;font-size:20px;color:#18181b;font-weight:700;text-align:center" class="text-main">Account Deleted</h2>
        <p style="margin:0 0 24px;color:#52525b;line-height:1.7;font-size:15px;text-align:center" class="text-sub">
          Hi ${name}, your account and all data have been permanently removed. We're sad to see you go \u{1F49C}
        </p>
        ${btn(`${frontendUrl}/register`, '\u{1F504} Create New Account', '#6366f1', '#4f46e5')}
      `,
    text: `Hi ${name}, your Lamma account has been permanently deleted. Create a new one: ${frontendUrl}/register`,
  };
}
