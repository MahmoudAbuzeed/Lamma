import { isRtl, Locale, t } from '../i18n';

/**
 * HTML layout helpers for transactional emails.
 *
 * Extracted from MailService so the rendering logic lives in one place,
 * is unit-testable without spinning up Nest, and can be reused by future
 * email templates without touching the service.
 *
 * The functions are pure — they take everything they need as arguments
 * (no `this`). MailService keeps thin delegating wrappers so existing
 * call sites don't change.
 */

export interface EmailTheme {
  gradient: string;
  emoji: string;
  title: string;
  btnColor: string;
  btnHover: string;
  accentColor: string;
}

export interface BaseLayoutContext {
  /** Footer copyright year (e.g. 2026) */
  year: number;
  /** Public frontend URL for the brand link in the footer */
  frontendUrl: string;
  /** Recipient locale: sets `lang`, `dir` and the footer copy. */
  locale: Locale;
}

const FONT_STACK =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Tahoma,Arial,sans-serif";

/** `dir`/`lang` attributes and the text alignment for a locale. */
export function direction(locale: Locale) {
  const rtl = isRtl(locale);
  return {
    dir: rtl ? 'rtl' : 'ltr',
    align: rtl ? 'right' : 'left',
    lang: locale,
  };
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function preheader(text: string): string {
  return `<div style="display:none;font-size:1px;color:#f4f4f5;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden">${text}${'&zwnj;&nbsp;'.repeat(30)}</div>`;
}

export function footer(ctx: BaseLayoutContext): string {
  const host = ctx.frontendUrl.replace(/^https?:\/\//, '');
  return `
    <table role="presentation" width="100%" style="border-collapse:collapse">
      <tr><td style="padding:0"><div style="height:1px;background:linear-gradient(90deg,transparent,#e4e4e7,transparent);margin:0 24px"></div></td></tr>
      <tr><td style="padding:20px 24px 24px;text-align:center">
        <p style="margin:0 0 8px;font-size:11px;color:#a1a1aa;font-family:${FONT_STACK}">
          ${t(ctx.locale, 'mail.common.made_by')}
        </p>
        <p style="margin:0 0 4px;font-size:11px;color:#a1a1aa;font-family:${FONT_STACK}">
          ${t(ctx.locale, 'mail.common.rights', { year: ctx.year })}
        </p>
        <p style="margin:0">
          <a href="${escapeAttr(ctx.frontendUrl)}" style="color:#6366f1;font-size:11px;text-decoration:none;font-family:${FONT_STACK}">${escapeHtml(host)}</a>
        </p>
      </td></tr>
    </table>`;
}

export function btn(
  href: string,
  label: string,
  color: string,
  hoverColor: string,
): string {
  // hoverColor is currently informational — inline email CSS doesn't apply
  // :hover styles in most clients, but we keep the param to match historical
  // call sites and to leave the door open for client-specific overrides.
  void hoverColor;
  return `<table role="presentation" width="100%" style="border-collapse:collapse"><tr><td style="text-align:center;padding:8px 0">
      <a href="${href}" style="display:inline-block;padding:14px 32px;background:${color};color:#ffffff!important;text-decoration:none;border-radius:10px;font-weight:700;font-size:15px;font-family:${FONT_STACK};letter-spacing:0.3px;mso-padding-alt:14px 32px" target="_blank">${label}</a>
    </td></tr></table>`;
}

export function baseLayout(
  ctx: BaseLayoutContext,
  theme: EmailTheme,
  preheaderText: string,
  body: string,
): string {
  const { dir, align, lang } = direction(ctx.locale);
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="format-detection" content="telephone=no,date=no,address=no,email=no"><meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<style>
  @keyframes shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}
  @keyframes pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.05)}}
  @keyframes float{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}
  @keyframes glow{0%,100%{box-shadow:0 0 8px rgba(99,102,241,.2)}50%{box-shadow:0 0 20px rgba(99,102,241,.4)}}
  @media(prefers-color-scheme:dark){
    .email-bg{background:#18181b!important}
    .email-card{background:#27272a!important;box-shadow:0 4px 24px rgba(0,0,0,.4)!important}
    .text-main{color:#fafafa!important}
    .text-sub{color:#a1a1aa!important}
    .card-inner{background:#323238!important;border-color:#3f3f46!important}
  }
</style>
</head>
<body dir="${dir}" style="margin:0;padding:0;font-family:${FONT_STACK};-webkit-font-smoothing:antialiased">
${preheader(preheaderText)}
<table role="presentation" width="100%" style="border-collapse:collapse" class="email-bg"><tr><td style="background:#f4f4f5;padding:32px 16px">
<table role="presentation" style="border-collapse:collapse;max-width:560px;width:100%;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,.08)" class="email-card">
  <!-- Header -->
  <tr><td style="background:${theme.gradient};padding:32px 24px;text-align:center">
    <div style="font-size:48px;line-height:1;margin-bottom:12px;animation:float 3s ease-in-out infinite">${theme.emoji}</div>
    <h1 style="margin:0;color:#ffffff;font-size:22px;font-weight:800;font-family:${FONT_STACK};letter-spacing:-0.3px">${theme.title}</h1>
  </td></tr>
  <!-- Body -->
  <tr><td dir="${dir}" style="padding:32px 24px 16px;text-align:${align}">${body}</td></tr>
  <!-- Footer -->
  <tr><td>${footer(ctx)}</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

/**
 * Optional white-label header used by enterprise email flows (screening,
 * candidate communication, etc.). Renders the company logo + name above
 * the standard themed header. Logos render at 56px height, centered.
 */
export function companyHeader(
  companyName?: string | null,
  logoUrl?: string | null,
): string {
  const safeLogoUrl = sanitizeHttpUrl(logoUrl);
  if (!companyName && !safeLogoUrl) return '';
  const logoImg = safeLogoUrl
    ? `<img src="${escapeAttr(safeLogoUrl)}" alt="" style="max-height:56px;max-width:200px;display:inline-block;border-radius:8px" />`
    : '';
  const nameEl = companyName
    ? `<p style="margin:${safeLogoUrl ? '8px' : '0'} 0 0;font-size:14px;font-weight:600;color:#475569;letter-spacing:0.3px" class="text-sub">${escapeHtml(companyName)}</p>`
    : '';
  return `<div style="text-align:center;margin:0 0 20px;padding:8px 0">${logoImg}${nameEl}</div>`;
}

function sanitizeHttpUrl(url?: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:'
      ? u.toString()
      : null;
  } catch {
    return null;
  }
}

/**
 * Minimal layout for person-to-person emails (founder check-ins). Deliberately
 * no gradient header, no emoji banner, no button — the point is that it looks
 * like a note someone typed, with a quiet unsubscribe line at the bottom.
 */
export function plainLayout(
  ctx: BaseLayoutContext,
  bodyHtml: string,
  unsubscribeUrl: string,
): string {
  const host = ctx.frontendUrl.replace(/^https?:\/\//, '');
  const { dir, align, lang } = direction(ctx.locale);
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="format-detection" content="telephone=no,date=no,address=no,email=no"><meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<style>
  @media(prefers-color-scheme:dark){
    .plain-body{background:#18181b!important}
    .plain-text{color:#e4e4e7!important}
    .plain-muted{color:#a1a1aa!important}
  }
</style>
</head>
<body class="plain-body" dir="${dir}" style="margin:0;padding:0;background:#ffffff;font-family:${FONT_STACK};-webkit-font-smoothing:antialiased">
<div class="plain-text" dir="${dir}" style="max-width:560px;margin:0 auto;padding:28px 20px;font-size:15px;line-height:1.65;color:#18181b;text-align:${align}">
${bodyHtml}
<p class="plain-muted" style="margin:32px 0 0;font-size:12px;line-height:1.6;color:#a1a1aa">${t(ctx.locale, 'mail.common.unsubscribe')} <a href="${escapeAttr(unsubscribeUrl)}" style="color:#71717a">${t(ctx.locale, 'mail.common.unsubscribe_link')}</a>. ${t(ctx.locale, 'mail.common.rights', { year: ctx.year })} &middot; <a href="${escapeAttr(ctx.frontendUrl)}" style="color:#71717a;text-decoration:none">${escapeHtml(host)}</a></p>
</div>
</body></html>`;
}
