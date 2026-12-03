import { escapeHtml, lede, steps } from '../mail-layout';
import type { BuiltTemplate } from './types';

export interface NewUserPayload {
  name: string;
  email: string;
  method: string;
}

const METHODS: Record<string, string> = {
  email: 'Email and code',
  google: 'Google',
  apple: 'Apple',
};

/** The team's own notice of a sign-up; always English. */
export function newUserNotificationTemplate(
  user: NewUserPayload,
  now = new Date(),
): BuiltTemplate {
  const method = METHODS[user.method] ?? user.method;
  const when = `${now.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const name = escapeHtml(user.name);
  const email = escapeHtml(user.email);
  return {
    scene: 'cheer',
    subject: `🏆 New player: ${user.name} (${user.email})`,
    preheader: `${name} just signed up for Lamma with ${escapeHtml(method)}.`,
    quip: 'A new player just walked in! 🏆',
    title: name,
    body: [
      lede('One more seat taken at the table.'),
      steps('en', [
        {
          emoji: '\u{2709}\u{FE0F}',
          text: `<a class="lm-brand" href="mailto:${email}" style="color:#16756B;text-decoration:underline">${email}</a>`,
        },
        { emoji: '\u{1F511}', text: `Signed up with ${escapeHtml(method)}` },
        { emoji: '\u{1F552}', text: when },
      ]),
    ].join('\n'),
    text: `New player on Lamma\nName: ${user.name}\nEmail: ${user.email}\nSigned up with: ${method}\nAt: ${when}`,
  };
}
