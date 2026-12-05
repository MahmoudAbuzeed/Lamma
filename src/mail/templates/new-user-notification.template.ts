import { escapeHtml, lede, steps } from '../mail-layout';
import type { BuiltTemplate } from './types';

export interface NewUserPayload {
  name: string;
  /** The account's address; absent for one that signed up with a phone. */
  email?: string;
  /** Shown as given, so the caller masks it. */
  phone?: string;
  method: string;
}

const METHODS: Record<string, string> = {
  email: 'Email and code',
  google: 'Google',
  apple: 'Apple',
  phone: 'Phone and code',
};

/** The team's own notice of a sign-up; always English. */
export function newUserNotificationTemplate(
  user: NewUserPayload,
  now = new Date(),
): BuiltTemplate {
  const method = METHODS[user.method] ?? user.method;
  const when = `${now.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const name = escapeHtml(user.name);
  const contact = user.email ?? user.phone ?? '';
  const contactStep = user.email
    ? {
        emoji: '\u{2709}\u{FE0F}',
        text: `<a class="lm-brand" href="mailto:${escapeHtml(user.email)}" style="color:#16756B;text-decoration:underline">${escapeHtml(user.email)}</a>`,
      }
    : { emoji: '\u{1F4F1}', text: escapeHtml(contact) };
  return {
    scene: 'cheer',
    subject: `🏆 New player: ${user.name} (${contact})`,
    preheader: `${name} just signed up for Lamma with ${escapeHtml(method)}.`,
    quip: 'A new player just walked in! 🏆',
    title: name,
    body: [
      lede('One more seat taken at the table.'),
      steps('en', [
        contactStep,
        { emoji: '\u{1F511}', text: `Signed up with ${escapeHtml(method)}` },
        { emoji: '\u{1F552}', text: when },
      ]),
    ].join('\n'),
    text: `New player on Lamma\nName: ${user.name}\n${user.email ? 'Email' : 'Phone'}: ${contact}\nSigned up with: ${method}\nAt: ${when}`,
  };
}
