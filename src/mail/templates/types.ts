import type { EmailTheme } from '../mail-layout';
import { escapeHtml } from '../mail-layout';
import { Locale, t, Vars } from '../../i18n';

/**
 * A pre-built email template, ready to be rendered through baseLayout()
 * and dispatched via MailService.send().
 *
 * Each template returns its own theme, subject, preheader, body HTML, and
 * plain-text fallback. Themes intentionally stay co-located with the body
 * so designers can adjust one template without grepping a separate file.
 */
export interface BuiltTemplate {
  theme: EmailTheme;
  subject: string;
  preheader: string;
  body: string;
  text: string;
}

/**
 * A plain, person-to-person email (no branded header, no buttons). Rendered
 * through plainLayout() — used for the founder check-in emails, which must
 * read like a human wrote them, not like a campaign.
 */
export interface PlainTemplate {
  subject: string;
  /** Plain-text body (also the source of truth for what the email says). */
  text: string;
  /** Same content as `text`, as simple <p> blocks. */
  bodyHtml: string;
}

type MailKey = Parameters<typeof t>[1] & `mail.${string}`;

/**
 * Two renderers over the mail catalogue: `html` escapes the recipient's name
 * for markup, `plain` keeps it raw for subjects and text bodies.
 */
export function mailCopy(locale: Locale, name: string, vars: Vars = {}) {
  return {
    html: (key: MailKey, extra: Vars = {}) =>
      t(locale, key, { ...vars, ...extra, name: escapeHtml(name) }),
    plain: (key: MailKey, extra: Vars = {}) =>
      t(locale, key, { ...vars, ...extra, name }),
  };
}
