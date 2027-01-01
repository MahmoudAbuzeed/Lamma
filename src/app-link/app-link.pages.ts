import { isRtl, Locale, t, Vars } from '../i18n';
import { link } from '../i18n/messages/link';
import { QURAN_TEXT_CREDIT } from '../content-policy/quran-corpus';
import {
  DELETE_ACCOUNT_PHRASE,
  LAMMA_SUPPORT_EMAIL,
  LEGAL,
  LEGAL_PAGES,
  LEGAL_UI,
  LEGAL_UPDATED,
  LegalBlock,
  legalLang,
  LegalPageKind,
} from './app-link.legal';
import type { CheckoutReturn } from '../subscription/providers/paymob-return';

export const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]!,
  );

type LinkKey = keyof typeof link;

/** Copy from the `link` namespace, escaped as a whole after the names are placed. */
const say = (locale: Locale, key: LinkKey, vars?: Vars): string =>
  escapeHtml(t(locale, `link.${key}`, vars));

export interface Store {
  href: string;
  kind: 'app_store' | 'testflight' | 'play';
}

/** What every page shares: the stores, the iOS banner and the host's own address. */
export interface PageEnv {
  stores: Store[];
  /** Numeric App Store id for Safari's smart app banner, when the store link names one. */
  appStoreId?: string;
  /** `https://link.host` without a trailing slash, for absolute share metadata. */
  linkBase?: string;
}

export type InvitePage =
  | {
      kind: 'r';
      state: 'open';
      code: string;
      appUrl: string;
      /** The same link for Android: an `intent://` URL naming the package, so Chrome opens the app or its store page. */
      androidUrl?: string;
      path: string;
      inviter?: string;
      host?: string;
      title?: string;
      quiz?: string;
    }
  | {
      kind: 'f';
      state: 'open';
      appUrl: string;
      androidUrl?: string;
      path: string;
      inviter?: string;
    }
  | {
      kind: 'd';
      state: 'open';
      appUrl: string;
      androidUrl?: string;
      path: string;
      /** Whose score, on what; absent when it could not be read. */
      dare?: { name: string; game: string; score: number };
    }
  | { kind: 'r' | 'f' | 'd'; state: 'ended'; path: string };

const ENDED = {
  r: 'ended.room',
  f: 'ended.friend',
  d: 'ended.dare',
} as const;

const BRAND = { teal: '#16756B', amber: '#EDA445' };

const MARK = `<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="16" fill="${BRAND.teal}"/><g fill="${BRAND.amber}" transform="translate(32 32)"><rect x="-12" y="-12" width="24" height="24"/><rect x="-12" y="-12" width="24" height="24" transform="rotate(45)"/></g><circle cx="32" cy="32" r="5" fill="#FFF6E5"/></svg>`;

const FAVICON = `data:image/svg+xml,${encodeURIComponent(MARK.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '))}`;

const STYLE = `
:root {
  color-scheme: light dark;
  --canvas: #EFF4F3; --surface: #FFFFFF; --text: #13201E; --muted: #4E5E5B;
  --brand: #16756B; --brand-text: #16756B; --on-brand: #FFF6E5;
  --accent: #EDA445; --on-accent: #3A2400; --hairline: rgba(19, 32, 30, .1);
}
@media (prefers-color-scheme: dark) {
  :root {
    --canvas: #0D1514; --surface: #142120; --text: #E6EFED; --muted: #9DB0AC;
    --brand: #3BA893; --brand-text: #5FD3BF; --on-brand: #06231F;
    --accent: #F9C877; --on-accent: #2B1A00; --hairline: rgba(255, 255, 255, .14);
  }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0; min-height: 100vh; min-height: 100dvh; display: grid; place-items: center;
  padding: 24px 16px; background: var(--canvas); color: var(--text);
  font: 17px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans Arabic", "Geeza Pro", Tahoma, sans-serif;
  letter-spacing: 0;
}
main {
  width: 100%; max-width: 26rem; text-align: center; background: var(--surface);
  border: 1px solid var(--hairline); border-radius: 28px; padding: 28px 20px 24px;
  box-shadow: 0 12px 32px -18px rgba(13, 21, 20, .35);
}
.mark { display: inline-flex; align-items: center; gap: 10px; color: var(--brand-text); text-decoration: none; }
.mark svg { width: 44px; height: 44px; }
.mark b { font-size: 2rem; line-height: 1.2; font-weight: 800; }
h1 { margin: 20px 0 6px; font-size: 1.45rem; line-height: 1.4; }
.sub { margin: 0; color: var(--muted); }
.sub + .sub { margin-top: 2px; }
.btn {
  display: block; margin-top: 22px; padding: 14px 18px; border-radius: 999px;
  font-weight: 700; text-decoration: none; text-align: center;
}
.btn.open { background: var(--brand); color: var(--on-brand); }
.btn.store { margin-top: 10px; background: var(--accent); color: var(--on-accent); }
.code {
  margin-top: 22px; padding: 14px 16px; border-radius: 20px; border: 1px dashed var(--hairline);
  display: grid; gap: 6px; justify-items: center;
}
.code span { color: var(--muted); font-size: .9rem; }
.code output {
  font: 800 2.1rem/1.2 ui-monospace, "SF Mono", Menlo, Consolas, monospace; letter-spacing: .12em;
  color: var(--text); -webkit-user-select: all; user-select: all; direction: ltr; unicode-bidi: isolate;
}
.code button {
  font: inherit; font-size: .9rem; font-weight: 700; padding: 6px 18px; border-radius: 999px;
  border: 1px solid var(--brand); background: transparent; color: var(--brand-text); cursor: pointer;
}
.desktop { display: none; margin: 18px 0 0; padding: 10px 14px; border-radius: 14px; background: var(--canvas); }
@media (hover: hover) and (pointer: fine) { .desktop { display: block; } }
.get { margin-top: 26px; padding-top: 18px; border-top: 1px solid var(--hairline); }
.get p { margin: 0; color: var(--muted); font-size: .95rem; }
.get .after { margin-top: 12px; font-size: .9rem; }
.legal-links { margin-top: 22px; display: flex; flex-wrap: wrap; justify-content: center; gap: 4px 16px; font-size: .9rem; }
.legal-links a { color: var(--muted); }
main.doc { max-width: 46rem; min-width: 0; text-align: start; padding: 24px 18px 28px; overflow-wrap: anywhere; }
.doc .top { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.doc .mark svg { width: 36px; height: 36px; }
.doc .mark b { font-size: 1.5rem; }
.doc .switch {
  font-size: .9rem; font-weight: 700; padding: 6px 16px; border-radius: 999px;
  border: 1px solid var(--hairline); color: var(--brand-text); text-decoration: none;
}
.doc h1 { margin: 22px 0 4px; font-size: 1.7rem; }
.doc .meta { margin: 0 0 8px; color: var(--muted); font-size: .9rem; }
.doc h2 { margin: 30px 0 6px; font-size: 1.2rem; line-height: 1.5; }
.doc p, .doc li { line-height: 1.8; }
.doc p { margin: 10px 0; }
.doc ul, .doc ol { margin: 8px 0; padding-inline-start: 1.4em; }
.doc li + li { margin-top: 6px; }
.doc a { color: var(--brand-text); }
.doc .toc { margin: 18px 0 6px; padding: 14px 18px; border-radius: 20px; background: var(--canvas); }
.doc .toc p { margin: 0 0 4px; font-weight: 700; }
.doc .toc li + li { margin-top: 2px; }
.doc section { scroll-margin-top: 16px; }
.ltr { direction: ltr; unicode-bidi: isolate; }
.doc code {
  font: .92em/1.4 ui-monospace, "SF Mono", Menlo, Consolas, monospace; padding: 1px 6px;
  border-radius: 6px; background: var(--canvas); white-space: nowrap;
}
.doc .contact { margin-top: 32px; padding: 16px 10px; border-radius: 20px; border: 1px dashed var(--hairline); text-align: center; }
.doc .contact p { margin: 0; color: var(--muted); }
.doc .contact .btn { margin-top: 12px; padding: 12px 14px; font-size: .95rem; }
.doc .legal-links { margin-top: 18px; }
`;

const COPY_SCRIPT = `<script>
if (/Android/i.test(navigator.userAgent)) {
  document.querySelectorAll('[data-android]').forEach(function (a) {
    a.setAttribute('href', a.getAttribute('data-android'));
  });
}
document.querySelectorAll('[data-copy]').forEach(function (b) {
  b.addEventListener('click', function () {
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText(b.getAttribute('data-copy')).then(function () {
      b.textContent = b.getAttribute('data-done');
    }, function () {});
  });
});
</script>`;

function storeButtons(locale: Locale, env: PageEnv): string {
  return env.stores
    .map(
      (s) =>
        `<a class="btn store" href="${escapeHtml(s.href)}">${say(locale, `store.${s.kind}`)}</a>`,
    )
    .join('\n');
}

function getSection(
  locale: Locale,
  env: PageEnv,
  after?: LinkKey,
  lead = true,
): string {
  if (!env.stores.length) return '';
  return `<section class="get">
${lead ? `<p>${say(locale, 'get')}</p>` : ''}
${storeButtons(locale, env)}
${after ? `<p class="after">${say(locale, after)}</p>` : ''}
</section>`;
}

interface Shell {
  title: string;
  description: string;
  path: string;
  body: string;
  /** The share pages stay out of search results; the legal pages do not. */
  index?: boolean;
  script?: boolean;
  /** A long, start-aligned document instead of the centred card. */
  doc?: boolean;
  /** Markup placed opposite the brand mark, in a row with it. */
  top?: string;
  /**
   * Safari's app banner hands the page's URL to the app, so it stays off
   * pages whose paths the app does not claim.
   */
  banner?: boolean;
}

function shell(locale: Locale, env: PageEnv, page: Shell): string {
  const brand = say(locale, 'brand');
  const url = env.linkBase ? `${env.linkBase}${page.path}` : undefined;
  const banner =
    env.appStoreId && page.banner !== false
      ? `<meta name="apple-itunes-app" content="app-id=${escapeHtml(env.appStoreId)}${url ? `, app-argument=${escapeHtml(url)}` : ''}">`
      : '';
  const mark = `<a class="mark" href="/" aria-label="${brand}">${MARK}<b>${brand}</b></a>`;
  return `<!doctype html>
<html lang="${locale}" dir="${isRtl(locale) ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${page.index ? '' : '<meta name="robots" content="noindex">'}
<title>${page.title}</title>
<meta name="description" content="${page.description}">
<meta name="theme-color" content="${BRAND.teal}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${brand}">
<meta property="og:title" content="${page.title}">
<meta property="og:description" content="${page.description}">
<meta property="og:locale" content="${locale.replace('-', '_')}">
${url ? `<meta property="og:url" content="${escapeHtml(url)}">` : ''}
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${page.title}">
<meta name="twitter:description" content="${page.description}">
${banner}
<link rel="icon" type="image/svg+xml" href="${FAVICON}">
<style>${STYLE}</style>
</head>
<body>
<main${page.doc ? ' class="doc"' : ''}>
${page.top ? `<div class="top">${mark}${page.top}</div>` : mark}
${page.body}
</main>
${page.script ? COPY_SCRIPT : ''}
</body>
</html>
`;
}

/** The page behind a share link opened in a browser. */
export function invitePage(
  locale: Locale,
  env: PageEnv,
  page: InvitePage,
): string {
  if (page.state === 'ended') {
    const title = say(locale, 'ended.title');
    const body = say(locale, ENDED[page.kind]);
    return shell(locale, env, {
      title,
      description: body,
      path: page.path,
      body: `<h1>${title}</h1>
<p class="sub">${body}</p>
${getSection(locale, env, undefined, false)}`,
    });
  }
  const android = page.androidUrl
    ? ` data-android="${escapeHtml(page.androidUrl)}"`
    : '';
  const open = `<a class="btn open" href="${escapeHtml(page.appUrl)}"${android}>${say(locale, 'open')}</a>`;
  const desktop = `<p class="desktop">${say(locale, 'desktop')}</p>`;
  if (page.kind === 'd') {
    const headline = page.dare
      ? say(locale, 'dare.title', {
          name: page.dare.name,
          game: page.dare.game,
        })
      : say(locale, 'dare.any');
    const line = page.dare
      ? say(locale, 'dare.score', { score: page.dare.score })
      : say(locale, 'tagline');
    return shell(locale, env, {
      title: headline,
      description: line,
      path: page.path,
      script: true,
      body: `<h1>${headline}</h1>
<p class="sub">${line}</p>
${desktop}
${open}
${getSection(locale, env, 'dare.after_install')}`,
    });
  }
  if (page.kind === 'f') {
    const headline = page.inviter
      ? say(locale, 'friend.invited_by', { name: page.inviter })
      : say(locale, 'friend.invited');
    return shell(locale, env, {
      title: headline,
      description: say(locale, 'tagline'),
      path: page.path,
      script: true,
      body: `<h1>${headline}</h1>
${desktop}
${open}
${getSection(locale, env, 'friend.after_install')}`,
    });
  }
  const headline = page.inviter
    ? say(locale, 'room.invited_by', { name: page.inviter })
    : say(locale, 'room.invited');
  const lines = [
    page.title
      ? say(locale, 'room.titled', { title: page.title })
      : page.host
        ? say(locale, 'room.hosted_by', { name: page.host })
        : '',
    page.quiz ? say(locale, 'room.quiz', { title: page.quiz }) : '',
  ].filter(Boolean);
  const code = escapeHtml(page.code);
  return shell(locale, env, {
    title: headline,
    description: [...lines, say(locale, 'tagline')].join(' · '),
    path: page.path,
    script: true,
    body: `<h1>${headline}</h1>
${lines.map((l) => `<p class="sub">${l}</p>`).join('\n')}
${desktop}
${open}
<div class="code">
<span>${say(locale, 'room.code')}</span>
<output>${code}</output>
<button type="button" data-copy="${code}" data-done="${say(locale, 'copied')}">${say(locale, 'copy')}</button>
</div>
${getSection(locale, env, 'room.after_install')}`,
  });
}

/**
 * Where a hosted checkout leaves the buyer: what happened, in words, and the
 * button back into the app. Nothing from the provider's address is shown.
 */
export function billingReturnPage(
  locale: Locale,
  env: PageEnv,
  outcome: CheckoutReturn,
  appUrl: string,
): string {
  const title = say(locale, `billing.${outcome}.title`);
  const body = say(locale, `billing.${outcome}.body`);
  return shell(locale, env, {
    title,
    description: body,
    path: '/billing/return',
    banner: false,
    body: `<h1>${title}</h1>
<p class="sub">${body}</p>
<a class="btn open" href="${escapeHtml(appUrl)}">${say(locale, 'open')}</a>`,
  });
}

/** A share path that cannot be one of ours. Nothing from the request is shown. */
export function badLinkPage(locale: Locale, env: PageEnv): string {
  const title = say(locale, 'bad.title');
  const body = say(locale, 'bad.body');
  return shell(locale, env, {
    title,
    description: body,
    path: '/',
    body: `<h1>${title}</h1>
<p class="sub">${body}</p>
${getSection(locale, env, undefined, false)}`,
  });
}

/** `?lang=` on the links between the legal pages, so a chosen language sticks. */
const legalHref = (kind: LegalPageKind, lang?: string) =>
  `/${kind}${lang ? `?lang=${lang}` : ''}`;

function legalLinks(locale: Locale, lang?: string): string {
  const ui = LEGAL_UI[legalLang(locale)];
  return `<nav class="legal-links">
${LEGAL_PAGES.map((kind) => `<a href="${legalHref(kind, lang)}">${escapeHtml(ui.pages[kind])}</a>`).join('\n')}
</nav>`;
}

const EMAIL_LINK = `<a class="ltr" href="mailto:${LAMMA_SUPPORT_EMAIL}">${LAMMA_SUPPORT_EMAIL}</a>`;
const TANZIL_LINK = `<a class="ltr" href="${QURAN_TEXT_CREDIT.url}">tanzil.net</a>`;

/** Escapes the copy, then turns its few marks into markup (see `LegalBlock`). */
function legalText(text: string, locale: Locale): string {
  const ui = LEGAL_UI[legalLang(locale)];
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/\{email\}/g, EMAIL_LINK)
    .replace(/\{tanzil\}/g, TANZIL_LINK)
    .replace(/\{phrase\}/g, `<code class="ltr">${DELETE_ACCOUNT_PHRASE}</code>`)
    .replace(
      /\{(privacy|terms|support)\}/g,
      (_, kind: LegalPageKind) =>
        `<a href="${legalHref(kind, locale)}">${escapeHtml(ui.pages[kind])}</a>`,
    );
}

function legalBlocks(blocks: readonly LegalBlock[], locale: Locale): string {
  return blocks
    .map((block) =>
      typeof block === 'string'
        ? `<p>${legalText(block, locale)}</p>`
        : `<ul>\n${block.map((item) => `<li>${legalText(item, locale)}</li>`).join('\n')}\n</ul>`,
    )
    .join('\n');
}

/**
 * `/privacy`, `/terms` and `/support`: Egyptian Arabic for both Arabic
 * locales, English otherwise, with a link to the other language.
 */
export function legalPage(
  locale: Locale,
  env: PageEnv,
  kind: LegalPageKind,
): string {
  const lang = legalLang(locale);
  const doc = LEGAL[kind][lang];
  const ui = LEGAL_UI[lang];
  const title = escapeHtml(doc.title);
  const contents = doc.contents
    ? `<nav class="toc" aria-label="${escapeHtml(ui.contents)}">
<p>${escapeHtml(ui.contents)}</p>
<ol>
${doc.sections.map((s) => `<li><a href="#${s.id}">${escapeHtml(s.heading)}</a></li>`).join('\n')}
</ol>
</nav>`
    : '';
  const sections = doc.sections
    .map(
      (s) => `<section id="${s.id}">
<h2>${escapeHtml(s.heading)}</h2>
${legalBlocks(s.body, locale)}
</section>`,
    )
    .join('\n');
  return shell(locale, env, {
    title: `${title} · ${say(locale, 'brand')}`,
    description: escapeHtml(doc.description),
    path: `/${kind}${lang === 'en' ? '?lang=en' : ''}`,
    index: true,
    doc: true,
    banner: false,
    top: `<a class="switch" href="${legalHref(kind, ui.switchLang)}" hreflang="${ui.switchLang}" lang="${ui.switchLang}">${escapeHtml(ui.switchLabel)}</a>`,
    body: `<h1>${title}</h1>
<p class="meta">${escapeHtml(ui.updated)} <time datetime="${LEGAL_UPDATED}">${escapeHtml(ui.date)}</time></p>
${legalBlocks(doc.intro, locale)}
${contents}
${sections}
<aside class="contact">
<p>${escapeHtml(ui.contact)}</p>
<a class="btn open ltr" href="mailto:${LAMMA_SUPPORT_EMAIL}">${LAMMA_SUPPORT_EMAIL}</a>
</aside>
${legalLinks(locale, locale)}`,
  });
}
