# site/

The static files of Lamma's landing page (`GET /` on the link host), served at `/site/…` by
`configureApp` in `src/main.ts`. The page itself is rendered by `src/app-link/landing/`: the copy
in both languages is `landing.copy.ts`, the markup `landing.page.ts`. `nest build` copies this
folder to `dist/site` (`nest-cli.json`).

`npm run landing:preview` shows the page without a database (http://127.0.0.1:4780, `?lang=en`).

| Path | What | From |
|---|---|---|
| `landing.css`, `landing.js` | The page's styles and behaviour, written by hand. No build step. | this repo |
| `img/screen-*.webp`, `emoji/`, `cat/`, `img/mark.*`, `img/favicon.png`, `img/icon-180.png` | App screens, Fluent emoji, Nour's animations, the mark | `npm run landing:assets -- ../Lamma-flutter` |
| `img/og.jpg`, `img/nour.webp` | The share preview (1200x630) and a still of Nour's idle animation, taken once in a browser | by hand |
| `fonts/` | Baloo Bhaijaan 2 and Readex Pro, variable, Arabic and Latin subsets | `@fontsource-variable/*` 5.3.0 (OFL-1.1) |
| `vendor/gsap.min.js`, `vendor/ScrollTrigger.min.js` | GSAP 3.15.1 | npm `gsap` (GreenSock standard licence, free for this use) |
| `vendor/lottie_light.min.js` | lottie-web 5.13.0, SVG renderer only | npm `lottie-web` (MIT) |

Licences of the pictures: the emoji are Microsoft Fluent Emoji (MIT); the cat animations are from
LottieFiles under the Lottie Simple License (`cat/CREDITS.md`).

A URL the page writes carries a hash of its file (`?v=…`), so browsers keep those files for a year
and still pick up a change on the next deploy. The fonts are named from the stylesheet without a
hash: a changed font needs a new file name.

The store buttons are placeholders until `APP_STORE_URL` and `PLAY_STORE_URL` are set
(`deploy/box/env.prod`); each turns into the real link by itself.
