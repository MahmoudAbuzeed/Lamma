import type { BuiltTemplate } from './types';

export function passwordResetCodeTemplate(
  name: string,
  code: string,
): BuiltTemplate {
  return {
    theme: {
      gradient: 'linear-gradient(135deg,#f59e0b 0%,#f97316 50%,#fb923c 100%)',
      emoji: '\u{1F511}',
      title: 'Reset Your Password',
      btnColor: '#f97316',
      btnHover: '#ea580c',
      accentColor: '#f97316',
    },
    subject: '\u{1F511} Your password reset code',
    preheader: `Hey ${name}! Use this code to reset your password.`,
    body: `
        <h2 style="margin:0 0 8px;font-size:20px;color:#18181b;font-weight:700" class="text-main">Hey ${name}!</h2>
        <p style="margin:0 0 20px;color:#52525b;line-height:1.7;font-size:15px" class="text-sub">
          Enter this code in the app to choose a new password.
        </p>
        <div style="background:linear-gradient(135deg,#ffedd5,#fef3c7);border-radius:12px;padding:24px;text-align:center;margin:0 0 20px">
          <p style="margin:0 0 8px;font-size:13px;color:#f97316;font-weight:600;text-transform:uppercase;letter-spacing:1px">Reset Code</p>
          <p style="margin:0;font-size:36px;font-weight:800;color:#7c2d12;letter-spacing:8px;font-family:monospace">${code}</p>
        </div>
        <p style="margin:0;font-size:12px;color:#a1a1aa;text-align:center" class="text-sub">
          This code expires in <strong>10 minutes</strong>. If you did not ask for it, ignore this email.
        </p>
      `,
    text: `Hey ${name}! Your password reset code is: ${code}. It expires in 10 minutes.`,
  };
}
