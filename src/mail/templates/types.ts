import type { MailParts } from '../mail-layout';
import { escapeHtml } from '../mail-layout';
import { Locale, t, Vars } from '../../i18n';

/**
 * One email, ready for `renderMail()` and `MailService.send()`: the parts the
 * layout draws, and the same message as plain text.
 */
export interface BuiltTemplate extends MailParts {
  text: string;
}

type MailKey = Parameters<typeof t>[1] & `mail.${string}`;

/**
 * Two renderers over the mail catalogue: `html` escapes the recipient's name
 * for markup, `plain` keeps it raw for subjects and text bodies.
 */
export function mailCopy(locale: Locale, name: string, vars: Vars = {}) {
  const shared = { forgot: t(locale, 'mail.common.forgot_label'), ...vars };
  return {
    html: (key: MailKey, extra: Vars = {}) =>
      t(locale, key, { ...shared, ...extra, name: escapeHtml(name) }),
    plain: (key: MailKey, extra: Vars = {}) =>
      t(locale, key, { ...shared, ...extra, name }),
  };
}
