# site/

The static files of Lamma's landing page (`GET /` on the link host), served at `/site/…` by
`configureApp` in `src/main.ts`. The page itself is rendered by `src/app-link/landing/`: the copy
in both languages is `landing.copy.ts`, the markup `landing.page.ts`. `nest build` copies this
folder to `dist/site` (`nest-cli.json`).

`npm run landing:preview` shows the page without a database (http://127.0.0.1:4780, `?lang=en`).

`mail/` is not the page's: it holds the pictures the emails show (`src/mail/mail-layout.ts`), asked
for by mail apps from `APP_LINK_BASE`. `npm run mail:preview` shows every email with them
(http://127.0.0.1:4781, `?lang=ar` or `?lang=en`).

| Path | What | From |
|---|---|---|
| `landing.css`, `landing.js` | The page's styles and behaviour, written by hand. No build step. | this repo |
| `img/screen-*.webp`, `emoji/`, `cat/`, `img/mark.*`, `img/favicon.png`, `img/icon-180.png` | App screens, Fluent emoji, Nour's animations, the mark | `npm run landing:assets -- ../Lamma-flutter` |
| `mail/nour-*.gif`, `mail/mark.png` | One email banner per mood of Nour (600x264, drawn from `cat/*.json` on the night pane) and the mark as PNG | `npm run mail:assets` (needs Chrome and ffmpeg) |
| `img/og.jpg`, `img/nour.webp` | The share preview (1200x630) and a still of Nour's idle animation, taken once in a browser | by hand |
| `fonts/` | Baloo Bhaijaan 2 and Readex Pro, variable, Arabic and Latin subsets | `@fontsource-variable/*` 5.3.0 (OFL-1.1) |
| `vendor/gsap.min.js`, `vendor/ScrollTrigger.min.js` | GSAP 3.15.1 | npm `gsap` (GreenSock standard licence, free for this use) |
| `vendor/lottie_light.min.js` | lottie-web 5.13.0, SVG renderer only | npm `lottie-web` (MIT) |

Licences of the pictures: the emoji are Microsoft Fluent Emoji (MIT); the cat animations are from
LottieFiles under the Lottie Simple License (`cat/CREDITS.md`).

A URL the page writes carries a hash of its file (`?v=…`), so browsers keep those files for a year
and still pick up a change on the next deploy. The fonts are named from the stylesheet without a
hash: a changed font needs a new file name.

Files under `mail/` and `fonts/` are served to every origin (`siteHeaders` in
`src/app-link/landing/landing.assets.ts`): a mail app loads them from an origin of its own, and
helmet's same-origin resource policy would make Apple Mail drop them. An email names a picture
with its hash too, but a sent email keeps its URL for good: change a banner in place, never
rename or delete one.

The store buttons are placeholders until `APP_STORE_URL` and `PLAY_STORE_URL` are set
(`deploy/box/env.prod`); each turns into the real link by itself.
