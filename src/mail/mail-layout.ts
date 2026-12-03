import { LEGAL_PAGES, LEGAL_UI, legalLang } from '../app-link/app-link.legal';
import { isRtl, Locale, t } from '../i18n';

/**
 * The look of every email: the app's "Sahra Glow" theme, as on the landing page
 * (`site/landing.css`). Pure functions that return markup.
 *
 * Mail apps differ in what they keep, so each part is styled three times over:
 * - inline, which every app reads, and which alone must give a complete light email;
 * - a first `<style>` with the dark theme and the wider-screen sizes (Apple Mail,
 *   Gmail with a Google account);
 * - a second `<style>` with the fonts and the motion. Gmail drops a whole block it
 *   cannot parse, so what it does not know lives apart from what it does.
 * Nothing is hidden until an animation shows it: where animations do not run, the
 * email is simply still.
 */

/** Nour's moods that have a banner in `site/mail/` (`tools/mail/build-assets.mjs`). */
export const MAIL_SCENES = [
  'wow',
  'celebrate',
  'idle',
  'happy',
  'oops',
  'sad',
  'cheer',
] as const;
export type MailScene = (typeof MAIL_SCENES)[number];

export interface MailContext {
  /** Footer copyright year. */
  year: number;
  /** The link host without a trailing slash: the landing page and the legal pages. */
  baseUrl: string;
  /** Recipient locale: sets `lang`, `dir` and the shared copy. */
  locale: Locale;
  /** Absolute URL of a file under `site/`, as in `asset('mail/mark.png')`. */
  asset: (path: string) => string;
}

/** One email, ready for the layout. Every string but `subject` is markup. */
export interface MailParts {
  /** Which of Nour's animations opens the email. */
  scene: MailScene;
  subject: string;
  preheader: string;
  /** What Nour says under the banner. */
  quip: string;
  title: string;
  body: string;
}

const C = {
  canvas: '#EFF4F3',
  paper: '#FFFFFF',
  raised: '#DDEFEA',
  ink: '#13201E',
  ink2: '#4E5E5B',
  hairline: '#DCE4E2',
  brand: '#16756B',
  brandDeep: '#0F5A52',
  onBrand: '#FFF6E5',
  amber: '#EDA445',
  amberDeep: '#AD7720',
  onAmber: '#2E1C00',
  cream: '#FFF6E5',
  wrong: '#C0304A',
  wrongSoft: '#F9EAED',
  night: '#0B3B36',
};

const DISPLAY =
  "'Baloo Bhaijaan 2','Readex Pro',-apple-system,BlinkMacSystemFont,'Segoe UI',Tahoma,Arial,sans-serif";
const BODY =
  "'Readex Pro',-apple-system,BlinkMacSystemFont,'Segoe UI','Noto Sans Arabic',Tahoma,Arial,sans-serif";

/** Longhand on purpose: Outlook's Word engine drops the family of a `font` shorthand. */
const type = (weight: number, size: number, leading: number, family: string) =>
  `font-family:${family};font-size:${size}px;font-weight:${weight};line-height:${leading}`;

/** The banner's size in `site/mail/` and the widest the card shows it. */
const BANNER = { width: 600, height: 264 };
const CARD_WIDTH = 520;

/** `dir`/`lang` attributes for a locale. */
export function direction(locale: Locale) {
  return { dir: isRtl(locale) ? 'rtl' : 'ltr', lang: locale };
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

/** The line a mail app shows after the subject; padded so the body does not follow it there. */
export function preheader(text: string): string {
  return `<div style="display:none;font-size:1px;color:${C.canvas};line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden">${text}${'&zwnj;&nbsp;'.repeat(30)}</div>`;
}

/** A paragraph of the body. `step` staggers its entrance after the title. */
export function lede(html: string, step = 1): string {
  return `<p class="lm-ink2 lm-rise lm-r${step}" style="margin:0 0 20px;${type(400, 16, 1.75, BODY)};color:${C.ink2}">${html}</p>`;
}

/** Small print under the main part. */
export function finePrint(html: string): string {
  return `<p class="lm-ink2" style="margin:0 0 6px;${type(400, 13, 1.7, BODY)};color:${C.ink2}">${html}</p>`;
}

/**
 * A one-time code as a row of tiles, one per character. The tiles sit inline
 * with nothing between them, so the code still selects, copies and reads out
 * as one piece. Six of them fit one row of the card on a screen 300 wide.
 */
export function codeTiles(code: string, label: string, hint: string): string {
  const tiles = [...code]
    .map(
      (char, i) =>
        `<span class="lm-tile lm-t${Math.min(i + 1, 8)}" style="display:inline-block;width:32px;margin:0 2px;padding:6px 0 4px;background:${C.cream};border:1.5px solid ${C.amber};border-bottom:5px solid ${C.amberDeep};border-radius:12px;${type(800, 25, 1.3, DISPLAY)};color:${C.onAmber};text-align:center">${escapeHtml(char)}</span>`,
    )
    .join('');
  return `<p class="lm-brand" style="margin:0 0 10px;${type(600, 14, 1.4, BODY)};color:${C.brand}">${label}</p>
<p dir="ltr" class="lm-code" style="margin:0 0 10px;text-align:center;-webkit-user-select:all;user-select:all">${tiles}</p>
<p class="lm-ink2" style="margin:0 0 22px;${type(400, 12, 1.6, BODY)};color:${C.ink2}">${hint}</p>`;
}

const BUTTON_TONES = {
  accent: { fill: C.amber, ledge: C.amberDeep, text: C.onAmber },
  brand: { fill: C.brand, ledge: C.brandDeep, text: C.onBrand },
};

/** The app's ledge button: a pill on a darker edge. */
export function button(
  href: string,
  label: string,
  tone: keyof typeof BUTTON_TONES = 'accent',
): string {
  const { fill, ledge, text } = BUTTON_TONES[tone];
  return `<table role="presentation" align="center" class="lm-btn" style="margin:4px auto 22px;border-collapse:separate"><tr><td bgcolor="${fill}" style="background:${fill};border-radius:999px;border-bottom:5px solid ${ledge}"><a href="${escapeAttr(href)}" target="_blank" style="display:block;padding:12px 32px 10px;${type(700, 17, 1.3, DISPLAY)};color:${text};text-decoration:none;border-radius:999px">${label}</a></td></tr></table>`;
}

/** A waving hand for a greeting. */
export const WAVE = '<span class="lm-wave">&#128075;</span>';

/** A plain link on its own line. */
export function textLink(href: string, label: string): string {
  return `<p style="margin:0 0 6px;${type(600, 14, 1.7, BODY)}"><a class="lm-brand" href="${escapeAttr(href)}" target="_blank" style="color:${C.brand};text-decoration:underline">${label}</a></p>`;
}

/** The "was this not you?" box of a security email. */
export function notice(heading: string, text: string): string {
  return `<div class="lm-notice" style="margin:0 0 20px;padding:14px 18px 16px;background:${C.wrongSoft};border-radius:18px">
<p class="lm-wrong" style="margin:0 0 4px;${type(700, 16, 1.5, DISPLAY)};color:${C.wrong}">${heading}</p>
<p class="lm-ink" style="margin:0;${type(400, 14, 1.75, BODY)};color:${C.ink}">${text}</p>
</div>`;
}

/** Rows of an emoji and a line, on the app's raised surface, read from the locale's own side. */
export function steps(
  locale: Locale,
  rows: { emoji: string; text: string }[],
): string {
  const rtl = isRtl(locale);
  const side = rtl ? 'right' : 'left';
  const rule = (i: number) => (i ? `border-top:1px solid ${C.paper};` : '');
  return `<table role="presentation" width="100%" dir="${rtl ? 'rtl' : 'ltr'}" class="lm-raised lm-rise lm-r2" style="margin:0 0 22px;border-collapse:separate;border-spacing:0;background:${C.raised};border-radius:18px">${rows
    .map(
      (row, i) =>
        `<tr><td width="30" valign="top" class="${i ? 'lm-rule' : ''}" style="${rule(i)}padding:11px ${rtl ? '16px' : '0'} 11px ${rtl ? '0' : '16px'};font-size:20px;line-height:1.3;text-align:center">${row.emoji}</td><td class="lm-ink${i ? ' lm-rule' : ''}" style="${rule(i)}padding:11px 14px;${type(500, 15, 1.6, BODY)};color:${C.ink};text-align:${side}">${row.text}</td></tr>`,
    )
    .join('')}</table>`;
}

function fontFaces(ctx: MailContext): string {
  const arabic =
    'U+0600-06FF,U+0750-077F,U+0870-088E,U+0890-0891,U+0897-08E1,U+08E3-08FF,U+200C-200E,U+2010-2011,U+204F,U+2E41,U+FB50-FDFF,U+FE70-FE74,U+FE76-FEFC';
  const latin =
    'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
  const face = (family: string, file: string, weight: string, range: string) =>
    `@font-face{font-family:'${family}';font-weight:${weight};font-display:swap;src:url(${ctx.asset(`fonts/${file}-wght-normal.woff2`)}) format('woff2');unicode-range:${range}}`;
  return [
    face('Baloo Bhaijaan 2', 'baloo-bhaijaan-2-arabic', '400 800', arabic),
    face('Baloo Bhaijaan 2', 'baloo-bhaijaan-2-latin', '400 800', latin),
    face('Readex Pro', 'readex-pro-arabic', '160 700', arabic),
    face('Readex Pro', 'readex-pro-latin', '160 700', latin),
  ].join('\n');
}

/** What the apps that read a `<style>` add to the inline look: room on wide screens, and the dark theme. */
const ADAPT = `
@media (min-width:480px){
  .lm-pad{padding:6px 36px 30px!important}
  .lm-title{font-size:30px!important}
  .lm-tile{width:44px!important;margin:0 4px!important;padding:8px 0 5px!important;font-size:32px!important;border-radius:15px!important}
}
@media (prefers-color-scheme:dark){
  .lm-canvas{background:#0D1514!important}
  .lm-card{background:#142120!important;border-color:#24403B!important}
  .lm-ink,.lm-title{color:#E6EFED!important}
  .lm-ink2{color:#9DB0AC!important}
  .lm-brand{color:#5FD3BF!important}
  .lm-bubble{background:#1C2E2C!important;color:#FFF6E5!important}
  .lm-tail{border-bottom-color:#1C2E2C!important}
  .lm-tile{background:#1C2E2C!important;color:#FFF6E5!important}
  .lm-raised{background:#1C2E2C!important}
  .lm-rule{border-top-color:#142120!important}
  .lm-notice{background:#3A2229!important}
  .lm-wrong{color:#FF7088!important}
}`;

const SPRING = 'cubic-bezier(.3,1.45,.5,1)';

/** Entrances and small loops. Every keyframe starts from the hidden state itself, so nothing depends on it. */
const MOTION = `
@keyframes lm-pop{0%{opacity:0;transform:scale(.6)}100%{opacity:1;transform:scale(1)}}
@keyframes lm-rise{0%{opacity:0;transform:translateY(14px)}100%{opacity:1;transform:translateY(0)}}
@keyframes lm-drop{0%{opacity:0;transform:translateY(-22px) scale(.8)}100%{opacity:1;transform:translateY(0) scale(1)}}
@keyframes lm-hop{0%,100%{transform:translateY(0)}40%{transform:translateY(-6px)}70%{transform:translateY(1px)}}
@keyframes lm-wave{0%,50%,100%{transform:rotate(0)}10%,30%{transform:rotate(18deg)}20%,40%{transform:rotate(-10deg)}}
@keyframes lm-twinkle{0%,100%{opacity:.35;transform:scale(.8)}50%{opacity:1;transform:scale(1.15)}}
.lm-say{animation:lm-pop .55s ${SPRING} .2s both}
.lm-rise{animation:lm-rise .5s ease-out both}
.lm-r0{animation-delay:.35s}.lm-r1{animation-delay:.45s}.lm-r2{animation-delay:.55s}.lm-r3{animation-delay:.65s}
.lm-tile{animation:lm-drop .5s ${SPRING} both}
.lm-t1{animation-delay:.6s}.lm-t2{animation-delay:.69s}.lm-t3{animation-delay:.78s}.lm-t4{animation-delay:.87s}.lm-t5{animation-delay:.96s}.lm-t6{animation-delay:1.05s}.lm-t7{animation-delay:1.14s}.lm-t8{animation-delay:1.23s}
.lm-btn{animation:lm-hop 1.6s ease-in-out 1.6s 3}
.lm-wave{display:inline-block;transform-origin:70% 80%;animation:lm-wave 2.4s ease-in-out .8s 2}
.lm-spark{display:inline-block;animation:lm-twinkle 2.4s ease-in-out infinite}
.lm-s2{animation-delay:.8s}.lm-s3{animation-delay:1.6s}
@media (prefers-reduced-motion:reduce){
  .lm-say,.lm-rise,.lm-tile,.lm-btn,.lm-wave,.lm-spark{animation:none!important}
}`;

/** The mark and the name, above the card. */
function brandRow(ctx: MailContext): string {
  const brand = t(ctx.locale, 'mail.common.brand');
  return `<a href="${escapeAttr(ctx.baseUrl)}" target="_blank" style="text-decoration:none"><img src="${escapeAttr(ctx.asset('mail/mark.png'))}" width="44" height="44" alt="" style="display:inline-block;width:44px;height:44px;border:0;vertical-align:middle"><span class="lm-brand" style="display:inline-block;padding:0 10px;${type(800, 30, 1.4, DISPLAY)};color:${C.brand};vertical-align:middle">${brand}</span></a>`;
}

/** Nour's line: a bubble whose tail points up at the banner. */
function bubble(quip: string): string {
  return `<table role="presentation" align="center" class="lm-say" style="margin:0 auto;border-collapse:separate">
<tr><td align="center" style="font-size:0;line-height:0"><div class="lm-tail" style="width:0;height:0;margin:0 auto;border-left:10px solid transparent;border-right:10px solid transparent;border-bottom:11px solid ${C.cream}"></div></td></tr>
<tr><td class="lm-bubble" style="padding:10px 20px;background:${C.cream};border-radius:20px;${type(600, 16, 1.6, DISPLAY)};color:${C.onAmber};text-align:center">${quip}</td></tr>
</table>`;
}

export function footer(ctx: MailContext): string {
  const ui = LEGAL_UI[legalLang(ctx.locale)];
  const suffix = isRtl(ctx.locale) ? '' : '?lang=en';
  const text = `margin:0 0 6px;${type(400, 12, 1.7, BODY)};color:${C.ink2}`;
  const links = LEGAL_PAGES.map(
    (kind) =>
      `<a class="lm-ink2" href="${escapeAttr(`${ctx.baseUrl}/${kind}${suffix}`)}" target="_blank" style="color:${C.ink2};text-decoration:underline">${escapeHtml(ui.pages[kind])}</a>`,
  ).join(' &nbsp;&middot;&nbsp; ');
  const spark = (n: number) =>
    `<span class="lm-spark lm-s${n}" style="color:${C.amber};font-size:14px;padding:0 5px">&#10022;</span>`;
  return `<p aria-hidden="true" style="margin:0 0 10px;line-height:1">${spark(1)}${spark(2)}${spark(3)}</p>
<p class="lm-ink2" style="${text}">${t(ctx.locale, 'mail.common.made_by')}</p>
<p class="lm-ink2" style="${text}">${links}</p>
<p class="lm-ink2" style="${text}">${t(ctx.locale, 'mail.common.rights', { year: ctx.year })}</p>`;
}

/** The whole email: the mark, a card that opens with Nour's banner and line, and the footer. */
export function renderMail(ctx: MailContext, mail: MailParts): string {
  const { dir, lang } = direction(ctx.locale);
  const banner = ctx.asset(`mail/nour-${mail.scene}.gif`);
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="format-detection" content="telephone=no,date=no,address=no,email=no"><meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(mail.subject)}</title>
<style>${ADAPT}
</style>
<style>
${fontFaces(ctx)}${MOTION}
</style>
</head>
<body dir="${dir}" class="lm-canvas" style="margin:0;padding:0;background:${C.canvas};-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%">
${preheader(mail.preheader)}
<table role="presentation" width="100%" class="lm-canvas" bgcolor="${C.canvas}" style="border-collapse:collapse;background:${C.canvas}"><tr><td align="center" style="padding:26px 10px 34px">
<!--[if mso]><table role="presentation" width="${CARD_WIDTH}" align="center"><tr><td><![endif]-->
<table role="presentation" width="100%" style="max-width:${CARD_WIDTH}px;margin:0 auto;border-collapse:separate">
<tr><td align="center" style="padding:0 0 16px">${brandRow(ctx)}</td></tr>
<tr><td class="lm-card" dir="${dir}" style="background:${C.paper};border:1px solid ${C.hairline};border-radius:28px;overflow:hidden;text-align:center">
<img src="${escapeAttr(banner)}" width="${CARD_WIDTH}" height="${Math.round((CARD_WIDTH * BANNER.height) / BANNER.width)}" alt="${escapeAttr(t(ctx.locale, 'mail.common.nour_alt'))}" style="display:block;width:100%;height:auto;border:0;border-radius:27px 27px 0 0;background:${C.night};${type(600, 14, 3, BODY)};color:${C.cream}">
<div class="lm-pad" style="padding:6px 18px 26px">
${bubble(mail.quip)}
<h1 class="lm-title lm-rise lm-r0" style="margin:18px 0 8px;${type(800, 26, 1.4, DISPLAY)};color:${C.ink}">${mail.title}</h1>
${mail.body}
</div>
</td></tr>
<tr><td align="center" dir="${dir}" style="padding:22px 16px 0">${footer(ctx)}</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>`;
}
