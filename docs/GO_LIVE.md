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

AI, speech, LiveKit, push, payments and phone sign-in stay optional. Without their keys the
features answer 503 or stay hidden, which the apps treat as a normal state.

## Invite links that open the app

The API serves the link host (`APP_LINK_BASE`) at the root of the host, outside `/api`:

| Path | Needs | Serves |
|---|---|---|
| `/.well-known/apple-app-site-association` | `APPLE_TEAM_ID`, `APPLE_BUNDLE_ID` (comma-separated for several apps) | iOS universal links for `/r/*`, `/f/*` and `/d/*` |
| `/.well-known/assetlinks.json` | `ANDROID_PACKAGE_NAME` (`app.lamma.lammah`), `ANDROID_CERT_SHA256` (SHA-256 fingerprints, comma-separated) | Android app links |
| `/r/<code>`, `/f/<code>` | optional `APP_STORE_URL`, `PLAY_STORE_URL` | A page for a browser: who invited, the room code to copy, `lamma://…`, the stores; "this invite has ended" for a closed room or an expired link (404) |
| `/` | optional `APP_STORE_URL`, `PLAY_STORE_URL` | Lamma's landing page, with its files under `/site/` (`site/README.md`). A store whose URL is not set shows as a "soon" placeholder and becomes the link once it is. `?lang=ar` or `?lang=en` picks the language. The API's own root stays `GET /api` |
| `/billing/return` | `PAYMOB_HMAC_SECRET` to word the outcome | Where a hosted checkout sends the buyer when it ends (the server gives Paymob this address with every checkout): what happened, and one button, `lamma://plans`. The outcome is read from Paymob's signed redirect, so an address anybody typed gets a page that promises nothing. The page grants nothing: the webhook does |

The Apple file is 404 until its variables are set; `assetlinks.json` is an empty list until the
Android ones are. `APP_STORE_URL` may be a public TestFlight link before release; an App Store
link (`…/id<number>`) also turns on Safari's smart app banner. The pages follow the browser's
language (Egyptian for `ar-EG`, fusha for other Arabic, English otherwise; the room's language
when a link-preview crawler sends none; the landing page is Egyptian for every Arabic reader). Point the link host's DNS at the same
load balancer as the API, with a certificate that covers it. Apple fetches the association file
through its CDN and caches it, so set it up before the app is submitted.

## The apps' identifiers

The two apps do not share an identifier, and each service is bound to one of them:

| | iOS | Android (Google Play and Huawei AppGallery, one build) |
|---|---|---|
| Identifier | bundle id `app.lamma.lamma`, team `QD4C9C7B75` | package `app.lamma.lammah` (the app's `applicationId`; its Kotlin namespace is still `app.lamma.lamma`) |
| Here | `APPLE_BUNDLE_ID`, `APPLE_TEAM_ID`: the audience of Sign in with Apple and the app in `apple-app-site-association` | `ANDROID_PACKAGE_NAME`, `ANDROID_CERT_SHA256`: the app in `assetlinks.json`. Nothing else in this server reads the package |
| Google sign-in | The token names the iOS client (`GOOGLE_IOS_CLIENT_ID`) | The token names the web client (`GOOGLE_CLIENT_ID`, the app's `GOOGLE_SERVER_CLIENT_ID`), whatever the package. Google gives the app a token only when an **Android** OAuth client exists in the same Google Cloud project (`lamma-516811`, number `847261472007`) for the package and the SHA-1 of the certificate the installed build is signed with: one client per distinct store certificate. Without it the sign-in fails on the device as a configuration error (the SDK the app uses, Credential Manager, words it as "Developer console is not set up correctly"; the older one as `DEVELOPER_ERROR`, code 10) and this server sees no request |
| Push | APNs through FCM | FCM. A device without Google Play services (Huawei) registers no token and is told over the socket only |
| Store purchases | RevenueCat, App Store products | RevenueCat, Google Play products (`RC_ANDROID_…`). Huawei AppGallery has no store here: nothing is sold in that build |

Both apps are registered in the Firebase project `lamma-1af5c`; `FIREBASE_SERVICE_ACCOUNT_B64`
must be a service account of that project, and the service says which at start
(`Push goes through Firebase project …`). A message carries no package restriction, so one
service account reaches every app of the project. A refused Google token is logged with its
reason and the clients it names (`Google ID token refused: … (aud …, azp …)`): `aud` must be
one of the configured ids, and `azp` on Android is the Android client that matched the build.

The OAuth clients of `lamma-516811` (Google Auth Platform → Clients) as of 2026-12-14. Only
the first two are audiences here; an Android client is matched by Google on the device and is
never configured in this server:

| Client | Type | For |
|---|---|---|
| Lamma backend (web) `847261472007-dssr…` | Web | `GOOGLE_CLIENT_ID`; the app's `GOOGLE_SERVER_CLIENT_ID` on both platforms |
| Lamma iOS `847261472007-a64g…` | iOS | `GOOGLE_IOS_CLIENT_ID`; bundle `app.lamma.lamma` |
| Lamma Android lammah (release key) `847261472007-c00j…` | Android | `app.lamma.lammah` signed with the app's release key (SHA-1 `BE:B0:6E:…:C3:01`): a release APK installed by hand, and a store that delivers that key |
| Lamma Android lammah (debug key, Mahmoud's Mac) `847261472007-ir93…` | Android | `app.lamma.lammah` debug builds from that machine (SHA-1 `18:91:3A:…:B0:FF`) |
| Lamma Android (debug key, Mahmoud's Mac) `847261472007-ga0j…` | Android | the package before the rename, `app.lamma.lamma`; nothing built today uses it |

A build installed from Google Play is signed with Play's app signing key, which is the release
key only when that key was given to Play. When it is another one, the Play build needs a
fourth Android client with that key's SHA-1, and until then Google sign-in fails there as the
configuration error above while the same APK installed by hand signs in.

`ANDROID_CERT_SHA256` takes SHA-256 fingerprints, not the SHA-1 the Google OAuth client takes:
list every certificate a store delivers the app signed with (Play Console → App integrity →
App signing key certificate; AppGallery Connect → App Signing), comma-separated. The Android
app opens invites through `lamma://` today; `assetlinks.json` starts to matter when it adds a
verified `https` link filter for the link host.

Renaming the Android package changes none of the keys above but those two. The sign-in codes
carry no app hash yet: SMS autofill (the 11-character SMS Retriever hash) and WhatsApp's
one-tap button are both computed from the package and the signing certificate, so they are
set for `app.lamma.lammah` when they are added.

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
   Apple, and the team's Sign in with Apple key ("Sign in with Apple: the key" below); the
   Google web and iOS client ids (OAuth clients made in Google Cloud Console;
   Firebase Authentication is not used), and an Android OAuth client per store signing
   certificate, which this server is not told ("The apps' identifiers").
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

## Sign in with Apple: the key

The identity token alone signs a player in, and needs only `APPLE_BUNDLE_ID`. Two things need
the team's Sign in with Apple key as well: trading a sign-in's authorization code for Apple's
refresh token, and revoking that token when the account is deleted, which App Review asks for
(guideline 5.1.1(v)).

| Where | What |
|---|---|
| `deploy/box/env.prod` | `APPLE_TEAM_ID`, `APPLE_BUNDLE_ID`, `APPLE_KEY_ID` (the key's id, shown beside it in Apple Developer → Keys; public) |
| the `lamma/prod` secret | `APPLE_PRIVATE_KEY`: the `.p8` file, base64 on one line (`base64 -i AuthKey_<id>.p8 \| tr -d '\n'`). Apple lets a key be downloaded once, so keep the file somewhere safe besides |

The secret is read at a deploy, so run **Deploy Backend** after writing it. The start log says
`APPLE_PRIVATE_KEY is not a .p8 key` when the value cannot be read; with no value it says
nothing, sign-in works, no code is exchanged, and an Apple account is deleted without a
revocation (its `user.deleted` audit row carries `apple: not_configured`).

Nothing but a real sign-in proves the key. Apple's token endpoint refuses a made-up code with
`invalid_grant` before it looks at the client secret, and its revoke endpoint answers 200 to a
made-up token whatever signed the request (both tried on 2026-12-15 with a wrong key id and a
wrong bundle id). So after the first Sign in with Apple from a TestFlight build, look for an
`AppleCredential` row for that user: without one the log holds
`Apple refused a code exchange: 400 invalid_client` (the key, its id, the team or the bundle id
is wrong) or `Apple code not exchanged at sign-in`. For the same reason a deletion is checked on
the phone: Settings → Apple Account → Sign in with Apple no longer lists Lamma.

- Refresh tokens are kept in `AppleCredential`, sealed under a key made from
  `IDENTITY_HASH_PEPPER`. A database copy opened with another pepper cannot revoke them: the
  hourly sweep drops such a row and logs `cannot be opened`.
- A revocation Apple did not confirm stays in that table with `pendingSince` and is retried
  every hour for 30 days (`AppleAccountService.revokeLeftBehind`).
- `apple_challenge_required` (off) is turned on once no iOS build from before contracts 0.36 is
  in use: those builds then cannot sign in with Apple, and an Apple account with no kept token
  is asked to confirm with Apple before it is deleted.
- Hide My Email: Apple forwards mail to a `@privaterelay.appleid.com` address only from senders
  registered in Apple Developer → Services → Sign in with Apple for Email Communication. Add
  the domain of `MAIL_FROM` there, or those players get no email from Lamma.
- The same key carries APNs. Push goes through Firebase (`src/push`), so for iOS push the
  `.p8` is uploaded in the Firebase console (Project settings → Cloud Messaging → APNs
  authentication key, with the Key ID and Team ID); this server never reads it for push.

## Phone sign-in (a code by SMS or on WhatsApp)

`POST /api/auth/phone/start` sends a 6-digit code to the number and `phone/verify` checks it.
The server sends the message itself, through one of two providers (`src/phone-code`): a text
message through Twilio, or a WhatsApp message through Meta's Cloud API. Firebase is not
involved. It stays off until a provider is set up and the flag is on, and the app hides the
entry point meanwhile (`phone_auth` reads `false` in `GET /api/feature-flags`).

Which one sends: the provider whose three keys are in the secret. With both set, WhatsApp
carries the codes, since a code costs about a hundredth there of what a text does;
`PHONE_CODE_CHANNEL=sms` (or `whatsapp`) pins one. The app words its screens from the
`channel` the API names, so changing the channel needs a deploy of this service and no app
release. There is no fallback from one channel to the other.

### By SMS (Twilio): what runs first

1. A Twilio account, upgraded from the trial: a trial account only texts numbers verified in
   its console and puts its own line in front of the text.
2. In the console, Messaging → Settings → Geo permissions: turn on Egypt, and nothing that is
   not in `PHONE_AUTH_COUNTRIES`. A country left off here cannot be billed, which is the main
   guard against numbers made up to run up a bill.
3. The sender. For Egypt a sender name works without a Twilio number: `Lamma` (up to 11
   letters and digits, at least one letter). Twilio's Egypt guidelines say operators there
   block and filter texts, and recommend registering the name with them (about a week for a
   sender outside Egypt, three for a company in it), so start that when the account is open;
   until it is done some texts may not arrive. A Twilio number in E.164 or a Messaging
   Service SID (`MG…`) is taken too.
4. In the `lamma/prod` secret: `TWILIO_ACCOUNT_SID` (starts `AC`), `TWILIO_AUTH_TOKEN`, and
   `TWILIO_SMS_FROM` (`Lamma`). Deploy again so the box renders its `.env`; the start log then
   says `Phone codes go out via sms`. With one or two of the three set it says which are
   missing.
5. Send yourself a code in each language with `tools/smoke-phone-code.ts` (usage at the top of
   the file), to a number on each operator you can reach (Vodafone, Orange, e&, WE). Twilio
   accepting the text is not the text arriving: look at the phone, and at Monitor → Logs →
   Messaging in the console for a text marked undelivered.
6. Turn the flag on: `PUT /api/admin/feature-flags/phone_auth { "enabled": true }`.

The text is one line with the sender in it («لمّة: كود الدخول 123456. شغال 10 دقايق. ما تقولوش
لحد.», `src/i18n/messages/sms.ts`): Egypt's operators turn away a bare "your code is", and each
language fits one part (70 characters in Arabic, 160 in English), which a spec holds, because
a longer text is billed twice.

### On WhatsApp (Meta): when there is a business number

1. At Meta: a business portfolio (verified, and registered in Egypt for the Egyptian rate), a
   WhatsApp Business account in it, and a phone number added to that account as the sender. The
   number cannot be one that is in use in the WhatsApp or WhatsApp Business app.
2. A message template of category **authentication** with a **copy code** button, created under
   one name in Arabic and in English. Meta fixes its text ("<code> is your verification
   code."); turn on the security line, and set the expiry line to 10 minutes, which is how long
   the server keeps a code. Wait until both languages are approved.
3. A system user in the business settings with full control of the WhatsApp account, and a
   token generated for it with `business_management`, `whatsapp_business_messaging` and
   `whatsapp_business_management`, with the expiry set to never.
4. In the `lamma/prod` secret: `WHATSAPP_ACCESS_TOKEN` (that token), `WHATSAPP_PHONE_NUMBER_ID`
   (the id Meta shows beside the sender, not the number) and `WHATSAPP_OTP_TEMPLATE` (the
   template's name). `WHATSAPP_OTP_LANG_AR` and `WHATSAPP_OTP_LANG_EN` only when the template's
   language codes are not `ar` and `en` (for example `en_US`). Deploy again; the start log then
   says `Phone codes go out via whatsapp`, with the Twilio keys still in place or not.
5. Send yourself a code in each language with `tools/smoke-phone-code.ts`. Meta accepting the
   message is not the message arriving: look at the phone.

What bounds the bill, since every code is a paid message (`deploy/box/env.prod`). A text to
Egypt is about $0.40 at Twilio's list price (December 2026), a WhatsApp code under a cent:

- `PHONE_AUTH_COUNTRIES=EG`: only Egyptian mobile numbers get a code, and the app's country
  picker lists Egypt alone (`GET /api/auth/phone/countries`). By SMS every open country is a
  place a made-up number can be billed at that country's rate, so open one (`EG,SA,AE`) only
  together with its Geo permission at Twilio; the picker follows without an app release. `*`
  opens every country, which is for WhatsApp, not for SMS. Taking a country out locks its
  phone accounts out, since they can no longer get a code.
- `PHONE_CODE_DAILY_GLOBAL_LIMIT=100`: codes per UTC day across everyone, so about $40 a day
  at the most by SMS. When it is reached, phone sign-in answers 503 for **every** player until
  midnight UTC and the log says `Phone codes stopped`; email, Google and Apple keep working.
  Raise it as real use grows. To stop sending in a hurry, turn the `phone_auth` flag off (in
  effect within 30 s) rather than changing this, which needs a deploy.
- `PHONE_CODE_MAX_PER_IP_24H=30`: codes one network address may ask for in a day. Egyptian
  mobile carriers put many subscribers behind one address, so players on mobile data share this
  budget; raise it if real players meet `PHONE_CODE_LIMIT`.
- Fixed in code: one code per number per minute and five per day, five wrong codes lock a
  number for 15 minutes.
- The `signup_pow` flag makes each request for a code cost the asker a solved challenge. Keep
  it on while codes go by SMS.
- `GET /api/admin/analytics/monetization` → `signIn.phoneCodesSent` is the count of messages a
  provider accepted, which is what the invoice follows; each `srv.phone_code_sent` row names
  its `channel`.

Known and not handled yet:

- A code that does not arrive gives no error. An operator may drop a text, and a number
  without WhatsApp is accepted by Meta: both report the failure later, to a webhook this server
  does not have. The app always offers the other ways in.
- The text carries no Android SMS Retriever hash, so Android does not fill the code in by
  itself; iOS offers it above the keyboard.
- A phone account has only the number. There is no way to add an email to it or to move it to
  another number, so a player who loses the number loses the account, and whoever is given a
  recycled number signs into the account that was on it.
- A wrong or revoked key shows as 503 `PHONE_AUTH_UNAVAILABLE` to players and in the log as
  `Code for +20******4567 not sent (provider): Twilio 401 #20003 …` or `… WhatsApp 401 #190 …`.

## Launch perks

Nothing is sold at launch. Three paid-plan perks are open to everyone meanwhile, and the app labels
them "free for now":

- `LAUNCH_PERKS=biggerRooms,creatorAnalytics,premiumPacks` in `deploy/box/env.prod`: the seed creates one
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
- The gathering pass is the day passes, worded for what they are: 3 days, a week, two weeks. Each is
  a **consumable** in both stores, so it can be bought again.
- The occasion kit is one more consumable: its ids go in `RC_OCCASION_KIT_PRODUCT_ID` and
  `RC_ANDROID_OCCASION_KIT_PRODUCT_ID`. It is listed for apps once the `occasion_kit` flag is on.
  `POST /api/admin/billing/users/:id/grant-kit` gives one by hand, to try it or to make good.
- Google Play, once: the same products there (Pro as one subscription with a monthly and a yearly base
  plan, each pass and the kit as an in-app product), a second app in the RevenueCat project with a
  Play service account, and the ids in `RC_ANDROID_PRO_MONTHLY_PRODUCT_ID` and
  `RC_ANDROID_PRO_ANNUAL_PRODUCT_ID` (written `<subscription>:<base plan>`),
  `RC_ANDROID_PASS_3D_PRODUCT_ID`, `RC_ANDROID_PASS_7D_PRODUCT_ID` and `RC_ANDROID_PASS_14D_PRODUCT_ID`.
- The extra sets of the games (`game_sets`) are premium content: turn the flag on with `premiumPacks`
  sold, not before, or everyone meets a lock with no way past it. While `premiumPacks` is a launch perk
  they are open to everyone.
- The decorations (`coins_store`) cost nothing but coins players earn, so they can be turned on
  without anything being sold. Coins are not sold: add that and the prices, the store's rules and the
  review answers all change.
- Apple's review answers say there is no paid content (the app's `docs/APP_REVIEW.md`). Change them
  before the first of these is turned on.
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
