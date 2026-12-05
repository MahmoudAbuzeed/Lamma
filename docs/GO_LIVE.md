# Going live: backend

What has to be true before real players use this API, and what the code already enforces.
The infrastructure itself (`architecto-infra/live/lamma-prod`) is written but not applied; this
page covers everything else.

## What the service refuses to start without

With `NODE_ENV=production` (the Docker image sets it), startup fails with the name of the first
variable that is missing or still a development value (`src/config/env.validation.ts`):

| Variable | Rule in production | Why |
|---|---|---|
| `API_PUBLIC_URL`, `OAUTH_ISSUER` | https, a real host | Token issuer and media links; `localhost` would be baked into every token |
| `APP_LINK_BASE` | https, a real host | Every invite link shared over WhatsApp starts with it |
| `RESEND_API_KEY` or `SMTP_HOST`, `MAIL_FROM` | one transport set (Resend wins); the sender is on a real domain verified at the provider | Without a transport, sign-up codes are written to the log and never arrive |
| `IDENTITY_HASH_PEPPER` | at least 32 characters | Stored identity hashes depend on it; it cannot be added or changed later |
| `S3_BUCKET` | set | The local-disk driver is refused in production, so no bucket means no uploads |
| `DATABASE_URL`, `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY` | set (every environment) | |

`localhost`, loopback addresses, `example.com`, `*.example`, `*.test`, `*.local` and anything
containing `CHANGE-ME` count as development values, so the placeholders in the infra `env.hcl`
are caught.

S3 needs no access keys on ECS: with a bucket and no `S3_ACCESS_KEY_ID`, the SDK uses the task
role. Static keys are still honoured for the S3 mock and other hosts.

AI, speech, LiveKit, push and payments stay optional. Without their keys the features answer 503
or stay hidden, which the apps treat as a normal state.

## Invite links that open the app

The API serves the link host (`APP_LINK_BASE`) at the root of the host, outside `/api`:

| Path | Needs | Serves |
|---|---|---|
| `/.well-known/apple-app-site-association` | `APPLE_TEAM_ID`, `APPLE_BUNDLE_ID` (comma-separated for several apps) | iOS universal links for `/r/*` and `/f/*` |
| `/.well-known/assetlinks.json` | `ANDROID_PACKAGE_NAME`, `ANDROID_CERT_SHA256` (comma-separated) | Android app links |
| `/r/<code>`, `/f/<code>` | optional `APP_STORE_URL`, `PLAY_STORE_URL` | A page for a browser: who invited, the room code to copy, `lamma://…`, the stores; "this invite has ended" for a closed room or an expired link (404) |
| `/` | optional `APP_STORE_URL`, `PLAY_STORE_URL` | Lamma's landing page, with its files under `/site/` (`site/README.md`). A store whose URL is not set shows as a "soon" placeholder and becomes the link once it is. `?lang=ar` or `?lang=en` picks the language. The API's own root stays `GET /api` |

The Apple file is 404 until its variables are set; `assetlinks.json` is an empty list until the
Android ones are. `APP_STORE_URL` may be a public TestFlight link before release; an App Store
link (`…/id<number>`) also turns on Safari's smart app banner. The pages follow the browser's
language (Egyptian for `ar-EG`, fusha for other Arabic, English otherwise; the room's language
when a link-preview crawler sends none; the landing page is Egyptian for every Arabic reader). Point the link host's DNS at the same
load balancer as the API, with a certificate that covers it. Apple fetches the association file
through its CDN and caches it, so set it up before the app is submitted.

## Before the first deploy

1. Choose the domain. Fill `env.hcl` in the infra repo (`api_host`, `ws_host`, `app_link_base`,
   certificate, hosted zone) and add `APPLE_TEAM_ID`, `ANDROID_PACKAGE_NAME`,
   `ANDROID_CERT_SHA256`, `APP_STORE_URL` and `PLAY_STORE_URL` to the service environment in
   `ecs/terragrunt.hcl`; set `MAIL_FROM` there to a sender on the domain.
2. Put the secrets in Secrets Manager (`lamma/prod`): a fresh RS256 key pair
   (`npm run gen:jwt-keys`), `IDENTITY_HASH_PEPPER` (`openssl rand -hex 32`), `DATABASE_URL`,
   `RESEND_API_KEY` (the sending domain verified at Resend: infra `prod/resend` stack) or SMTP
   credentials, and the provider keys you
   have (Anthropic, Azure Speech, LiveKit, Firebase, Sentry).
3. Sign-in: `APPLE_BUNDLE_ID` (and `APPLE_CLIENT_ID` if a web client exists) for Sign in with
   Apple; the Google client ids for each platform (OAuth clients made in Google Cloud Console;
   Firebase Authentication is not used).
4. Run `tools/smoke-real-services.ts` once with the real provider keys (see `docs/TODO.md` §7):
   the AI, speech and push paths have only ever run against fakes.
5. Apply the infra, then run the `Deploy Backend` workflow. The container applies migrations and
   runs the compiled seed (`node dist/prisma/seed.js`) on start: flags, categories, modes,
   badges, system users and the launch catalogue (`content/catalog`, its pictures stored in the
   S3 bucket under `catalog/`). Dev users and fixture quizzes are never seeded in production. A
   failed seed is logged as `SEED FAILED` and does not stop the API, so read the first start's log.
   Re-deploying with edited catalogue files publishes a new version of each changed quiz and never
   touches a quiz's status, which curators own once it is live.
6. Check `GET /api/health` (`status: ok`), then the two `/.well-known` files on the link host.
7. Create the first admin: register through the app, then set `isAdmin` on that row. Admins of
   the Architecto web app need no Lamma account: with `ARCHITECTO_JWKS_URL` and
   `ARCHITECTO_ISSUER` set (`deploy/box/env.prod`) and `CORS_ORIGINS` listing the Architecto
   origins, they open `/admin/lamma` there. Deploy Architecto's backend (its
   `POST /api/admin/lamma/token`) before this service, and its frontend (`VITE_LAMMA_API_URL`) last.

## Launch perks

Nothing is sold at launch. Two paid-plan perks are open to everyone meanwhile, and the app labels
them "free for now":

- `LAUNCH_PERKS=biggerRooms,creatorAnalytics` in `deploy/box/env.prod`: the seed creates one
  `free` × capability row per key, once. It never updates a row, so a perk an admin turned off
  stays off on the next deploy.
- `ROOM_PLAYER_CEILING=30` there too: every host can now open a room with no player limit, and
  such a room was never load-tested above 12. Raise it after the load test.
- To close or open a perk without a deploy: `PUT /api/admin/billing/capabilities/free/:key
  { enabled }` (in effect within 30 s).
- What players use meanwhile: `GET /api/admin/analytics/monetization?days=28` (hosting habits,
  table sizes, AI use and its token cost by purpose, players' packs, calls, streaks, players by
  country). It is what decides which perk to sell and at what price.

## Decide before selling Pro

- The `subscription`, `payment_revenuecat`, `payment_paymob`, `coins_store`, `gifting` and
  `ai_packs` flags are seeded off. Nothing can be bought until they are turned on.
- A room with no player limit has never been load-tested at its ceiling (`ROOM_PLAYER_CEILING`,
  default 100, 30 in production for now); `tools/load/k6-live.js` stops at 12 players per room.
- Store setup, once: the products in App Store Connect (Pro monthly and yearly in one
  subscription group, a pass per length) and the same ids in `RC_PRO_MONTHLY_PRODUCT_ID`,
  `RC_PRO_ANNUAL_PRODUCT_ID`, `RC_PASS_3D_PRODUCT_ID`, `RC_PASS_7D_PRODUCT_ID`,
  `RC_PASS_14D_PRODUCT_ID`; a RevenueCat project whose webhook posts to
  `https://<api host>/api/subscription/webhook/revenuecat` with the value of
  `REVENUECAT_WEBHOOK_SECRET` as its Authorization header; `REVENUECAT_SECRET_API_KEY` so
  `subscription/sync` can read a customer (restore, late webhooks). Turn on the App Store billing
  grace period: a failed renewal then keeps Pro while the store retries the card.
- Try it before anyone else can: `PUT /api/admin/billing/users/:id/preview { enabled: true }`
  offers the store to that account while the flags are off. Use it for testers and for the App
  Review account (name it in the review notes). Sandbox and TestFlight purchases grant real Pro on
  this server; `GET /api/admin/billing/events` shows each event, its `environment` and what was
  done with it, including events that matched no user or product.
- On the day: tell players two weeks ahead, grant early players their months
  (`POST /api/admin/billing/users/:id/grant-days`), close the launch perks (above), then turn the
  flags on. With `subscription` on, creator analytics lock for whoever no longer holds
  `creatorAnalytics`.

## Known and accepted for launch

- Node 20 and Prisma 5.22. Both work; Node 20 is past its end of life and the AWS SDK will ask
  for Node 22 from January 2027. Upgrade on a branch with `npm run test:all` (Prisma 5 → 6 → 7 is
  described in `docs/ARCHITECTURE.md` §10).
- `/api/docs` (Swagger) is public. It describes routes, not data.
- `POST /quizzes/:id/check` reveals the answer to a wrong attempt (`docs/TODO.md` §12).
