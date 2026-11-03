import type { BuiltTemplate } from './types';

export function otpTemplate(name: string, otp: string): BuiltTemplate {
  return {
    theme: {
      gradient: 'linear-gradient(135deg,#6366f1 0%,#8b5cf6 50%,#a78bfa 100%)',
      emoji: '\u{1F510}',
      title: 'Verify Your Email',
      btnColor: '#6366f1',
      btnHover: '#4f46e5',
      accentColor: '#6366f1',
    },
    subject: '\u{1F510} Your Lamma verification code',
    preheader: `Hey ${name}! Use this code to verify your email.`,
    body: `
        <h2 style="margin:0 0 8px;font-size:20px;color:#18181b;font-weight:700" class="text-main">Hey ${name}! \u{1F44B}</h2>
        <p style="margin:0 0 20px;color:#52525b;line-height:1.7;font-size:15px" class="text-sub">
          Enter this code to verify your email and complete your registration.
        </p>

        <div style="background:linear-gradient(135deg,#ede9fe,#e0e7ff);border-radius:12px;padding:24px;text-align:center;margin:0 0 20px">
          <p style="margin:0 0 8px;font-size:13px;color:#6366f1;font-weight:600;text-transform:uppercase;letter-spacing:1px">Your Verification Code</p>
          <p style="margin:0;font-size:36px;font-weight:800;color:#4c1d95;letter-spacing:8px;font-family:monospace">${otp}</p>
        </div>

        <p style="margin:0;font-size:12px;color:#a1a1aa;text-align:center" class="text-sub">
          This code expires in <strong>10 minutes</strong>. Didn't sign up? Just ignore this email.
        </p>
      `,
    text: `Hey ${name}! Your Lamma verification code is: ${otp}. It expires in 10 minutes.`,
  };
}
