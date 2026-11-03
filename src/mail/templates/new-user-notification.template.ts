import { btn } from '../mail-layout';
import type { BuiltTemplate } from './types';

export interface NewUserPayload {
  name: string;
  email: string;
  method: string;
}

export function newUserNotificationTemplate(
  user: NewUserPayload,
  frontendUrl: string,
): BuiltTemplate {
  const theme = {
    gradient: 'linear-gradient(135deg,#22c55e 0%,#16a34a 50%,#15803d 100%)',
    emoji: '🎉',
    title: 'New User Registered',
    btnColor: '#22c55e',
    btnHover: '#16a34a',
    accentColor: '#22c55e',
  };

  return {
    theme,
    subject: `🎉 New user: ${user.name} (${user.email})`,
    preheader: `${user.name} just signed up for Lamma via ${user.method}`,
    body: `
      <h2 style="margin:0 0 16px;font-size:20px;color:#18181b;font-weight:700" class="text-main">New User Signed Up!</h2>
      <p style="margin:0 0 24px;color:#52525b;line-height:1.6;font-size:15px" class="text-sub">
        A new user just joined Lamma. Here are the details:
      </p>

      <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:12px;padding:20px;margin:0 0 24px;text-align:center">
        <div style="width:56px;height:56px;border-radius:50%;background:linear-gradient(135deg,#22c55e,#16a34a);margin:0 auto 12px;display:flex;align-items:center;justify-content:center">
          <span style="font-size:24px;color:#fff;font-weight:700;line-height:56px">${user.name.charAt(0).toUpperCase()}</span>
        </div>
        <p style="margin:0 0 4px;font-size:16px;font-weight:700;color:#18181b" class="text-main">${user.name}</p>
        <p style="margin:0 0 8px;font-size:14px;color:#52525b" class="text-sub">
          <a href="mailto:${user.email}" style="color:#22c55e;text-decoration:none">${user.email}</a>
        </p>
        <div style="display:inline-block;padding:3px 10px;border-radius:12px;font-size:11px;font-weight:600;color:#166534;background:#dcfce7">
          via ${user.method === 'google' ? '🔵 Google OAuth' : '📧 Email'}
        </div>
      </div>

      <p style="margin:0 0 24px;font-size:13px;color:#a1a1aa;text-align:center" class="text-sub">
        Registered at ${new Date().toUTCString()}
      </p>

      ${btn(`${frontendUrl}/admin/users`, '👥 View in Admin Panel', theme.btnColor, theme.btnHover)}
    `,
    text: `New user registered\nName: ${user.name}\nEmail: ${user.email}\nMethod: ${user.method}`,
  };
}
