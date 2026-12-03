import { isRtl, Locale } from '../../i18n';
import { LEGAL_PAGES, LEGAL_UI, legalLang } from '../app-link.legal';
import { escapeHtml, PageEnv, Store } from '../app-link.pages';
import {
  LANDING,
  LandingCopy,
  QUESTIONS_FLOOR,
  StoreKind,
} from './landing.copy';

/** Turns a path under `site/` into the URL the page asks for it by. */
export type AssetUrl = (path: string) => string;

const NIGHT = '#0B3B36';

/** Every app screen is rendered at the same size (`tools/landing/build-assets.mjs`). */
const SCREEN = { width: 660, height: 1435 };

const e = escapeHtml;

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (_, key: string) => String(vars[key] ?? ''));

/** JSON for a `<script type="application/json">`: `<` cannot end the element early. */
const json = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

function phone(asset: AssetUrl, screen: string, alt: string, extra = '') {
  return `<figure class="phone${extra ? ` ${extra}` : ''}"><img src="${asset(`img/screen-${screen}.webp`)}" width="${SCREEN.width}" height="${SCREEN.height}" alt="${e(alt)}" loading="lazy" decoding="async"></figure>`;
}

const emoji = (asset: AssetUrl, code: string, size: number) =>
  `<img class="emoji" src="${asset(`emoji/${code}.webp`)}" width="${size}" height="${size}" alt="" loading="lazy" decoding="async">`;

/** Nour's place: a still of the idle animation's first frame, which the animation then takes over. */
const cat = (asset: AssetUrl, extra = '') =>
  `<div class="cat${extra ? ` ${extra}` : ''}" data-cat aria-hidden="true"><img src="${asset('img/nour.webp')}" width="320" height="242" alt="" loading="lazy" decoding="async"></div>`;

const ARROW = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 20h14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/**
 * The two store buttons, always both. A store whose link is not set yet is a
 * placeholder that says so when pressed, and turns into the link by itself
 * once `APP_STORE_URL` or `PLAY_STORE_URL` is.
 */
function stores(c: LandingCopy, env: PageEnv): string {
  const slot = (kinds: StoreKind[], fallback: StoreKind) => {
    const store: Store | undefined = env.stores.find((s) =>
      kinds.includes(s.kind),
    );
    const kind = store?.kind ?? fallback;
    const name = e(c.store.name[kind]);
    const label = (lead: string) =>
      `${ARROW}<span><small>${e(lead)}</small><b>${name}</b></span>`;
    return store
      ? `<a class="store" href="${e(store.href)}" rel="noopener">${label(c.store.lead[kind])}</a>`
      : `<a class="store is-soon" href="#get" data-soon="${name}">${label(c.store.soonLead)}</a>`;
  };
  return `<div class="stores">
${slot(['app_store', 'testflight'], 'app_store')}
${slot(['play'], 'play')}
</div>`;
}

function hero(c: LandingCopy, env: PageEnv, asset: AssetUrl, lang: string) {
  const soon = env.stores.length < 2;
  return `<section class="pane hero" data-hero>
<header class="nav">
<a class="brand" href="/${lang === 'en' ? '?lang=en' : ''}">${e(c.brand)}</a>
<nav>
<a class="nav-lang" href="/?lang=${c.nav.switchLang}" hreflang="${c.nav.switchLang}" lang="${c.nav.switchLang}">${e(c.nav.switchLabel)}</a>
<a class="btn btn--small" href="#get">${e(c.nav.get)}</a>
</nav>
</header>
<div class="hero-grid">
<div class="hero-text">
<h1>${c.hero.lines.map((line) => `<span class="line"><span>${e(line)}</span></span>`).join('')}</h1>
<p class="lede" data-rise>${e(c.hero.body)}</p>
<div data-rise>${stores(c, env)}</div>
${soon ? `<p class="soon-note" data-rise>${e(c.store.soonNote)}</p>` : ''}
</div>
<div class="hero-art">
<div class="glow" aria-hidden="true"></div>
<div class="mark" data-mark="${asset('img/mark.json')}"><img src="${asset('img/mark.webp')}" width="256" height="256" alt="${e(c.hero.markAlt)}" decoding="async"></div>
</div>
</div>
</section>`;
}

function demo(c: LandingCopy, asset: AssetUrl): string {
  const [choice, bool, typed] = c.demo.questions;
  const total = c.demo.questions.length;
  return `<section class="demo wrap" id="try" data-demo>
<div class="demo-side">
<h2>${e(c.demo.title)}</h2>
<p class="sub">${e(c.demo.body)}</p>
<div class="say">
${cat(asset)}
<p class="bubble" data-say aria-live="polite">${e(c.demo.hello)}</p>
</div>
</div>
<div class="quiz" data-quiz>
<div class="quiz-top">
<span data-progress>${e(fill(c.demo.progress, { n: 1, total }))}</span>
<span class="dots" aria-hidden="true">${'<i></i>'.repeat(total)}</span>
</div>
<div class="quiz-stack">
<div class="q is-on" data-q="choice" data-answer="${choice.answer}">
<h3>${e(choice.prompt)}</h3>
<div class="opts">
${choice.options.map((o, i) => `<button type="button" class="opt" data-i="${i}">${e(o)}</button>`).join('\n')}
</div>
</div>
<div class="q" data-q="bool" data-answer="${bool.answer}">
<h3>${e(bool.prompt)}</h3>
<div class="opts opts--two">
<button type="button" class="opt" data-v="true">${e(c.demo.trueLabel)}</button>
<button type="button" class="opt" data-v="false">${e(c.demo.falseLabel)}</button>
</div>
</div>
<div class="q" data-q="typed">
<h3><label for="typed-answer">${e(typed.prompt)}</label></h3>
<div class="typed">
<input id="typed-answer" type="text" inputmode="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" placeholder="${e(c.demo.typedPlaceholder)}">
</div>
<p class="hint">${e(c.demo.typedHint)}</p>
<button type="button" class="skip" data-skip>${e(c.demo.skip)}</button>
</div>
<div class="q q--end" data-q="end">
<div class="stars" aria-hidden="true">${'<i></i>'.repeat(total)}</div>
<p class="score" data-score></p>
<div class="end-actions">
<button type="button" class="btn btn--quiet" data-again>${e(c.demo.again)}</button>
<a class="btn btn--accent" href="#get">${e(c.demo.get)}</a>
</div>
</div>
</div>
</div>
</section>`;
}

function doors(c: LandingCopy, asset: AssetUrl): string {
  const door = (
    kind: 'solo' | 'party',
    screen: string,
    d: { name: string; body: string; alt: string },
  ) => `<article class="door door--${kind} pane${kind === 'party' ? ' pane--amber' : ''}">
<h3>${e(d.name)}</h3>
<p>${e(d.body)}</p>
${phone(asset, screen, d.alt)}
</article>`;
  return `<section class="doors-sec wrap">
<h2>${e(c.doors.title)}</h2>
<div class="doors" data-doors>
${door('solo', 'home', c.doors.solo)}
${door('party', 'party_scores', c.doors.party)}
</div>
</section>`;
}

function party(c: LandingCopy, asset: AssetUrl): string {
  return `<section class="pane pane--amber party" data-party>
<div class="party-head">
<h2>${e(c.party.title)}</h2>
<p class="sub">${e(c.party.body)}</p>
</div>
<div class="steps-view">
<ol class="steps">
${c.party.steps
  .map(
    (s, i) => `<li class="step">
${phone(asset, s.screen, s.alt)}
<div class="step-text">
<span class="num" aria-hidden="true">${i + 1}</span>
<h3>${e(s.title)}</h3>
<p>${e(s.body)}</p>
</div>
</li>`,
  )
  .join('\n')}
</ol>
</div>
<div class="rail" aria-hidden="true"><i></i></div>
</section>`;
}

function formats(c: LandingCopy, asset: AssetUrl): string {
  const [typed, globe, results] = c.formats.alts;
  return `<section class="formats wrap" data-formats>
<div class="formats-text">
<h2>${e(c.formats.title)}</h2>
<p class="sub">${e(c.formats.body)}</p>
<ul class="chips">
${c.formats.chips.map((chip) => `<li>${emoji(asset, chip.emoji, 28)}<span>${e(chip.label)}</span></li>`).join('\n')}
</ul>
</div>
<div class="fan">
${phone(asset, 'typed', typed, 'fan-a')}
${phone(asset, 'results', results, 'fan-c')}
${phone(asset, 'map', globe, 'fan-b')}
</div>
</section>`;
}

function topics(c: LandingCopy, asset: AssetUrl, lang: string): string {
  const count =
    lang === 'en'
      ? QUESTIONS_FLOOR.toLocaleString('en-US')
      : `${QUESTIONS_FLOOR / 1000} ألف`;
  const half = Math.ceil(c.topics.tiles.length / 2);
  const tile = (t: LandingCopy['topics']['tiles'][number]) =>
    `<li class="tile"><span class="cover cover--${t.hue}">${emoji(asset, t.emoji, 64)}</span><span>${e(t.label)}</span></li>`;
  // Each row is written twice so it still fills a wide screen as it slides; the copy is not read out.
  const row = (tiles: LandingCopy['topics']['tiles'], name: string) =>
    `<div class="row row--${name}"><ul>${tiles.map(tile).join('')}</ul><ul aria-hidden="true">${tiles.map(tile).join('')}</ul></div>`;
  return `<section class="topics" data-topics>
<div class="wrap">
<h2>${e(c.topics.title)}</h2>
<p class="sub">${e(fill(c.topics.body, { count }))}</p>
</div>
<div class="rows">
${row(c.topics.tiles.slice(0, half), 'a')}
${row(c.topics.tiles.slice(half), 'b')}
</div>
</section>`;
}

function nour(c: LandingCopy, asset: AssetUrl): string {
  const first = c.nour.moods[0];
  return `<section class="nour wrap" data-nour>
<div class="nour-text">
<h2>${e(c.nour.title)}</h2>
<p class="sub">${e(c.nour.body)}</p>
<div class="moods" role="group" aria-label="${e(c.nour.title)}">
${c.nour.moods.map((m, i) => `<button type="button" class="mood" data-mood="${m.mood}" data-line="${e(m.line)}" aria-pressed="${i === 0}">${e(m.label)}</button>`).join('\n')}
</div>
</div>
<div class="nour-stage">
<p class="bubble" data-nour-says aria-live="polite">${e(first.line)}</p>
${cat(asset, 'cat--big')}
</div>
</section>`;
}

function looks(c: LandingCopy, asset: AssetUrl): string {
  return `<section class="looks wrap" data-looks>
<div class="looks-text">
<h2>${e(c.looks.title)}</h2>
<p class="sub">${e(c.looks.body)}</p>
<div class="switch" role="group" aria-label="${e(c.looks.title)}">
<button type="button" data-look="classic" aria-pressed="true">${e(c.looks.classic)}</button>
<button type="button" data-look="blossom" aria-pressed="false">${e(c.looks.blossom)}</button>
</div>
</div>
<figure class="phone look-phone">
<img src="${asset('img/screen-home.webp')}" width="${SCREEN.width}" height="${SCREEN.height}" alt="${e(c.looks.alt)}" loading="lazy" decoding="async">
<img class="look-alt" src="${asset('img/screen-blossom_home.webp')}" width="${SCREEN.width}" height="${SCREEN.height}" alt="" loading="lazy" decoding="async">
</figure>
</section>`;
}

function promises(c: LandingCopy): string {
  return `<section class="promises wrap">
${c.promises.map((p) => `<div class="promise"><h3>${e(p.title)}</h3><p>${e(p.body)}</p></div>`).join('\n')}
</section>`;
}

function outro(
  c: LandingCopy,
  env: PageEnv,
  asset: AssetUrl,
  lang: 'ar' | 'en',
): string {
  const ui = LEGAL_UI[lang];
  const suffix = lang === 'en' ? '?lang=en' : '';
  return `<section class="pane outro" id="get" data-outro>
<div class="mark mark--outro" data-mark="${asset('img/mark.json')}"><img src="${asset('img/mark.webp')}" width="256" height="256" alt="" loading="lazy" decoding="async"></div>
<h2>${e(c.outro.title)}</h2>
<p class="lede">${e(c.outro.body)}</p>
${stores(c, env)}
${env.stores.length < 2 ? `<p class="soon-note">${e(c.store.soonNote)}</p>` : ''}
<footer>
<nav>
${LEGAL_PAGES.map((kind) => `<a href="/${kind}${suffix}">${e(ui.pages[kind])}</a>`).join('\n')}
</nav>
<p>${e(c.footer.rights)}</p>
</footer>
</section>`;
}

/**
 * The link host's root: Lamma's landing page. Egyptian Arabic for both Arabic
 * locales, English otherwise, like the legal pages; its styles, scripts and
 * pictures are the files under `site/`.
 */
export function landingPage(
  locale: Locale,
  env: PageEnv,
  asset: AssetUrl,
): string {
  const lang = legalLang(locale);
  const c = LANDING[lang];
  const rtl = isRtl(locale);
  const base = env.linkBase;
  const self = lang === 'en' ? '/?lang=en' : '/';
  const font = (family: string) =>
    `<link rel="preload" as="font" type="font/woff2" crossorigin href="/site/fonts/${family}-${rtl ? 'arabic' : 'latin'}-wght-normal.woff2">`;
  const [choice, , typed] = c.demo.questions;
  const data = {
    cats: Object.fromEntries(
      c.nour.moods.map((m) => [m.mood, asset(`cat/${m.mood}.json`)]),
    ),
    total: c.demo.questions.length,
    progress: c.demo.progress,
    hello: c.demo.hello,
    right: c.demo.right,
    wrong: c.demo.wrong,
    typedRight: c.demo.typedRight,
    boolAfter: c.demo.questions[1].after,
    choiceAnswer: choice.options[choice.answer],
    boolAnswers: { true: c.demo.trueLabel, false: c.demo.falseLabel },
    accept: typed.accept,
    shown: typed.shown,
    score: c.demo.score,
    perfect: c.demo.perfect,
    rematch: c.demo.rematch,
    soonToast: c.store.soonToast,
  };
  return `<!doctype html>
<html lang="${locale}" dir="${rtl ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${e(c.title)}</title>
<meta name="description" content="${e(c.description)}">
<meta name="theme-color" content="${NIGHT}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${e(c.brand)}">
<meta property="og:title" content="${e(c.title)}">
<meta property="og:description" content="${e(c.description)}">
<meta property="og:locale" content="${locale.replace('-', '_')}">
${
  base
    ? `<link rel="canonical" href="${e(base + self)}">
<link rel="alternate" hreflang="ar" href="${e(base)}/?lang=ar">
<link rel="alternate" hreflang="en" href="${e(base)}/?lang=en">
<link rel="alternate" hreflang="x-default" href="${e(base)}/">
<meta property="og:url" content="${e(base + self)}">
<meta property="og:image" content="${e(base)}/site/img/og.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${e(base)}/site/img/og.jpg">`
    : '<meta name="twitter:card" content="summary">'
}
<meta name="twitter:title" content="${e(c.title)}">
<meta name="twitter:description" content="${e(c.description)}">
${env.appStoreId ? `<meta name="apple-itunes-app" content="app-id=${e(env.appStoreId)}">` : ''}
<link rel="icon" type="image/png" href="${asset('img/favicon.png')}">
<link rel="apple-touch-icon" href="${asset('img/icon-180.png')}">
${font('baloo-bhaijaan-2')}
${font('readex-pro')}
<link rel="stylesheet" href="${asset('landing.css')}">
<script>
(function (d) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  d.classList.add('motion');
  // The page never stays hidden behind an entrance that did not start.
  setTimeout(function () { if (!window.lammaReady) d.classList.remove('motion'); }, 4000);
})(document.documentElement);
</script>
</head>
<body>
<main>
${hero(c, env, asset, lang)}
${demo(c, asset)}
${doors(c, asset)}
${party(c, asset)}
${formats(c, asset)}
${topics(c, asset, lang)}
${nour(c, asset)}
${looks(c, asset)}
${promises(c)}
${outro(c, env, asset, lang)}
</main>
<a class="btn btn--accent float-get" href="#get" data-float hidden>${e(c.nav.get)}</a>
<div class="toast" role="status" aria-live="polite" hidden></div>
<script type="application/json" id="landing-data">${json(data)}</script>
<script defer src="${asset('vendor/gsap.min.js')}"></script>
<script defer src="${asset('vendor/ScrollTrigger.min.js')}"></script>
<script defer src="${asset('vendor/lottie_light.min.js')}"></script>
<script defer src="${asset('landing.js')}"></script>
</body>
</html>
`;
}
