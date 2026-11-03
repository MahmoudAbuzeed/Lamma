import type { BuiltTemplate } from './types';
import { btn } from '../mail-layout';

export function welcomeTemplate(
  name: string,
  frontendUrl: string,
): BuiltTemplate {
  return {
    theme: {
      gradient: 'linear-gradient(135deg,#6366f1 0%,#8b5cf6 50%,#a78bfa 100%)',
      emoji: '\u{1F389}',
      title: 'Welcome aboard',
      btnColor: '#6366f1',
      btnHover: '#4f46e5',
      accentColor: '#6366f1',
    },
    subject: '\u{1F389} Welcome to Lamma',
    preheader: `Hey ${name}! Your account is ready.`,
    body: `
        <h2 style="margin:0 0 8px;font-size:20px;color:#18181b;font-weight:700" class="text-main">Hey ${name}! \u{1F44B}</h2>
        <p style="margin:0 0 20px;color:#52525b;line-height:1.7;font-size:15px" class="text-sub">
          Your account is verified. Open a room, invite your friends, and play any quiz together with voice and video. No ads, ever.
        </p>
        ${btn(frontendUrl, 'Open the app', '#6366f1', '#4f46e5')}
      `,
    text: `Welcome to Lamma, ${name}! Open a room, invite your friends and play together: ${frontendUrl}`,
  };
}
