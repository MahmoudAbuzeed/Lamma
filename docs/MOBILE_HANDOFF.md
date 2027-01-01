# Lamma mobile handoff (Flutter) — v0.48.0

This is the complete guide for building the Flutter app against this backend. You should not
need to read backend source code: everything the app relies on is either in this document or in
the versioned `contracts/` folder (`contracts/VERSION` = **0.48.0**). When the backend changes
something you depend on, `contracts/VERSION` is bumped and `contracts/CHANGELOG.md` says what
changed; vendor a tagged copy of `contracts/` in the app repo.

What you receive:

| Artifact | Use |
|---|---|
| `contracts/openapi.json` | Every REST route with its request body schema (Swagger UI at `/api/docs` when the backend runs). It carries no response shapes: those are in this document. |
| `contracts/schemas/*.schema.json` | Quiz document, mode rules and room settings (JSON Schema 2020-12); generate Dart models from them. |
| `contracts/events.md` | The Socket.IO event catalog with payloads, acks, error codes, phases and timing. |
| `contracts/answer-match.md` + `contracts/vectors.json` | The typed-answer normalizer you port to Dart and the test vectors both sides must pass. |
| `contracts/content-rules.json` | Lamma's content rules as data (section 11.6): Palestine's country code and names, the country codes that become it, the map regions never drawn, the marks an ayah is written with, the Quran text's credit, and every `CONTENT_POLICY` finding code with a label in `ar-EG`, `ar` and `en`. |
| `contracts/fixtures/*.json` | 50 golden quizzes, five per format, covering every prompt medium and answer input, with placeholder pictures. `npm run db:seed:fixtures` adds them to a local database when you need them (`npm run db:clean-test-content` removes them); the default seed loads the launch catalogue instead (`content/catalog`), the same quizzes production gets. |
| `tools/reference-client`, `test/e2e/*.e2e-spec.ts` | Headless TypeScript clients that do everything the app does: the reference client plays every fixture, and the e2e suites (one per area, plus `socket-room`, `socket-match`, `socket-showdown`) show the exact request and event order for every route. |

Table of contents: 1 Product and glossary · 2 Local setup · 3 Auth (3.1 phone sign-in, 3.2 Sign in with Apple, 3.3 warnings and a banned account) · 4 REST conventions and
route index · 5 Quiz document and rendering · 6 Answer matching · 7 Modes (7.1 games shelf) · 8 Realtime (8.1 Aflam, 8.2 Teams, 8.3 rooms on home and join requests, 8.4 reactions) · 9
Audio/video · 10 Media · 11 Studio (11.6 content rules) · 12 Social, push, presence (12.1 moderator tools, 12.2 the record between two players) · 13 Gamification · 14
Monetization plumbing (14.1 occasion kit, 14.2 decorations for coins) · 15 Observability · 16 Recommended Flutter architecture · 17 Acceptance
checklist · Appendix A error codes · Appendix B a room match, event by event.

## 1. Product summary and glossary

Lamma (لمّة, "a get-together with friends") is an ad-free social trivia app. People play quizzes
in ten formats, create quizzes and rulesets (modes), play head-to-head (Showdown) and together in
live rooms with audio and video, hosted by an AI voice. Arabic-first: Egyptian Arabic by default,
Modern Standard Arabic as a second Arabic locale, and English. Nothing in the core loop
is paid; the paid tier (bigger rooms, HD video, unlimited AI drafts, creator analytics) stays
behind feature flags until the growth phase ends.

| Term | Meaning |
|---|---|
| Quiz | A playable unit in one `format`: CLASSIC, MULTIPLE_CHOICE, CLICKABLE, PICTURE_CLICK, MAP, GRID, ORDER_UP, SORTABLE, SLIDESHOW, PICTURE_BOX. Has versions; `publishedVersion` is what players get. |
| Quiz document | The JSON stored per version (`contracts/schemas/quiz-document.schema.json`). Players receive a sanitized copy without answers. |
| Item | One question inside a quiz. Has a `prompt` (text, image, audio, host-voiced `tts`, emoji) and an `input` (typed, mcq, true_false, handwriting, voice, tap_region, drag_order, drag_bucket, slider, point_map, emoji). |
| Mode | A ruleset applied to a quiz: timer, order, minefield, hints, scoring, wager, team, buzzer, sudden death, bingo, tolerance. Official modes are seeded; users author their own (Mode Builder). `contracts/schemas/mode-rules.schema.json`. |
| Play | One solo attempt of a quiz under a mode. Scored by the server; feeds leaderboards, streaks, badges. |
| Room | A persistent social space with a host, players (up to 8 free, no limit on Pro) and spectators (up to 50), one LiveKit audio/video session, and zero or more matches. |
| Match | One synchronized game inside a room (or a Showdown pair). Server-authoritative phases (section 8). |
| Showdown | Real-time 1v1 on a quiz; the first correct answer takes the item. A scripted bot steps in when nobody is queued. |
| Lab, picks | Publishing pipeline: DRAFT → REVIEW (an admin approves; the AI pre-review only leaves notes) → LAB → CURATOR_PICK → EDITOR_PICK → FEATURED; side states UNLISTED, REMOVED, and PRIVATE (a player's own pack, played only in rooms its author is in). |
| Guest | A user created without an email to play before signing up; upgraded in place on Google or Apple sign-in, or by email through `auth/guest/upgrade`. |
| Daily Dose | One quiz per day per language plus three missions. |
| Question bank (topic) | A quiz with `drawCount` set: its document is a pool of questions, and a play is one **round** of `drawCount` of them, dealt by the server per player (section 5.5). |

## 2. Environments and local setup

```bash
git clone <backend repo> && cd lamma-backend
nvm use && npm install                                    # Node 20
docker compose up -d postgres redis livekit               # Postgres 5434, Redis 6380, LiveKit 7880
cp .env.example .env && npm run gen:jwt-keys >> .env && echo SEED_DEV_USERS=true >> .env
npx prisma migrate dev && npm run db:seed                 # taxonomy, modes, badges, the launch catalogue, dev users
npm run start:dev                                         # http://localhost:3100/api
```

- Base URL locally: `http://localhost:3100/api` (use `10.0.2.2` from the Android emulator, your
  LAN IP from a phone). Socket.IO: same host, namespace `/game`. Staging and production URLs
  will be added here once the domain exists.
- Swagger UI: `http://localhost:3100/api/docs`; raw spec `/api/docs-json` (same as
  `contracts/openapi.json`). Health: `GET /api/health` → `{ status: ok|degraded, timestamp, database, redis, sockets }`, always HTTP 200.
- Dev users (password `Passw0rd!`): `admin@dev.local`, `tester1@dev.local`, `tester2@dev.local`,
  `tester3@dev.local`.
- OTP and password-reset codes are printed in the server log when no mail transport
  (`RESEND_API_KEY` or `SMTP_HOST`) is configured: `[MAIL-DRY] … code=123456`.
- Phone sign-in codes (section 3.1) are printed the same way when no SMS or WhatsApp sender is
  configured: `[PHONE-DRY] To: +201001234567 | channel=sms | code=123456` (`channel` is `sms`
  unless the server's `PHONE_CODE_CHANNEL` says `whatsapp`). The `phone_auth`
  flag is seeded off (run `npx prisma migrate dev && npm run db:seed` again after pulling 0.24, so
  the column and the flag exist); turn it on locally as the dev admin:
  ```bash
  TOKEN=$(curl -s 127.0.0.1:3100/api/auth/login -H 'content-type: application/json' \
    -d '{"email":"admin@dev.local","password":"Passw0rd!"}' | jq -r .accessToken)
  curl -X PUT 127.0.0.1:3100/api/admin/feature-flags/phone_auth -H "authorization: Bearer $TOKEN" \
    -H 'content-type: application/json' -d '{"enabled":true}'
  ```
- Media is stored on local disk and served from `/api/files/*` (no S3 needed); uploads use the
  same presigned flow as production (section 10).
- AI (Claude), speech (Azure) and push (Firebase) are off without keys: the related endpoints
  answer 503 `AI_UNAVAILABLE` / `SPEECH_UNAVAILABLE`, and notifications arrive over the socket
  only. With the `push` flag off no notification is sent at all, not even the `notify` socket
  event. Build the UI so those states are normal, not errors.
- Feature flags: `GET /api/feature-flags` (public, no auth). Fetch at startup and after sign-in.
  Treat a missing flag as **on**, except `subscription`, `payment_revenuecat`, `payment_paymob`,
  `coins_store`, `gifting`, `ai_packs`, `phone_auth`, `aflam`, `reactions`, `ramadan_nights`, `score_dares`, `room_evening` and every `game_…`, which are **off** unless explicitly `true`. Flags you will switch UI
  on: `rooms`, `video_rooms`, `public_rooms`, `showdown`, `studio`, `mode_builder`, `playlists`,
  `daily_dose`, `leagues`, `badges`, `push`, `guest_play`, `ai_drafts`, `ai_packs`, `ai_host`,
  `ai_referee`, `handwriting_input`, `voice_input`, `audio_prompts`, `video_prompts`,
  `voice_calls`, `phone_auth`; sign-up also reads `signup_captcha` and `signup_pow` (section 3).
  `voice_calls` is not a stored switch: the server works it out on every read, and it is `false`
  when the server has no LiveKit. With it `false`, hide the call UI (section 9) instead of asking
  for a token.
  `phone_auth` is worked out too: `true` only when an admin turned it on **and** the server can
  send a code. With it `false`, hide the phone entry point (section 3.1).
  `aflam` is worked out the same way: `true` only when an admin turned it on **and** the server
  has video calls. With it `false`, the Aflam mode is not in `GET modes` and has no entry point
  (section 8.1).
  The server enforces them too: with the flag off, `playlists/*` (`playlists`), `me/badges`
  (`badges`), `leagues/me` and `leagues/preference` (`leagues`), `daily` (`daily_dose`) and the
  recognition fallbacks (`handwriting_input`, `voice_input`) answer 403 `FEATURE_UNAVAILABLE`;
  creating, editing, publishing or deleting a mode answers 403 `MODE_BUILDER_OFF`. Other flags
  answer their own 403 code: `rooms` → `ROOMS_OFF` (room create, match start), `public_rooms` →
  `PUBLIC_ROOMS_OFF` (a PUBLIC room), `studio` → `STUDIO_OFF` (new draft), `showdown` →
  `SHOWDOWN_OFF`, `guest_play` → `GUEST_PLAY_OFF` (`POST auth/guest`), `phone_auth` →
  `PHONE_AUTH_OFF` (`POST auth/phone/start` and `phone/verify`), `ai_drafts` →
  `AI_DRAFTS_OFF`, `ai_packs` → `AI_PACKS_OFF`. `video_rooms` and `ai_host` fail silently: video
  is forced off in new rooms and matches run without the host. Hide the entry point instead of
  showing the error.
- Anti-abuse: at most 20 new accounts per IP per 24 h (`MAX_SIGNUPS_PER_IP_24H`), then 403
  `SIGNUP_VELOCITY`. Accounts are what counts: an email sign-up, a guest's email upgrade and a
  first Google, Apple or phone sign-in. Guests are not counted, so everyone at a party on one Wi-Fi can
  open the app; `POST auth/guest` has its own throttle (20 a minute, 100 an hour per client). Keep
  `signup_captcha` off: the apps send no Turnstile token, so with it on every email sign-up from
  them is refused (`CAPTCHA_FAILED`). Their anti-bot check is `signup_pow` (section 3).

## 3. Auth

All routes are under `/api/auth`. Tokens are RS256 JWTs; public keys at `GET /api/auth/jwks`.

| Flow | Calls |
|---|---|
| Email sign-up | `POST register { name, email, password, ageConfirmed: true, locale?, country?, turnstileToken?, powSolution?, signupSource? }` → `{ requiresVerification: true, email }` → `POST verify-otp { email, otp }` → session. `POST resend-otp { email }`. `ageConfirmed` must be `true` (show a 13+ gate; 400 otherwise). The password needs a letter and a digit. Errors: 409 `EMAIL_ALREADY_REGISTERED`, 400 `DISPOSABLE_EMAIL` (with the `signup_block_disposable` flag), 400 `POW_FAILED` / `CAPTCHA_FAILED`, 400 `OTP_INVALID` for a wrong code. |
| Email login | `POST login { email, password }` → session, or `{ requiresVerification: true, email, message }` (a new OTP was sent), or 401 `INVALID_CREDENTIALS`. The server trims and lowercases `email` on every auth route (sign-up, code, login, reset, guest upgrade), so capitals never matter and responses carry the lowercase address. After five failures the account is locked for 15 minutes: 403 `ACCOUNT_LOCKED` with `params.mins`, even with the right password. A banned user gets 403 `ACCOUNT_SUSPENDED` (or `ACCOUNT_SUSPENDED_REASON` with `params.reason`). |
| Google | Native Google Sign-In → `POST google/mobile { idToken, guestUserId?, ageConfirmed? }` → session + `isNewUser`. Send `ageConfirmed: true` after the age gate on first sign-in. The token's audience must be one of the server's `GOOGLE_CLIENT_ID`, `GOOGLE_IOS_CLIENT_ID`, `GOOGLE_ANDROID_CLIENT_ID` (401 `GOOGLE_NOT_CONFIGURED` when none is set): an iOS token names the iOS client, an Android token names the app's `GOOGLE_SERVER_CLIENT_ID` (the server's `GOOGLE_CLIENT_ID`) whatever the Android package, so a package or signing-key change needs a new Android OAuth client in Google Cloud and nothing here. Any other token is 401 `GOOGLE_TOKEN_INVALID`. When the email belongs to an email sign-up whose code was never confirmed, that account is signed in, marked verified, and its password is replaced, so only Google (or a password reset) opens it. |
| Apple | `POST apple/challenge` → `{ challengeId, nonce, expiresInSeconds }` → Sign in with Apple with that `nonce` → `POST apple/mobile { identityToken, challengeId, authorizationCode, fullName?, guestUserId?, ageConfirmed? }` → session + `isNewUser`. Same rule for an unconfirmed email sign-up. The nonce convention, the errors, what a build from before 0.35 gets, and account deletion: section 3.2. |
| Phone | `GET phone/countries` → the countries for the picker → `POST phone/start { phone, country?, locale?, powSolution?, turnstileToken? }` → `{ message, phone, channel, expiresInSeconds, resendInSeconds }` and a 6-digit code by SMS or on WhatsApp (`channel`) → `POST phone/verify { phone, otp, ageConfirmed: true, name?, signupSource?, guestUserId? }` → session + `isNewUser`. One flow for sign-up and login; only while the `phone_auth` flag is `true`. Shapes, limits and errors: section 3.1. |
| Guest | `POST guest { name?, locale?, country? }` → session with `user.isGuest = true`. Without a `name` (or with a blank one) the guest is called `ضيف 4821` when their locale (`locale`, else `Accept-Language`, else `ar-EG`) is Arabic and `Guest 4821` otherwise, with four random digits, so two unnamed guests at one table differ; ask the player for a name and send it, or let them set it later with `PATCH me { name }`. Keep the guest `user.id` and pass it as `guestUserId` on Google or Apple sign-in or on `phone/verify`, **with the guest's access token as the bearer**, so progress carries over: the guest is upgraded in place when that Google or Apple identity (and its email), or that phone number, has no account yet (`isNewUser: true`); when an account already exists the guest's progress is not merged. Without that bearer (none, expired, or another user's) `guestUserId` is ignored and a new account is made; user ids are public, so the id alone proves nothing. Refresh first if the guest's access token has expired. 403 `GUEST_PLAY_OFF` when the `guest_play` flag is off. Guests cannot publish, enter leaderboards, request AI drafts, subscribe, comment or send friend requests (`GUEST_RESTRICTED`). |
| Guest → email | With the guest's bearer: `POST guest/upgrade { name, email, password, ageConfirmed: true, locale?, country?, signupSource? }` → `{ requiresVerification: true, email }` and a code by email → `POST guest/upgrade/verify { otp }` → a session for the **same `user.id`** with `isGuest: false` (XP, plays, rooms and friends are kept; the guest's tokens stay valid). `POST guest/upgrade/resend` mails a new code. Nothing exists under the email until the code is confirmed, the guest keeps playing meanwhile, and a second `guest/upgrade` replaces the first. Errors: 403 `NOT_A_GUEST`, 409 `EMAIL_ALREADY_REGISTERED` (at the request, or at the code when the email was registered meanwhile), 400 `DISPOSABLE_EMAIL`, 400 `OTP_INVALID`, 403 `OTP_LOCKED`. `register` from a guest still creates a separate empty account: use this flow instead. |
| Refresh | `POST refresh { refreshToken }` → a full session (`{ user, accessToken, refreshToken }`). Access lasts 6 h, refresh 30 d. **Each refresh token is single-use**: store the new one immediately. Reusing an old one, or one revoked by logout, returns 401 (`REFRESH_INVALID`, `REFRESH_REVOKED`, `REFRESH_NOT_REFRESH`, `SESSION_SIGNED_OUT`) → go to sign-in. A refresh token used as a bearer is 401 `REFRESH_AS_ACCESS`. A banned account gets 403 `ACCOUNT_SUSPENDED` / `ACCOUNT_SUSPENDED_REASON` instead (section 3.3), even though the ban also signed it out. |
| Logout | `POST logout { refreshToken?, everywhere? }` (bearer required). With `refreshToken` that token is revoked; with `everywhere: true` every refresh and access token issued before now is revoked (401 `SESSION_SIGNED_OUT` on REST, `reason: session signed out` at the socket handshake). Clear local tokens afterwards. |
| Profile | `GET me`, `PATCH me { name?, username?, avatarMediaId?, avatarUrl?, bio?, locale?, country?, timezone?, pushEnabled?, leaguesEnabled? }`. The picture is set with `avatarMediaId` (a `READY` image the caller uploaded, section 10) and read as `avatarUrl`; `avatarMediaId: null` or `avatarUrl: null` removes it, and any other `avatarUrl` is 400 `VALIDATION`. |
| Password | `POST forgot-password { email }` → code by email → `POST reset-password { email, code, password }` (8–128 characters). A wrong code is 400 `OTP_INVALID`; five wrong codes, counted together with sign-up `verify-otp`, lock both for 15 minutes (403 `OTP_LOCKED`, `params.mins`). |
| Delete | `DELETE account { confirmation: "DELETE MY ACCOUNT", appleAuthorizationCode? }` → `{ deleted: true }`. An account that signed in with Apple has its Sign in with Apple revoked at Apple first; 409 `APPLE_CONFIRM_REQUIRED` asks for `appleAuthorizationCode` (section 3.2). |
| Anti-bot | `GET pow/challenge` → `{ enabled: false }` or `{ enabled: true, challenge: { algorithm, challenge, salt, maxnumber, signature } }` (Altcha-style proof of work, `signup_pow` flag); when enabled find `number`, then send `powSolution` = base64 of the JSON `{ algorithm, challenge, number, salt, signature }` on register. Send a Turnstile token only when the `signup_captcha` flag is on. A missing `signup_*` flag counts as on. |

Session shape:

```json
{
  "user": { "id", "email|null", "phone|null", "name", "username", "avatarUrl", "bio", "locale", "country", "timezone",
            "isAdmin", "isSuperAdmin", "isGuest", "isEmailVerified", "trustLevel", "xp", "coins", "pushEnabled",
            "leaguesEnabled", "createdAt", "subscription": { "planSlug", "status", "currentPeriodEnd" } | null },
  "accessToken": "…", "refreshToken": "…"
}
```

`email` is `null` for a guest and for an account that signed up with a phone number; `phone`
(E.164, `+201001234567`) is `null` for every other account. Only the owner sees either: both are
in the session and `GET me`, never in another player's profile. `isSuperAdmin` is true for a
moderator: show the moderator tools (section 12.1) only then.

Error envelope for every non-2xx response:
`{ statusCode, timestamp, path, method, code, message, locale, params?, details?, errors?, error? }`.
`code` is the stable discriminator to switch on (Appendix A); `message` is already in the caller's
locale and safe to show, `params` holds the values used in it (for your own wording), `details`
lists validation problems (`code: "VALIDATION"`) and `errors` structured ones (quiz documents,
room settings). Rate limits: 10 per second, 60 per 10 s and 300 per minute, counted per user
when the request carries a valid access token and per IP otherwise (a refresh, expired or bad
token counts as anonymous); responses carry `X-RateLimit-{Limit,Remaining,Reset}-{short,medium,long}`
headers (one set per window); 429 `RATE_LIMITED` on a breach, with `Retry-After-<window>`
rather than a plain `Retry-After`. Request bodies reject unknown fields (400 `VALIDATION`); `GET modes?format=` rejects an
unknown format the same way. Register and `guest/upgrade` are 3 per 10 s and 10 per hour; guest sessions 20 per minute and 100 per hour;
play submissions (`POST quizzes/:id/plays`) 10 per 10 s and 300 per hour; login 5 per 10 s and 60
per hour; `resend-otp`, `guest/upgrade/resend` and `forgot-password` 2 per minute and 8 per hour;
`verify-otp` and `guest/upgrade/verify` 5 per minute and 40 per hour; `reset-password` 5 per minute and 20 per hour; `google/mobile` and
`apple/mobile` 5 per 10 s and 30 per hour; `apple/challenge` 5 per 10 s and 60 per hour; `phone/start` 3 per minute and 10 per hour;
`phone/verify` 5 per minute and 40 per hour.

Locales: `ar-EG` (default), `ar`, `en`; see §4.1 Localization. Send `Accept-Language` on every
request; after sign-in `user.locale` is the saved preference and wins.

### 3.1 Phone sign-in (a code by SMS or on WhatsApp)

The player types a mobile number, the server sends a 6-digit code to it, and the code signs
them in. A number with no account gets one; a known number signs into its account. There is
one flow, not a "register" and a "login" screen. The app talks only to this API: no Firebase
Auth, no provider SDK, and the app itself sends no message.

**Where the code goes** is the server's choice and is named `channel`: `sms` (a text message,
what production sends today) or `whatsapp`. Read it and word the screens from it, never from a
constant, so a change of channel needs no release: `GET phone/countries` has it before the
player asks for a code, `phone/start` has it in its answer, and `PHONE_CODE_COOLDOWN` and
`PHONE_UNREACHABLE` carry it in `params.channel`. Treat a value you do not know as "we sent
you a code" with no channel named.

Show the phone entry point only when `phone_auth` is `true` in `GET feature-flags`. **Always
offer email, Google and Apple beside it**: an operator can drop a text, and a number that has
no WhatsApp gets the same 201 and no message; the server cannot tell either way.

**The country picker.** `GET /api/auth/phone/countries`, no bearer, lists the countries a
number may be from. Production opens every country; a server can be set to a short list, and
the picker then follows it with no release.

```json
{
  "defaultCountry": "EG",
  "channel": "sms",
  "countries": [
    { "code": "EG", "dialCode": "+20", "name": "مصر" },
    { "code": "SA", "dialCode": "+966", "name": "المملكة العربية السعودية" }
  ]
}
```

`name` is in the caller's language (`Accept-Language`) and the list is sorted by it (about 245
rows when every country is open; one dial code can belong to several countries, `+1` for
example). `channel` is where a code asked for now would go (`sms` or `whatsapp`): say it under
the number box ("we'll text you a code" / "we'll send you a code on WhatsApp").
`defaultCountry` is where a number typed without its code is read. Preselect the
country the player used last, else the device's region when it is in the list, else
`defaultCountry`; show the `dialCode` before the number box and send the picked `code` as
`country`. Palestine is one row, `PS` (section 11.6); when the device's region is one of
`palestine.countryAliases` in `contracts/content-rules.json`, preselect `PS`. 403 `PHONE_AUTH_OFF` while the flag is off. Fetch it again when the language changes.

**Step 1: ask for a code.** `POST /api/auth/phone/start`, no bearer. It is also the resend.

```json
{
  "phone": "0100 123 4567",
  "country": "EG",
  "locale": "ar-EG",
  "powSolution": "…",
  "turnstileToken": "…"
}
```

| Field | Type | Notes |
|---|---|---|
| `phone` | string, 4–32 chars, required | What the player typed: `+201001234567`, `00201001234567`, or the national form `01001234567` (spaces, dashes and Arabic-Indic digits are read). |
| `country` | string, 2 letters, optional | ISO 3166-1 alpha-2 region a number without `+` is read in: the picked country's `code`. Without it: `defaultCountry`, Egypt. |
| `locale` | `ar-EG` \| `ar` \| `en`, optional | Language of the message that carries the code. Without it: `Accept-Language`. |
| `powSolution` | string, optional | As on `register`, when `signup_pow` is on. One solved challenge buys one code: fetch a new `pow/challenge` for every `phone/start`, resends included. |
| `turnstileToken` | string, optional | Only when `signup_captcha` is on. |

201, the same for a number with an account and one without:

```json
{
  "message": "بعتنا لك كود في رسالة SMS.",
  "phone": "+201001234567",
  "channel": "sms",
  "expiresInSeconds": 600,
  "resendInSeconds": 60
}
```

Keep `phone` (E.164): step 2 takes it in exactly this form. Show a resend countdown of
`resendInSeconds`. `channel` is `sms` or `whatsapp`: say "check your messages" or "check
WhatsApp" from it. The text message reads «لمّة: كود الدخول 123456. شغال 10 دقايق. ما تقولوش
لحد.» (`ar-EG`), «لمّة: رمز الدخول 123456. …» (`ar`) or "Lamma: your sign-in code is 123456.
It works for 10 minutes. Do not share it." (`en`): its only six-digit run is the code. Mark the
code box as a one-time code (`AutofillHints.oneTimeCode`) so iOS offers the code above the
keyboard; the message carries no Android SMS Retriever hash yet, so keep paste and typing.

**Step 2: confirm the code.** `POST /api/auth/phone/verify`. Send a guest's access token as the
bearer when the player was playing as a guest, otherwise none.

```json
{
  "phone": "+201001234567",
  "otp": "482913",
  "ageConfirmed": true,
  "name": "Mona",
  "signupSource": "invite",
  "guestUserId": "6f1c…"
}
```

| Field | Type | Notes |
|---|---|---|
| `phone` | string, required | The `phone` step 1 returned. The national form is 400 `PHONE_INVALID` here. |
| `otp` | string, exactly 6 chars, required | |
| `ageConfirmed` | `true`, required | The app cannot know whether the number is new before this call, so show the 13+ line on the phone screen and always send `true`. Anything else is 400 `VALIDATION`, and the code stays valid. |
| `name` | string, 2–60 chars, optional | Used only when the number is new. Without it the account is called `لاعب 4821` (Arabic locales) or `Player 4821`. |
| `signupSource` | string, ≤ 200 chars, optional | As on `register`; kept only for a new account. |
| `guestUserId` | UUID, optional | The guest to carry over; honoured only with that guest's bearer (same rule as Google and Apple). |

201: the session shape above plus `"isNewUser": true|false`. In it `user.phone` is the number,
`user.email` is `null` and `user.isEmailVerified` is `true`. When `isNewUser` is `true` and you
sent no `name`, ask for one and save it with `PATCH me { name }`.

Rules to build on:

- **The code**: 6 digits, valid 10 minutes, works once; a newer code replaces the older one.
  Five wrong codes lock the number for 15 minutes on both routes (403 `OTP_LOCKED`,
  `params.mins`). A `verify` for a number that asked for no code is 400 `OTP_INVALID` and
  locks nothing.
- **Per number**: one code per 60 s (429 `PHONE_CODE_COOLDOWN`, `params.seconds` = seconds
  left; restart your countdown from it; `params.phone` = the number in E.164, so open the code
  screen with it: the code already sent still works; `params.channel` = where that code went)
  and 5 codes per 24 h (429
  `PHONE_CODE_LIMIT`).
- **Per network address**: 30 codes per 24 h (429 `PHONE_CODE_LIMIT`), besides the route
  limits (`phone/start` 3 per minute and 10 per hour, `phone/verify` 5 per minute and 40 per
  hour, 429 `RATE_LIMITED`). Many players share one mobile-carrier address, so treat all three
  429s as "try again later or use another way in", never as the player's fault.
- **Countries**: mobile numbers of the countries `phone/countries` lists, every country in
  production. On a server set to a short list, a valid mobile from elsewhere is 400
  `PHONE_COUNTRY_UNSUPPORTED` with `params.countries` (comma-separated ISO codes, `"EG"`); a
  landline or a malformed number is 400 `PHONE_INVALID`.
- **Nothing about the account is said before the code is proven**: `phone/start` answers the
  same for every number. A banned account (403 `ACCOUNT_SUSPENDED` or
  `ACCOUNT_SUSPENDED_REASON`) and the sign-up limit (403 `SIGNUP_VELOCITY`, new numbers only)
  are answered by `phone/verify`, and the code is spent by then.
- **503 `PHONE_AUTH_UNAVAILABLE`** on `phone/start`: the sender is down or the day's sending
  budget is used up. Offer the other ways in and a retry. When the sender merely answered
  late, the message can still arrive: the retry then answers 429 `PHONE_CODE_COOLDOWN`, and
  the code that arrived works, so keep the code field reachable.
- **A phone account has no email and no password.** `login`, `forgot-password`,
  `reset-password`, `verify-otp` and `resend-otp` do not know it. It is a different account
  from an email, Google or Apple account of the same person: there is no linking yet, no route
  adds an email to it or a phone to another account, and the number cannot be changed
  (`phone` is not a `PATCH me` field). Losing the number means losing the account, so say that
  where the player picks a way in.
- **Guests**: with the guest's bearer and `guestUserId`, a new number upgrades the guest in
  place (same `user.id`, XP, plays and friends kept, `isGuest: false`, the guest's tokens stay
  valid, and the guest's name is kept unless you send `name`). A number that already has an
  account signs into that account and the guest's progress is not merged.
- **Deleting** the account (`DELETE account`) frees the number: signing in with it afterwards
  creates a new, empty account.

| `code` | Status | Route | Meaning, and what to show |
|---|---|---|---|
| `PHONE_AUTH_OFF` | 403 | all three | The flag is off. Hide the entry point; re-read `feature-flags`. |
| `PHONE_AUTH_UNAVAILABLE` | 503 | start | No code could be sent right now. Offer a retry and the other ways in. |
| `PHONE_INVALID` | 400 | both | Not a mobile number (or, on `verify`, not in E.164). |
| `PHONE_COUNTRY_UNSUPPORTED` | 400 | start | A mobile number of a country that is not open (only on a server set to a short list); `params.countries`. |
| `PHONE_UNREACHABLE` | 400 | start | The sender refused this number outright (not a number a text can go to, or one WhatsApp turns away); `params.channel`. Suggest checking the number or another way in. Rare: most numbers that will get no message still answer 201. |
| `PHONE_CODE_COOLDOWN` | 429 | start | Under 60 s since the last code; `params.seconds`, `params.phone` (E.164) to open the code screen with, and `params.channel`. |
| `PHONE_CODE_LIMIT` | 429 | start | The number's or the address's daily budget is used up. |
| `OTP_INVALID` | 400 | verify | Wrong, expired, already used or never requested. |
| `OTP_LOCKED` | 403 | both | Five wrong codes; `params.mins`. |
| `POW_FAILED`, `CAPTCHA_FAILED` | 400 | start | As on `register`; `POW_FAILED` also for a challenge that was already used. |
| `SIGNUP_VELOCITY`, `ACCOUNT_SUSPENDED`, `ACCOUNT_SUSPENDED_REASON` | 403 | verify | As on the other sign-in routes. |

### 3.2 Sign in with Apple (a challenge, the authorization code, deletion)

iOS only. The bundle id `app.lamma.lamma` is the audience the server accepts. Each attempt is
three steps, and a failed attempt starts again from the first:

**1. `POST apple/challenge`** (no body, no bearer) → 201

```json
{
  "challengeId": "0b9f6c1e-5d0a-4a57-9a41-0f1f5f1f8f0e",
  "nonce": "Hq3vX0pT1c9mJ2yQe6uKfLr8sWb4ZaNd7oGiVtYxC5E",
  "expiresInSeconds": 600
}
```

`challengeId` is a UUID. `nonce` is 43 base64url characters (32 random bytes). A challenge is
good for one `apple/mobile` call, whatever its outcome, and for `expiresInSeconds`.

**2. Sign in with Apple, with the nonce as it came.**
`SignInWithApple.getAppleIDCredential(nonce: nonce, scopes: [email, fullName])`. **No hashing
and no encoding on either side**: Apple signs the string it is given into the identity token's
`nonce` claim, and the server compares that claim with the string it issued, character for
character. (This is not Firebase's convention, where the app hashes the nonce first.)

**3. `POST apple/mobile`** (the guest's bearer when a guest is carried over, none otherwise) → 201,
a session + `isNewUser`

| Field | Type | Notes |
|---|---|---|
| `identityToken` | string, required | `credential.identityToken`. |
| `challengeId` | UUID | From step 1. Required once `apple_challenge_required` is on. |
| `authorizationCode` | string, 1–2048 | `credential.authorizationCode`: single-use, good for five minutes. The server trades it at Apple for a refresh token and keeps that, sealed, for the day the account is deleted. Required once `apple_challenge_required` is on. |
| `fullName` | string, ≤ 200, optional | Given and family name joined. Apple gives them on the first authorization only; a returning user keeps the name on file. |
| `guestUserId` | UUID, optional | The guest to carry over; honoured only with that guest's bearer. |
| `ageConfirmed` | boolean, optional | `true` after the 13+ gate, on first sign-in. |

```json
{
  "identityToken": "eyJraWQiOiJ…",
  "challengeId": "0b9f6c1e-5d0a-4a57-9a41-0f1f5f1f8f0e",
  "authorizationCode": "c6a1…",
  "fullName": "Omar Hassan",
  "guestUserId": "5f0c2a3e-…",
  "ageConfirmed": true
}
```

What the server checks, in this order: the challenge exists and is unused (it is spent here);
the token's signature against Apple's keys, its issuer `https://appleid.apple.com`, its audience
and expiry; its `nonce` equals the challenge's. The user is Apple's `sub`: a returning user is
found by it even when the token names another email, a relay address (Hide My Email, kept as the
account's email) or no email at all. A failed code exchange never fails the sign-in: the session
is returned and the account is treated at deletion as one with no kept token.

| Code | Status | Meaning, and what the app does |
|---|---|---|
| `APPLE_CHALLENGE_INVALID` | 401 | The challenge is unknown, already used or older than ten minutes. Start again from step 1. |
| `APPLE_TOKEN_INVALID` | 401 | Signature, issuer, audience or expiry is wrong, or the token's nonce is not this challenge's. Start again from step 1. |
| `APPLE_CHALLENGE_REQUIRED` | 400 | `challengeId` or `authorizationCode` is missing while `apple_challenge_required` is on, or the token was signed over a nonce and no `challengeId` came with it. A build that cannot send them must be updated: show "update the app". |
| `APPLE_EMAIL_UNVERIFIED`, `APPLE_NOT_CONFIGURED` | 401 | Apple says the email is unverified; the server has no Apple audience (hide the button). |
| `SOCIAL_NO_EMAIL` | 400 | A new Apple user whose token names no email (the `email` scope was not asked for). |
| `ACCOUNT_SUSPENDED`, `ACCOUNT_SUSPENDED_REASON`, `SIGNUP_VELOCITY`, `DISPOSABLE_EMAIL` | 403 / 400 | As on the other sign-in routes. |

**Builds from before contracts 0.36** send `identityToken` alone. They keep signing in while the
flag `apple_challenge_required` is off (it is seeded off, and `GET /feature-flags` lists it under
`anti_abuse`): the token is verified as before, nothing binds it to a challenge, and no refresh
token is kept. Once every iOS build in use sends the three fields an admin turns the flag on, and
those builds get 400 `APPLE_CHALLENGE_REQUIRED`. A token signed over a nonce is refused without
its `challengeId` whatever the flag says, so a token made by a new build cannot be replayed
through the old path.

**Deleting an Apple account.** `DELETE account { confirmation, appleAuthorizationCode? }`. The
server asks Apple to revoke the kept refresh token, which removes Lamma from the player's
"Sign in with Apple" list, then deletes the account; the answer stays `{ deleted: true }`. When
Apple does not answer the account is deleted all the same and the server keeps asking Apple
until it confirms.

| Code | Status | Meaning, and what the app does |
|---|---|---|
| `APPLE_CONFIRM_REQUIRED` | 409 | An Apple account with no kept token (it last signed in on a build from before 0.36, or its code could not be exchanged), while `apple_challenge_required` is on. Nothing was deleted. Run Sign in with Apple again (no challenge needed) and resend the same request with `appleAuthorizationCode: credential.authorizationCode`. |
| `APPLE_CODE_INVALID` | 400 | Apple refused `appleAuthorizationCode` (used, older than five minutes), or the player confirmed with another Apple ID than the account's. Nothing was deleted; ask again. |
| `APPLE_UNAVAILABLE` | 503 | Apple could not be asked about `appleAuthorizationCode`. Nothing was deleted; try again shortly. |

While the flag is off such an account is deleted without a revocation, as before 0.36.
`appleAuthorizationCode` may be sent on any deletion: an account that has a kept token does not
need it, and an account Apple never signed in ignores it.

### 3.3 Warnings and a banned account

Lamma's moderators may warn a player or ban the account. Both reach the app live and on the
next start.

**A warning.** While the socket is connected the player gets `moderation:warning { warning: { id,
reason, createdAt }, warningCount, serverNow }`; with the app closed, a push of kind
`moderation_warning` (its text does not say why). On every start and every return to the
foreground read `GET /api/me/warnings` → `{ items: [{ id, reason, createdAt }], warningCount }`
(the warnings not yet acknowledged, oldest first). Show each in a dialog that cannot be
dismissed: the `reason` as written, and one button ("I understand" / «فهمت») that sends
`POST /api/me/warnings/{id}/ack` → `{ id, acknowledgedAt }` (idempotent; 404
`WARNING_NOT_FOUND` for another player's id). `warningCount` counts every warning the account
has had; a dialog may say "this is warning number N".

**A ban.** A banned account is signed out of everything at once: every socket gets
`account:suspended { reason, serverNow }` and is then closed, its rooms and match seats are left
(the room sees `room:player_left { kicked: true }`), its Showdown queue is cancelled, and no
token it holds is honoured again. Treat these four the same way: sign out on the device (drop
the tokens, the socket and any LiveKit call), then show a screen that says the account is
suspended, with the reason when there is one, and the support address. Do not retry or refresh.

| Signal | Where |
|---|---|
| `account:suspended { reason }` | socket, while connected |
| `error { code: 'ACCOUNT_SUSPENDED' \| 'ACCOUNT_SUSPENDED_REASON', reason: 'banned', banReason }` | socket handshake |
| 403 `ACCOUNT_SUSPENDED` / `ACCOUNT_SUSPENDED_REASON` (`params.reason`) | any REST call, `refresh`, `login`, `verify-otp`, Google, Apple, `phone/verify` |
| 403 `ACCOUNT_SUSPENDED` (no reason) | a new account with the email, phone number, Google or Apple account of a banned one: email sign-up, `guest/upgrade`, `google/mobile`, `apple/mobile`, `phone/verify` |

Only a moderator lifts a ban; the player then signs in again (the old tokens stay dead).

## 4. REST conventions and route index

- JSON everywhere (`content-type: application/json`). Unknown body fields are rejected with 400,
  so send only documented fields.
- Paged lists take `?cursor=` → `{ items, nextCursor }` (`nextCursor` null at the end). Only
  `GET quizzes`, `packs/ai/mine` and `search` honour `?limit=`; the other paged lists (`me/plays`,
  comments, `me/favorites`, `playlists`, `rooms/public`, `social/head-to-head/:userId/games`) use
  a fixed page size. Some lists are
  not paged at all: `social/friends` and `social/users` (at most 20) are bare arrays,
  `social/head-to-head` is `{ items }` (at most `limit`),
  `social/requests` is `{ incoming, outgoing }`, `social/presence` an object keyed by user id,
  `search` is `{ items, query }`; `studio/quizzes`, `modes`, `modes/mine`, `playlists/mine` and
  `rooms/mine` return everything at once.
- Times are ISO-8601 UTC strings; durations are milliseconds; money is minor units with a
  currency code.
- Retries are safe: solo plays carry client-generated item answers, live answers carry an
  `answerId` you reuse, uploads are idempotent per asset. There is no separate idempotency header.
- `GET /api/quizzes/:id` and similar public reads accept an optional bearer and personalize
  (`myBest`, favorites) when present.

Route index (request bodies in `contracts/openapi.json`, response shapes in the sections below):

| Area | Routes |
|---|---|
| Auth | `POST auth/register`, `verify-otp`, `resend-otp`, `login`, `refresh`, `logout`, `guest`, `guest/upgrade`, `guest/upgrade/verify`, `guest/upgrade/resend`, `google/mobile`, `apple/challenge`, `apple/mobile`, `phone/start`, `phone/verify`, `forgot-password`, `reset-password`; `GET/PATCH auth/me`; `DELETE auth/account`; `GET auth/jwks`, `auth/pow/challenge`, `auth/phone/countries`; `GET me/warnings`, `POST me/warnings/:id/ack` (section 3.3) |
| Catalogue | `GET quizzes`, `quizzes/:id`, `quizzes/:id/leaderboard`, `quizzes/:id/bingo-card`; `GET categories`, `maps`, `maps/:ref`; `GET search`, `discover`, `discover/random`, `creators/:username`; `GET feature-flags` |
| Play | `POST quizzes/:id/check`, `quizzes/:id/plays`, `quizzes/:id/disputes`; `GET me/plays`, `me/bank-progress`; `POST recognition/handwriting`, `recognition/voice` |
| Community | `GET/POST quizzes/:id/comments`, `DELETE comments/:id`, `PUT quizzes/:id/rating`, `POST/DELETE quizzes/:id/favorite`, `GET me/favorites`, `POST reports` |
| Modes | `GET/POST modes` (`GET game/modes` is the same list), `GET modes/mine`, `GET modes/:ref`, `PATCH/DELETE modes/:id`, `POST modes/:id/publish` |
| Playlists | `GET/POST playlists`, `GET playlists/mine`, `GET/PATCH/DELETE playlists/:id` |
| AI packs | `POST packs/ai`, `GET packs/ai/mine`, `GET packs/ai/:id`, `POST packs/ai/:id/feedback` |
| Studio | `GET/POST studio/quizzes`, `GET/DELETE studio/quizzes/:id`, `PUT …/draft`, `POST …/publish`, `POST …/ai-draft`, `GET …/analytics`, `GET/POST …/collaborators`, `DELETE …/collaborators/:userId`, `GET …/versions`, `GET …/versions/:n`, `POST …/versions/:n/restore`; `POST studio/imports/parse`, `imports/document`, `imports/photo`, `imports/voice`; `POST studio/aliases`, `studio/grid/slots`, `studio/grid/clues`, `studio/images/:mediaId/suggest`; `GET studio/voices`, `POST studio/tts` |
| Media | `POST media/presign`, `media/:id/complete`; `GET/DELETE media/:id`; `GET media/:id/avatar` |
| Rooms and matches | `POST rooms`, `GET rooms/mine`, `rooms/public`, `rooms/lobby`, `rooms/code/:code`, `rooms/:id`; `PATCH rooms/:id`; `POST rooms/:id/invites`, `rooms/:id/start`, `rooms/:id/close`; `POST rooms/:id/pin`, `DELETE rooms/:id/pin`, `DELETE rooms/:id/pin/mine`, `POST rooms/:id/call`; `POST rooms/:id/requests`, `DELETE rooms/:id/requests/mine`, `GET rooms/:id/requests`, `POST rooms/:id/requests/:requestId/approve`, `…/reject` (section 8.3); `GET invites/:code`; `GET matches/:id`; `POST rooms/:id/livekit/token`, `rooms/:id/livekit/mute`, `rooms/:id/livekit/kick` |
| Social and push | `GET social/friends`, `DELETE social/friends/:userId`, `GET/POST social/requests`, `POST social/requests/:id/accept`, `…/decline`, `GET social/blocked`, `POST/DELETE social/block/:userId`, `GET social/users`, `social/presence`, `POST social/invite-link`, `social/invite-link/:code/accept`; `GET social/head-to-head`, `social/head-to-head/:userId`, `social/head-to-head/:userId/games`, `POST/DELETE social/head-to-head/:userId/reset` (section 12.2); `POST push/devices`, `DELETE push/devices/:token` |
| Gamification | `GET me/progress`, `me/streak`, `me/badges`, `leagues/me`, `POST leagues/preference`, `GET daily` |
| Curation (curators, editors) | `GET curation/me`, `curation/queue`, `POST curation/quizzes/:id/pick`, `DELETE curation/quizzes/:id/pick/:type`, `POST curation/apply` |
| Subscription (flag-off) | `GET subscription/plans`, `subscription/me`, `POST subscription/checkout`, `subscription/cancel` |
| Analytics | `POST analytics/events` |
| Moderation (super admins only, section 12.1) | `GET admin/moderation/banned`, `admin/moderation/warned`, `admin/moderation/users/:id`, `admin/moderation/rooms`, `admin/moderation/rooms/:id`; `POST admin/moderation/users/:id/warnings`, `…/ban`, `…/unban`, `admin/moderation/rooms/:id/watch` |

Admin routes (`/api/admin/*`) serve the Lamma admin pages of the Architecto web app and are not
part of the app, except `/api/admin/moderation/*`, which a super admin calls with their own session.

### 4.1 Localization

| Locale | Meaning | Notes |
|---|---|---|
| `ar-EG` | Egyptian Arabic | the default for new users and for requests without a preference |
| `ar` | Modern Standard Arabic (fusha) | replaces the old `ar-SA`; legacy `ar-SA` is accepted anywhere and stored as `ar` |
| `en` | English | |

- Resolution for everything the server writes: an explicit `?lang=` (content only) > `user.locale`
  > `Accept-Language` > `ar-EG`. `user.locale` only applies on routes that read the bearer; public
  routes such as `feature-flags` and `invites/:code` follow `Accept-Language`, so keep the
  header in step with the saved preference. Send `Accept-Language` on every request so sign-up, login and
  password-reset responses already come back in the device language; after sign-in the saved
  preference wins over the header.
- Switch with `PATCH /api/auth/me { locale }`. The socket reads the locale once at connect, so
  reconnect it after changing the preference.
- Localized by the server: error `message` (switch on `code`, show `message`), emails, push and
  `notify` text (recipient's locale), the AI host's lines and voice and the match recap (the room
  `lang`, shared by everyone in the room), the referee `reason` (your locale), official mode
  `name`/`description`, `name` on categories, subcategories and maps, `name`/`description` on
  badges, `title` on daily missions, plan `name`/`description`/`features`, and the moderation
  message on a rejected media asset.
- Not localized: user-written content (quiz titles, prompts, comments, user-made modes). Catalogue
  rows keep their `*Ar`/`*En` pairs; the resolved field is the Arabic text for both Arabic locales
  and the English text for `en`.
- Content language is separate from the UI locale: a quiz, room or Daily Dose has its own `lang`.
  `GET /api/daily` without `?lang=` uses the user's locale. Only the quiz follows `lang`: the
  three missions, their progress and rewards are one set a day for everyone, and `played` is the
  player's Daily Dose of the day in any language. Search, `discover/random` and the public lobby treat a missing `lang` as
"all"; `GET /api/discover` without `lang` uses your locale for every section.
- `settings.hostVoice` must be an id from `GET /api/studio/voices` for the room `lang`; anything
  else is `INVALID_ROOM_SETTINGS` with `errors[]`.

## 5. Quiz document and rendering spec

Source of truth: `contracts/schemas/quiz-document.schema.json`. Worked examples for every
format, prompt medium and input: `contracts/fixtures/*.json` (seeded locally; find them with
`GET /api/quizzes?limit=50` and the tag `fixture:<name>`).

### 5.1 Reading a quiz

`GET /api/quizzes/:id` returns the card (title, author, `category` and `subcategory` objects,
counts, `ratingSum` and `ratingCount`: compute the average yourself), `doc` (the
**sanitized** published document), `answerKeys` (`{ salt, items: { [itemId]: hashedKey[] } }`),
`modes` (compatible modes, official first), `preload[]` (resolved media URLs, with the `attribution` credit to show beside a picture whose licence asks for one, else null) and `myBest`
(per-mode best when signed in). The sanitized document never contains `answer`,
`correctOptionId`, `correct`, `correctValue`, `correctPoint`, `correctEmoji`, `regionId`,
`orderIndex`, `bucketId`, `gridCells`, `poolOptionId`, `explanation` or grid-cell answers.
`explanation` usually gives the answer away, so it arrives with the answer instead (the check
call, the play result's `perItem[]` and `match:reveal`). In PICTURE_BOX quizzes item `mediaId`s
are removed and `doc.media[]` is in an order unrelated to the items: never pair a box with a
picture by position. A quiz that was never published (only its author sees it) comes back with
`doc`, `answerKeys` and `myBest` set to `null` and no `preload`. The response also carries `bank`:
`null` for an ordinary quiz, and for a question bank the round the reader was dealt (section 5.5).

`GET /api/quizzes?lang=&format=&formats=&tag=&categoryId=&subcategoryId=&authorId=&source=community&difficulty=&sort=new|popular|rating|featured&cursor=&limit=`
(`limit` 20 by default, at most 50; `formats` is a comma list that replaces `format`; `tag=party` lists the starter packs for parties; `tag=topic` lists the question banks and nothing else (section 5.5); `source=community` lists only what players made and shared, never Lamma's own catalogue or AI quizzes, and with `sort=popular` the most played first) → `{ items, nextCursor }` of cards in the same shape.

**Premium packs.** An admin marks a pack premium. Every quiz card the API returns carries
`isPremium: boolean`, and a premium pack stays in the quiz list, in search and in its category:
show it with a lock, never hide it. It is played by a plan that holds the `premiumPacks`
capability (`subscription/me`; Pro holds it, and an admin may open it to the free plan, in which
case it is listed in `launchPerks` like any other).

- `GET /api/quizzes/:id` carries `locked: boolean`. For a premium pack read without the
  capability, or with no token, it is `true`: the card is there, `doc`, `answerKeys`, `myBest`
  and `bank` are `null` and `preload` is empty. Show the card and the paywall. Everywhere else it
  is `false`, also for the pack's own author. Read with an expired token a premium pack answers
  401, as a question bank does: refresh and ask again.
- `POST /api/quizzes/:id/plays`, `POST /api/quizzes/:id/check` and
  `GET /api/quizzes/:id/bingo-card` on a pack that is locked for the caller answer 403
  `PREMIUM_REQUIRED`.
- In a room the host's plan decides for everyone. `room:start` and `POST /api/rooms/:id/start`
  answer 403 `PREMIUM_REQUIRED` to a host without the capability; a host who holds it plays the
  pack with every player in the room, whatever their plans. Offer the paywall to the host only.
- `GET /api/quizzes?premium=true` lists only premium packs, `premium=false` only the others;
  without it both are listed. Likewise `bank=true` lists only question banks and `bank=false`
  only quizzes played whole (0.37.0): `tag=party&bank=false` is every starter pack, however
  little played, without the topics.
- Nothing chosen for the player is premium: the Daily quiz, `GET /api/discover` (every section;
  give premium packs a section of their own from `premium=true`), `discover/random`, the quizzes of an
  AI pack and Showdown's own choice. A Showdown `quizId` that is premium answers 404
  `SHOWDOWN_QUIZ_UNAVAILABLE`.

**Category on a card.** Every quiz card the API returns, full or light, carries `categoryId` and
`category: { id, slug, nameAr, nameEn, icon } | null`: these cards, the studio's, search,
discover, random and creator cards, the Daily quiz, and the `quiz` nested in pack items, playlist
items, favorites and play history. `category` is `null` exactly when `categoryId` is (a quiz
without a category), `category.id` equals `categoryId`, and `icon` is the category's emoji or
`null`. Show `nameAr` for both Arabic locales and `nameEn` for `en` (section 4.1); a card needs no
lookup in `GET /api/categories` to draw its category chip. Only the full card also carries the
`subcategory` object.

**Round size on a card.** The same cards carry `drawCount`: `null` for an ordinary quiz, the
number of questions in a round for a question bank, where `itemCount` is the size of the pool
(play history rows have neither count).

### 5.2 Item anatomy

Every item has a `prompt` and an `input`:

| `prompt.kind` | Render |
|---|---|
| `text` | the question text |
| `image` | the `media[mediaId]` picture (zoomable, never cropped) with optional caption `text` |
| `audio` | play `media[mediaId]` (≤ 15 s); show a replay button; `durationMs` |
| `tts` | host-voiced line; the audio URL arrives with the item (live) or in `preload` (solo); show `text` only after the audio played once |
| `emoji` | `text` rendered large |
| `video` | v1.1 |

| `input.kind` | Widget | Local check | Payload sent to the server |
|---|---|---|---|
| `typed` | text field pinned above the keyboard, autocorrect off, no submit button; match on every keystroke; haptic on hit; clear on hit | normalize (section 6) → hash with `answerKeys.salt` → compare with `answerKeys.items[itemId]` | `{ text }` |
| `handwriting` | digital-ink canvas, on-device recognition (ML Kit, Arabic model); candidates matched like typed | same as typed per candidate | `{ text }` (best candidate) |
| `voice` | push-to-talk, on-device speech; candidates matched like typed | same as typed | `{ text }` |
| `mcq` | `input.options` (text, image or audio options); shuffle when `settings.shuffleOptions` | hash `opt:<optionId>` | `{ optionId }` |
| `true_false` | swipe right = true, left = false | hash `tf:1` / `tf:0` | `{ value }` |
| `tap_region` | CLICKABLE: tappable `pool` chips; PICTURE_CLICK: hotspots over `image`; MAP: regions of the SVG map | hash `pool:<id>` or `region:<id>` | `{ regionId }` (pool option id or region id) |
| `drag_order` | ORDER_UP rows to drag; submit the whole order | hash `order:<index>` per item | `{ order: [itemId…] }` |
| `drag_bucket` | SORTABLE chips dragged into `buckets` | hash `bucket:<id>` | `{ assignments: { itemId: bucketId } }` |
| `slider` | `input.range` slider with the unit | none (server) | `{ value }` |
| `point_map` | drop a pin on the map; show distance after reveal | none (server) | `{ lat, lng }` |
| `emoji` | `input.emojiOptions` picker | hash `emoji:<emoji>` | `{ emoji }` |

Hash: `sha256(salt + ":" + key)` hex. Typed keys are the normalized text; other kinds use the
literal prefixed strings above. Slider and point_map have no local check: call
`POST /api/quizzes/:id/check { version, itemId, payload, modeId? }` (`modeId` must be a published
mode) →
`{ isCorrect, closeness, reveal, explanation }` (10 per second per user) or wait for the play
result. A quiz can disable `handwriting`/`voice` per item through `settings.allowedInputs`.

### 5.3 Format renderers

| Format | Layout |
|---|---|
| CLASSIC | list; `columns` are extra columns (`item.columns[key]`, `hint` is the usual one); answered rows fill in; typed by default. With `settings.layout: 'paged'` it is a set of questions instead: one at a time, a typed answer matches only the question shown, and the player may skip to the next open one |
| MULTIPLE_CHOICE | one item at a time; options grid |
| CLICKABLE | prompt list plus a shuffled chip pool; tapping the right chip fills the row |
| PICTURE_CLICK | `image` with pinch-zoom; `regions[].shape` in image pixels (rect, polygon, circle) |
| MAP | load the SVG by `mapAssetId` (`GET /api/maps/:ref` → regions + `svgUrl`); regions reference `svgId` |
| GRID | `grid.rows × grid.cols` cells; `block` cells are black; `number` labels; `clues.across/down`; typed per cell; an item is solved when its word is correct (check per word with the item's hash) |
| ORDER_UP | draggable rows; submit once |
| SORTABLE | chips dragged into `buckets` |
| SLIDESHOW | one slide at a time: `item.prompt` (image) with caption; input per item |
| PICTURE_BOX | grid of covered boxes; a correct answer reveals that box's picture: the item's `mediaId` arrives in `reveal.mediaId` (check call, play result `perItem[]`, `match:reveal.correct`), so preload `doc.media[]` and look it up by id |

Timing: `settings.timeLimitSec` is the whole-quiz budget for `timer.kind = "quiz"` modes;
`timer.kind = "perItem"` uses `timer.seconds` per item. Record `latencyMs` per item from the
moment the item was shown. Keep 60 fps on a low-end Android device while the timer runs: this
is Sporcle's most common complaint and our main differentiator in the typed formats.

### 5.4 Submitting a play

`POST /api/quizzes/:id/plays`

```json
{ "version": 1, "modeId": "<id or slug>", "difficulty": "HARD", "durationMs": 61234, "finished": true, "context": "SOLO",
  "answers": [{ "itemId": "i1", "payload": { "text": "القاهرة" }, "latencyMs": 2300, "wager": 300 }] }
```

`context` is `SOLO`, `DAILY` or `PACK`; a pack play also sends `packId` (section 11.5) so the
pack marks the quiz as played. `finished` defaults to `true` when omitted; send `false` for an
abandoned play. An `itemId` sent twice is 400 `DUPLICATE_ANSWER`, one that is not in the document
400 `UNKNOWN_ITEM`. In wager modes an answer without `wager` bets `min`.
`difficulty` is the level the game was set up at, `EASY`, `MEDIUM` or `HARD` (section 7,
"Difficulty levels"); omit it for `MEDIUM`. Draw `RANDOM` in the app before playing and send the
drawn level: the server scores with the effective rules of that level and refuses `RANDOM`.

Response: `{ playId, score, maxScore, correct, total, bestStreak, xpAwarded, rank, perItem: [{ itemId, points, isCorrect, closeness, streak, reveal, explanation }], progress: { streak, missions, level: { level, xpIntoLevel, xpForNextLevel, previousLevel } }, bingo, canDare }`.
`explanation` is a string or `null`. `rank` is your place on the (quiz, mode) leaderboard from
your best entry, with the leaderboard's own order (score, then time, then whoever set it first),
so a play below your best still shows your best's place; `null` when the play does not rank.
In wager modes each answer's `wager` is clamped server-side as described in section 7, and
`score` can go negative. `perItem[]` lists every item; answered ones also echo the `payload` you
sent, while unanswered ones carry no `reveal` and no `closeness` (use the check call if you want
to show their answer). `progress` is `null` for an unfinished play, `bingo` is `null` outside
Bingo modes. `progress.level` is the player's level once this play's XP and the rewards of the
missions it completed are in (the same three fields as `GET /api/me/progress`, section 13);
`previousLevel` is the level before them, so `level > previousLevel` is the moment to celebrate a
level-up. An unfinished play still earns its `xpAwarded` but has no `progress`: read the level
from `GET /api/me/progress`.

Rules the server applies: duplicate `itemId` → 400; unanswered items count as wrong; after a
minefield (`lives`) or sudden-death stop the remaining answers are ignored; guests and
unfinished plays never enter the leaderboard; `gaveUp: true` records the play without ranking.
Send `leftApp: true` when the app went to the background while a question was open (not for
inactive alone: a call banner or Control Center). Under a per-item timer, take that question away
in the app as if its time ran out, and the play ranks as usual; under any other timer the play is
saved and earns XP but is kept off the leaderboard (`rank: null`); say so on the results.
Timing is clamped server-side: each `latencyMs` counts as at least 250 ms and at most the item
timer, and the stored `durationMs` is at least the sum of the answer latencies and at most items ×
the per-item limit. Send the real measurements; the clamps only stop impossible values.

Trivia Bingo (a `bingo.enabled` mode on a CLICKABLE quiz): first
`GET /api/quizzes/:id/bingo-card?modeId=&difficulty=` → `{ cardSeed, size, cells: [{ id, text, mediaId }], lineBonus }`
(`lineBonus` follows the level's base points, so pass the level you will play at).
Render the `size × size` card from `cells` (row-major) and mark a cell when the player taps the
pool option that answers the current item. Send `cardSeed` with the play; the response adds
`bingo: { size, cells, marked, lines, bingoAtItem, bonus }`, where `cells` and `marked` are
plain pool-option ids (the dealt card from `GET …/bingo-card?modeId=&version=`, which needs a
bearer, holds full option objects in `cells`). The first completed row, column or
diagonal ends the play (`bingoAtItem` is 1-based; later answers are ignored) and adds
`lineBonus`. Without `cardSeed` the play is refused (`BINGO_CARD_REQUIRED`); a pool smaller than
2×2 cannot be played in Bingo (`BINGO_POOL_TOO_SMALL`); dealing a card for a mode without Bingo is 400 `MODE_NOT_BINGO`, for an
unpublished quiz 404 `QUIZ_NOT_PUBLISHED`. `maxScore` includes one `lineBonus`. Read `size`
instead of assuming 5.

### 5.5 Question banks (topics)

A question bank is a quiz with `drawCount` set (10 at launch) and a pool of hundreds to
thousands of multiple-choice questions (`itemCount`). A question is text, or a picture
(`prompt.kind: "image"`, `prompt.mediaId`, the question in `prompt.text`) with text options,
exactly like a picture question of any quiz: the round's `doc.media` and `preload` carry the
pictures of that round only, with their `attribution` credit to show. It is read and played with the routes above;
the server deals the questions, so a client that knows nothing of banks plays them correctly.

**Reading.** `GET /api/quizzes/:id` returns one **round**: `doc.items` has `drawCount`
questions, easy first, then medium, then hard (4, 4 and 2 of 10), and `answerKeys.items` has
only their keys. Do not set `shuffleItems` yourself: play them in the order sent unless the mode's
`order` is `random`. The response adds:

```json
"bank": { "drawId": "…", "drawCount": 10, "total": 320, "seen": 40, "roundsLeft": 92, "finished": false }
```

`total` is the pool size, `seen` how many of its questions this player has been dealt at least
once, `roundsLeft` how many rounds are still to deal (the one in this response included), and
`drawId` names the round.

- A signed-in player (a guest too) gets **the same round on every read** until a play is
  submitted for it. So the quiz page, the play screen and a room screen may all read the quiz;
  the play that follows answers the round they all saw. The next read after that play deals
  another round, so refetch the quiz before "Next round" and never replay a cached copy.
- **The level chooses the questions** (0.38.1): `GET /api/quizzes/:id?difficulty=EASY|MEDIUM|HARD`
  deals a round of that level, filled from the nearest one when it runs out of unseen questions.
  Send it when the play starts, with the level the play is submitted at (draw `RANDOM` first). It
  swaps an unplayed round of another level, so the quiz page and the lobby read without it. If a
  finished play of this quiz still waits in the outbox, send that first.
- Questions the player has not been dealt come first: a player goes through the whole pool
  before any question returns. No question is dealt to one player more than **3 times**. When
  fewer than 3 questions are left, the topic is finished for that player: the response is 200
  with `doc: null`, `answerKeys: null`, `preload: []` and `bank.finished: true`. Show "you have
  finished this topic" and keep the card; new questions added later open it again. The last
  round of a topic can be shorter than `drawCount`.
- Without a token the round is drawn fresh each time and kept nowhere (`bank.drawId: null`). With
  an **expired** token the answer is 401 `UNAUTHORIZED` (on banks only), so the usual
  refresh-and-retry gives the player their own round.

**Playing.** `POST /api/quizzes/:id/plays` is unchanged: send the answers by `itemId` with the
quiz `version` you read. The server scores **the round**: `total`, `maxScore` and the time limit
cover its questions, the unanswered ones count as wrong, and `perItem[]` lists the round. The
whole round then counts as seen, also when the play is unfinished or given up. The response adds
`bank: { drawCount, total, seen, roundsLeft, finished }`, the state after this play.

A play is never refused for naming the wrong round, so nothing a player played is lost:

| The answers belong to | Scored against | Counts as seen | Ranks |
|---|---|---|---|
| the round the player holds | that round | the whole round | as any play does |
| the round before it (a play sent twice, or sent late from the outbox) | that round | nothing more | no (`rank: null`) |
| neither (a round read without a token, or on another device) | the answered questions, with `total` raised to `drawCount` | the answered questions | no (`rank: null`) |

Only a play with more answers than a round holds is 400 `BANK_ROUND_MISMATCH`. `check` and
`disputes` work on a bank as on any quiz. The leaderboard of a bank compares rounds of different
questions; full rounds share one split by level, which keeps their scores comparable.

**Progress.** `GET /api/me/bank-progress` (bearer) → `{ items: [{ quizId, seen, total, rounds,
roundsLeft, finished }] }`: one row per bank the caller has opened, most recent first. `rounds`
is how many they submitted. A bank that is not in the list is untouched.

**Listing.** `GET /api/quizzes?tag=topic&lang=<lang>` lists the banks (cursor paging as usual).
Banks carry the tag `party` too, so the party picker (`tag=party`) offers the topics beside the
starter packs.
They also appear in search, discover and the category lists like any quiz; tell them apart by
`drawCount !== null` and show "`drawCount` questions a round · `itemCount` in the topic". The
Daily Dose and AI packs never pick a bank.

Lamma's premium packs are banks as well (10 questions a round), so they carry the `topic` tag:
ask for the topics with `premium=false`, and give the premium packs their own section.

**In a room.** A match or a Showdown on a bank plays one round: the host's `itemCount` when
they chose one, else `drawCount` (`match:started.quiz.itemCount` is the number played).
- **The level chooses the questions.** When the start names a level (`room:start.difficulty`,
  else `settings.nextDifficulty`), the round holds questions of that level only, filled from the
  nearest level when it runs short (`contracts/difficulty.md`, "Topic rounds in a match"). So
  show the level picker for topics in the party setup, and put the choice in
  `settings.nextDifficulty`: an auto-rematch reads it from there, not from the last
  `room:start`. With no level the round is mixed (4 easy, 4 medium, 2 hard), as before.
- The round skips what the room's players were dealt (solo or live) and what this room was dealt
  in the last 24 hours, so a rematch brings new questions. A match never finds a topic finished.
- At the podium the questions asked count toward every player's 3 views, the host's included:
  refresh `me/bank-progress` and a topic card's `bank` after a match.

Leaderboards: `GET /api/quizzes/:id/leaderboard?modeId=&scope=global|country&limit=` →
`{ modeId, entries: [{ rank, userId, name, username, avatarUrl, bestScore, bestTimeMs, country }], me: { rank, bestScore, bestTimeMs } | null }`.
`limit` is 50 by default, at most 100; `scope=country` falls back to global for a caller without
a country (guests included).
History: `GET /api/me/plays?cursor=&q=` (20 per page, newest first) → `{ items: [{ id, score,
maxScore, correct, total, durationMs, finished, gaveUp, context, difficulty, createdAt, modeId, quiz: { id,
title, format, lang, coverMediaId, categoryId, category } }], nextCursor }`. Only `modeId` is returned: resolve the mode
name from `GET /api/modes` when you show it. `q` filters by quiz title (trimmed, case-insensitive
substring, at most 100 characters; blank means no filter) and combines with `cursor`.

## 6. Answer matching

Port `contracts/answer-match.md` to Dart exactly and run `contracts/vectors.json` in the app's
test suite (CI on the backend runs the same file). Per-quiz overrides arrive in
`doc.settings.typedMatching` (`fuzzy`, `stripArticle`, `unifyHamza`, `foldTaaMarbuta`,
`foldAlefMaqsura`). Fuzzy matching (Damerau-Levenshtein ≤ 1 on keys of five or more characters)
is only used when the creator turned it on. Handwriting and voice candidates go through the same
normalizer, so one implementation serves three inputs.

## 7. Modes

`GET /api/modes?format=` (official first) → a plain array (no pagination, at most 100) of
`{ id, slug, name, description, isOfficial, rules, applicableFormats, status, plays, authorId,
createdAt, updatedAt }`, where `rules` is the full rules object with every default filled in.
`GET /api/modes/:idOrSlug` returns one. Official modes return `name` and `description` in your
locale; user-made modes come back as written. Only published modes can be fetched or played: a
draft (created with `publish: false`) is visible in `GET /api/modes/mine` only, and anywhere else
its id answers 404 `MODE_NOT_FOUND`. The list leaves out the modes nobody has to choose between
(0.41.0): `minefield`, `forced-order`, `random-order`, `live-5`, `showdown` (the 1v1 picks it by
itself) and `teams` (an app with the screens of section 8.2 reads it by its slug and adds it to
the modes a room may pick, 0.42.0); each still plays, and `GET /api/modes/:idOrSlug` still
returns it. Official slugs:
`classic`, `minefield`, `forced-order`, `random-order`, `sudden-death`, `speed-run`,
`wager-party`, `buzzer`, `live-5`, `showdown`, `trivia-bingo`, `party`, and `aflam` and `teams`
while their flags are on. Rules schema: `contracts/schemas/mode-rules.schema.json`.

`teams` is live-only (solo plays answer 400 `MODE_LIVE_ONLY`) and plays any quiz: two teams,
every member proposes an answer, the captain locks the team's one. Its rules are
`team: { enabled: true, size: 2, answer: 'captain' }` with a per-item timer. A mode is a Teams
mode when `rules.team.enabled && rules.team.answer === 'captain'` (test that, not the slug:
creators can build their own); it excludes wager, buzzer, bingo, suddenDeath, minefield and
party. The whole game is in section 8.2.

`aflam` plays no quiz (`applicableFormats: []`): choosing it skips the quiz picker, and a list
filtered by `format` never shows it. It is live-only and for two sides over video; its rules
block is `aflam: { enabled, targetScore, pickSeconds, actSeconds, resultSeconds, hints }`, and
the Mode Builder cannot turn it on. The whole game is in section 8.1.

`where-is-it` and `hidden-picture` belong to the games shelf (section 7.1) and are never in
`GET /api/modes`.

`party` is live-only (solo plays answer 400 `MODE_LIVE_ONLY`): the host referees instead of
playing, every player spends the confidence values 1..itemCount once each, the host paces each
reveal and may flip a verdict, and a voted finale question with a free bet closes the match. Its
rules block is `party: { enabled, hostPlays, uniquePicks, reviewSeconds, finale: { enabled,
voteSeconds, wagerSeconds }, flow? }`; it needs a per-item timer and excludes wager, buzzer, bingo,
team, suddenDeath and minefield. The match loop is in section 8 ("Party"). The optional
`flow: 'referee' | 'table'` is chosen per match by the host (section 8, "Party, table flow") and
is missing from the mode itself, which means `referee`.

Mode Builder: `POST /api/modes { name (2–40 characters), description? (≤ 300), rules (partial),
applicableFormats (at least one), publish? }`,
`PATCH /api/modes/:id`, `POST /api/modes/:id/publish`, `DELETE /api/modes/:id`, `GET /api/modes/mine`.
Invalid combinations return 400 with `code: "INVALID_MODE"` and an `errors[]` list (for example
"wager requires a per-item timer", "bingo applies to CLICKABLE quizzes only", "team size must
be between 2 and 4", "wager.min must be at least 1"). Editing someone else's mode (official ones
included) is 403 `NOT_MODE_AUTHOR`. With `mode_builder` off, create, `PATCH`, publish and
`DELETE` answer 403 `MODE_BUILDER_OFF`.

What the client renders from a mode: `timer`, `order` (forced = next item only; random =
shuffle `items` once per play), `minefield.lives` (hearts), `hints` (`afterSeconds` reveals
`item.hint` after `hintDelaySec`), `showWrongInRed`, `giveUpAllowed`, `revealAtEnd`, `wager`
(ask before each item; offer `min` to `min(max, max(score, min))`, where `score` is the player's
score before the item: the server clamps every bet to that range in solo plays and live matches,
so a player at zero can still bet `min`. `wager-party` uses 100–1000), `team`, `buzzer`, `suddenDeath`, `bingo` (section
5.4 solo, section 8 live), `tolerance` (slider percent, map kilometres: full points inside,
linear decay to zero at three times the tolerance).

Every leaderboard is keyed by (quiz, mode), so a user-made mode has its own ranking.

### 7.1 Games shelf

Short games that explain themselves, each opened from a card of its own (0.43.0). They are not
modes to choose for a quiz, so do not add them to a mode picker.

`GET /api/games` (public) → `{ games: [{ key, mode: { id, slug }, quizId, roundSize, solo,
room }] }`, in the order to show them. Show the cards whose `key` you know and skip the rest.
A game that is switched off, or whose pack is not on this server, is not in the list.

- **Solo** is an ordinary play: `GET /api/quizzes/{quizId}` deals a round of `roundSize`
  questions (section 5.5; `modes` is the game's one mode), `POST /quizzes/{quizId}/check` after
  an answer, `POST /quizzes/{quizId}/plays` with `modeId: mode.slug`. The pack never finishes.
- **In a room** it is an ordinary match: `nextQuizId` and `nextModeId` in the room settings,
  then `room:start { roomId, quizId, modeId }`. `itemCount` and `itemSeconds` work as for any
  quiz. The mode and the pack go together: anything else is 400 `MODE_NOT_APPLICABLE`.

`where-is-it` («فين ده؟»): items are `{ prompt: { kind: 'image', mediaId }, input: { kind:
'point_map' } }` with no text, and the answer is `{ lat, lng }`. Closeness is 1 within 25 km of
the place, then `((reach - km) / (reach - 25))^2` with `reach = rules.tolerance.mapReachKm`
(3000, or the item's own `input.tolerance.km` when that is less: a pack about one country, whose
`mapAssetId` and `regions` are that country's), and 0 from there on; the points are the item's points times that. The reveal has
`point`, and the place's name is the `explanation`. `match:reveal.perPlayer[].payload` carries
everyone's pin: draw them all.

`hidden-picture` («الصورة المستخبية»): multiple choice over a photo. While `rules.pictureCover`
is `tiles`, cover the photo and lift the tiles evenly from the moment the question opens to the
end of its time, in an order every client works out from the item id, so a room sees one
picture. Uncover it all at the reveal. An early answer is worth more through the speed score.

#### Games with no quiz

`GET /api/games` also returns `boards: [{ key, mode: { id, slug }, solo, room }]` (0.45.0): the games
that have no pack, so no `quizId`. Show them on the same shelf, before `games`.

**In a room**: `nextModeId` (and `nextBoardLength`: `SHORT | NORMAL | LONG`) in the room settings, then
`room:start { roomId, modeId, length? }` with no `quizId`. The match, its phases and every payload
are in `contracts/events.md` ("Games with no quiz").

**Alone** (a session is needed, a guest's is enough): `POST /api/boards/{key}/plays` → `{ playId, game,
best, limitMs, … }`, then `POST /api/boards/plays/{playId}/finish` → `{ score, previousBest, record,
correct, total, ms, xp, streak, level, … }`. Finishing twice answers the same, so a retry is safe.
`GET /api/boards/best` → `{ best: { [key]: score } }`. A game switched off is 404 `BOARD_OFF`.

- `quick-eye`: the start has `deals: [cardA, cardB][]`, more than a minute can use, and `freezeMs`.
  Judge the taps on the phone (the shared picture is the one on both cards; a wrong tap freezes
  the player), and send them all at the end: `finish { taps: [{ symbol, at }] }`, `at` in ms from
  the start of the minute. Send wrong taps too. The server scores the list again.
- `spot-the-difference`: the start has `photo` (as in the room, plus `level` 1 to 3) and `total`.
  Load both pictures, then `POST /api/boards/plays/{playId}/move { ready: true }` starts the clock.
  Each tap is `move { x, y }` → `{ status: 'right', spot, left, done } | { status: 'wrong',
  freezeMs } | { status: 'frozen' | 'taken' | 'late' }`. Finish at the last change, at `limitMs`,
  or when the player gives up: the result adds `spots`, `found` and `misses`. Show the picture's
  credit (`attribution`), which says it was edited.
- `memory-pairs`: the start has `cards` (every `face` null) and `total` pairs. `move { card }` →
  `{ status: 'open', card, face, pair: boolean | null, done }`; two that are not a pair close when
  the next card is turned over. Finish when `done`; before that it is 409 `BOARD_PLAY_OVER`.
- `draw-and-guess` (0.46.0): the start has `doodles: [{ lines, letters: { ar, en }, keys }]` (`total`
  of them), `side` (255), `itemMs` (25000 for each), `salt` and `credit`. `lines` are `[x, y, x, y…]` on a
  square of `side`: draw them one after the other. `keys` are the salted keys of every name that is
  right, as in a play's document, so the app can take the name while it is typed; then, or for any
  other text the player sends, `move { item, text, ms }` → `{ status: 'right', word: { ar, en },
  points, done } | { status: 'close' | 'wrong' | 'late' }`, and `move { item, pass: true }` when the
  player gives up or the time is over → `{ status: 'passed', word, points: 0, done }`. Items go in
  order, and one sent twice answers the same. `points` are 100 falling to 40 with `ms`. Finish when
  `done`. Show `credit` by the doodle: the drawings are from Google's Quick, Draw! set, CC BY 4.0.

`art` is an emoji: draw it with the app's own picture set.

#### Extra sets

Every card of both lists carries `sets: [{ key, name, quizId?, itemCount, isPremium, solo, room }]`
(0.48.0, flag `game_sets`; `[]` while it is off): the same game with other pictures or words. Offer them
on the game's own page, beside the free ones, never as another card on the shelf. `name` is in the
caller's locale. They are premium, opened by the same plan or pass as the premium packs; whether this
player may use one is the server's word.

- A set with a `quizId` is a pack. Alone and in a room it is played as the game's own pack is, with
  this `quizId` (section 5.1, "Premium packs": `locked`, `PREMIUM_REQUIRED`).
- One without is asked for by `key`: alone `POST /api/boards/{game}/plays { set }`, in a room
  `nextGameSet` in the settings (`null`: the game's own) and `room:start { roomId, modeId, length?, set? }`.
  Without the plan (in a room: the host's) both are 403 `PREMIUM_REQUIRED`.
- `solo: false` or `room: false`: that set is not played that way; leave it out there.
- A round of a set cannot be sent as a dare (`canDare: false`), and a night of four games never uses one.

#### A night of four games

«سهرة» (0.47.0, flag `room_evening`): one button for a room that does not want to choose.
`room:start { roomId, modeId: 'evening' }` runs four short games with one table; the host can press
«Next» or end it. Show `RoomState.evening` and every `room:evening` as they are
(`contracts/events.md`, "A night of four games"). Put it on the shelf with the room games, for two
players or more.

### 7.2 Dares: beat my score

«تقدر تجيب أكتر؟» (0.47.0, flag `score_dares`). A player sends the round they just finished; the
friend plays exactly the same one, and both scores show. It lasts 24 hours.

1. Offer it on the result while `canDare` is true (in the result of `POST /quizzes/:id/plays` and of
   `POST /boards/plays/:id/finish`). `POST /api/dares { playId, kind }` (`quiz` or `board`) →
   `{ code, link, expiresAt }`. Asking twice for one play answers the same. `link` is
   `<APP_LINK_BASE>/d/<code>`; an app must also open `lamma://d/<code>`. 400 `DARE_NOT_POSSIBLE` for
   a round that cannot be sent: given up on, left, without points, a premium pack, a bingo card, or
   a game with no quiz finished more than an hour ago.
2. `GET /api/dares/:code` → `{ code, link, from: { id, name, avatarUrl }, mine, quiz: QuizCard | null,
   game: key | null, mode: { id, slug, name } | null, difficulty, score, correct, total, ms, createdAt,
   expiresAt, over, myAnswer: { score, correct, total, ms, outcome } | null, answers: [{ user, score,
   correct, total, ms, outcome, at }], serverNow }`. `outcome` is what the answer did to the dare:
   `beaten`, `kept` or `tied`. `answers` is empty until you have played it, unless it is yours.
   `over` is true after its day, or when its quiz is gone.
3. To play a dare on a quiz, `GET /api/dares/:code/round`: the same shape as `GET /quizzes/:id`, with
   the dare's questions and `bank: null`. Play it in `mode`, at `difficulty`, and send the play with
   `dare: code`, `modeId`, `difficulty` and the `publishedVersion` you were given. For a game with no
   quiz, `POST /api/dares/:code/plays` answers as `POST /boards/:key/plays` does; the rest is the same.
4. Only the first play sent counts, one given up on included. Then the round is not handed out again (400
   `DARE_ANSWERED`), and whoever sent it gets a push: `dare_beaten`, `dare_kept` or `dare_tied`.
   A play sent up to an hour after the end still counts; later, it is kept as an ordinary play.

`GET /api/dares` → `{ items: Dare[], serverNow }`: the ones I sent or answered this week. Guests send
and answer dares too. Players who blocked each other do not see each other's (404).

### Difficulty levels

Every game is set up at a level: `EASY`, `MEDIUM`, `HARD` or `RANDOM` (one level drawn per play or
match, never per item). The level is an overlay on the chosen mode's rules, applied once
(`contracts/difficulty.md`, vectors in `contracts/difficulty-vectors.json`; the app ships the same
`applyDifficulty`, so the HUD and the server agree). `MEDIUM` is the mode as written. `EASY` gives
×1.5 timers, +2 minefield lives, no wrong penalty, a gentler speed curve and ×0.8 base points.
`HARD` gives ×0.7 timers (never under 3 s per item or 30 s per quiz), one life in minefield, no
hints, a wrong penalty of at least 25 % of the base points, a steeper speed curve and ×1.3 base
points. Nothing else changes, so every mode stays valid at every level; the quiz document's own
`settings.timeLimitSec` is scaled the same way (`scaleSeconds`).

Where it travels: solo plays send the resolved level in `POST /api/quizzes/:id/plays { difficulty }`
(draw `RANDOM` in the app first; sending it is 400) and read it back on `GET /api/me/plays`;
`GET /api/quizzes/:id/bingo-card?difficulty=` returns the matching `lineBonus`; rooms preview it in
`settings.nextDifficulty`, start with `room:start { difficulty? }` and receive the resolved level in
`match:started.difficulty` and the snapshot (section 8). Showdown and the Daily Dose always play
`MEDIUM`. On a question bank a room's level also chooses the questions (section 5.5). Leaderboards stay keyed by (quiz, mode): harder levels are simply worth more points.
Content stays tagged separately (`quiz.difficulty` and `item.difficulty`, `EXPERT` included) and
keeps scaling points through `scoring.difficultyMult`; when the server picks a quiz for the player
(`GET /api/discover/random?difficulty=`, `GET /api/quizzes?difficulty=`, AI packs) it prefers
quizzes tagged with the level (`HARD` also matches `EXPERT`).

## 8. Realtime

Full catalog with payloads, phases, timing rules and error codes: `contracts/events.md`. The
executable examples are the socket suites in `test/e2e/`: `socket-room.e2e-spec.ts` (join, leave,
settings, promote, kick, media state, host migration), `socket-match.e2e-spec.ts` (a full match per
format, buzz, wager, resync, disconnect and pause, Bingo and team matches) and
`socket-showdown.e2e-spec.ts` (queue, pairing, bot).

Connection:
- Connect to `<API_URL>/game` with `transports: ['websocket']` and `auth: { token: <access JWT> }`
  (`socket_io_client`). Refresh tokens are rejected; banned users, email accounts that
  have not verified their address, and tokens issued before logout-everywhere are disconnected
  with an `error` event (`reason` says which; a ban is `reason: 'banned'` with `code`
  `ACCOUNT_SUSPENDED` or `ACCOUNT_SUSPENDED_REASON`, section 3.3). An account banned while
  connected gets `account:suspended` and is disconnected.
- **Wait for the `hello { userId, serverNow, recovered }` event before sending anything.** The
  connect ack arrives before authentication finishes; a `room:join` sent earlier fails with
  `UNAUTHORIZED`.
- Keep one socket per app session; the server joins your `user:` channel itself. Reconnect with
  backoff; connection-state recovery covers two minutes, and after any reconnect call
  `room:join` again (idempotent) and apply the `match` snapshot from its ack, then continue from
  events whose `seq` exceeds the snapshot's.
- Every client → server event takes an ack `{ ok: true, …data }` or `{ ok: false, error: { code, message } }`.
  Per-socket limits: 20 events/s, 5 answers/s (`RATE_LIMITED`).

Rooms:
- Create with `POST /api/rooms { title?, lang?, visibility?, settings? }` → `{ room: { id, code, settings, … } }`;
  settings are `maxPlayers` (2–12, or `null` for no limit; plan-limited: 8 free, no limit on Pro),
  `maxSpectators` (≤ 50), `videoEnabled` (forced off in PUBLIC rooms and in rooms with no player
  limit), `allowLateJoin`, `lang`, `hostVoice`, `autoRematch`, `listed` (a private room on the
  home list, section 8.3), and the lobby
  preview `nextQuizId` / `nextModeId` / `nextDifficulty` (nullable; what the host intends to start, shown
  to everyone through `room:settings_changed`; `room:start` still names the quiz and mode;
  `nextDifficulty` is `EASY | MEDIUM | HARD | RANDOM`), and the start options of the next match
  `nextItemCount` / `nextItemSeconds` / `nextPartyFlow` / `nextHostPlays` / `nextAnswerWay` (nullable; described with
  `room:start` below), and for Aflam `nextTargetScore` (3–30) / `nextActSeconds` (30–300)
  (nullable; section 8.1), and for a game with no quiz `nextBoardLength` and `nextGameSet` (nullable; section 7.1)
  (`contracts/schemas/room-settings.schema.json`).
- Join with `room:join { roomId }` or `{ code, inviteCode? }` → `{ snapshot: RoomState, match }`.
  `RoomState` = `{ room, players[], spectators[], scheduledRematch, teams, teamInfo, table, occasion, me: { role } }` (`table`, `occasion` and each player's `frame` and `celebration` are how the room is dressed, sections 14.1 and 14.2; `teams` is `{ userId: 0 | 1 }`, the sides players took for Aflam or Teams, sections 8.1 and 8.2, `{}` in a room that never played them; `teamInfo` is `[{ team, name, color, captainId }]`, both sides, section 8.2); members beyond `maxPlayers` or
  arriving during a match with `allowLateJoin` off become spectators. A room with no limit
  (`maxPlayers: null`) still stops seating players at a server ceiling the app is not told
  (100 by default); show such a room as having no limit and expect late arrivals as spectators.
- Host-only: `room:settings { roomId, patch }`, `room:kick`, `room:promote { userId, role }`
  (works mid-match: the player joins the running match and scores from the current item on;
  listen for `match:player_joined` or `match:role_changed`), `room:start { roomId, quizId, modeId, kind?, difficulty?, itemCount?, itemSeconds?, partyFlow?, hostPlays?, answerWay? }`
  (`kind: 'LIVE5'` picks five random items and always plays the `live-5` mode, whatever `modeId`
  says; `difficulty` falls back to `settings.nextDifficulty`, then `MEDIUM`, and `RANDOM` is drawn at
  the start; the start options are below). Everyone: `room:leave`, `room:ping { rtt }` (the server credits half your RTT, at most
  150 ms, on answers), `media:state { mic, cam }` (UI mirror). Also listen for `room:player_left`
  (`kicked` when removed), `room:kicked` (you were removed), `room:role_changed`,
  `room:presence`, `room:closed` and the `media:state` broadcast of others.
- Start options, for a host who wants a shorter or slower game, each optional: `itemCount`
  (1–100) plays that many of the quiz's items, drawn at start in the authored order unless the mode
  or the quiz shuffles (a count above the quiz plays it whole; Trivia Bingo always plays the whole
  quiz); `itemSeconds` (5–120) replaces the seconds of a per-item timer and is ignored by the other
  timers; `partyFlow: 'referee' | 'table'` and `hostPlays` choose how a party mode is paced and
  whether the host answers, and are ignored by other modes; `answerWay: 'choices' | 'typing'`
  (0.41.0) is how everyone answers the choice questions of the match. Send them on `room:start`, or store
  them in the room settings as `nextItemCount`, `nextItemSeconds`, `nextPartyFlow`, `nextHostPlays`, `nextAnswerWay`
  (each nullable; `room:start` without the option reads the setting): the lobby then shows
  everyone what will be played, and an auto-rematch plays the same game again. The effective
  values come back in `match:started` (`quiz.itemCount`, `itemTimeMs`, `rules`); read them from
  there, since the server clamps the count to the quiz. Only `ROOM` matches read them.
- `autoRematch: true` in settings replays the same quiz and mode after every podium:
  `room:rematch_scheduled` carries `startsAt` for a countdown and the room's `difficulty`, then the
  usual `match:pending` and `match:started`; `room:rematch_cancelled` says why it did not happen (`disabled`, `host_away`,
  `not_enough_players`, `start_failed`). It comes as soon as the cause happens, not when the
  countdown ends: the host turns `autoRematch` off (`disabled`), fewer than two connected players
  remain after a drop, `room:leave` or a kick (`not_enough_players`), or the host goes away with no
  connected player to take over (`host_away`). While the countdown runs, `RoomState.scheduledRematch`
  is `{ afterMatchId, quizId, modeId, difficulty, startsAt }` (otherwise `null`), so a player who
  rejoins counts down to `startsAt` again.
- `match:started` and the `MatchSnapshot` carry `difficulty`, the resolved level; their `rules` and
  `itemTimeMs` already have it applied, so render them as they come.
- Host migration: during a match, if the host socket is gone for 15 s the earliest connected
  player becomes host (`room:host_changed`); in the lobby the host changes only when the host
  sends `room:leave`. During an auto-rematch countdown a host who drops, leaves or is gone hands
  the room to the earliest-joined connected player at once (`room:host_changed`) and the countdown
  goes on; the new host can turn it off. A match with nobody connected goes to `PAUSED` and to `ABORTED` after 60 s;
  when someone returns it resumes at the current item's ROUND_INTRO.
- Back to the lobby: the match's host may stop it at any phase before PODIUM with
  `match:end { matchId }` (ack `phase: 'ABORTED'`; `NOT_HOST` for anyone else). Everyone gets
  `match:phase ABORTED` with `endedBy` (the host's userId); the room is OPEN again with every
  member still in it, so close the match screen and show the lobby, where the host can start
  another game. An ABORTED without `endedBy` is the pause timer's.
- Synonyms accepted for other clients (keep sending the names above): `match:sync` =
  `match:resync`, `match:ping` = `room:ping`, a flat `room:settings { roomId?, …patch keys }` with
  `modeId` / `quizId` read as `nextModeId` / `nextQuizId`, and `GET /api/game/modes` = `GET /api/modes`.
- Typing for the whole game (0.41.0): when `rules.answerWay` of the match is `typing`, show a text
  field and no choices for every question whose choices are all words, match the text to a choice
  on the device, and send that choice's `optionId`; text that names none is sent as it is and is a
  miss. Say which way was picked before the start: nobody changes it during the match. A question
  of pictures, a map or an order is answered as ever, and so are Trivia Bingo and Showdown.
- Public lobby: `GET /api/rooms/public?lang=`; mine: `GET /api/rooms/mine`; close: `POST /api/rooms/:id/close`.
- **Pinned rooms** (0.41.0). A room its host pins stays, with its name, when everyone leaves.
  `RoomState.room.ownerUserId` names its owner and is null for any other room; a rename, a pin and
  an unpin reach the room as `room:info_changed { title, ownerUserId }`.
  - `POST /api/rooms/:id/pin { title? }` → `RoomState`: from the host, who becomes the owner (the
    owner sending it again renames). A player owns at most 3 (409 `PINNED_ROOMS_LIMIT`,
    `params.max`). A Showdown room cannot be pinned.
  - Everyone seated when it is pinned, and everyone who joins later, keeps it (30 players at
    most): it is in their `GET /api/rooms/mine` and `room:join { roomId }` takes them in with no
    code or invite. `DELETE /api/rooms/:id/pin/mine` takes it off a player's list; they need the
    code to come back.
  - `GET /api/rooms/mine` puts pinned rooms first. Beside the usual fields an item has
    `ownerUserId`, `seated` (I hold a seat now: false for a pinned room I am out of) and
    `connected` (players in it now, 0 for an empty one).
  - Its owner is the host whenever they are in it, between matches. While they are away the
    earliest player there is (`room:host_changed`), and hosts games as ever, but cannot rename,
    unpin or close the room (403 `NOT_ROOM_OWNER`) or kick its owner.
  - `DELETE /api/rooms/:id/pin` → `{ closed }`, from the owner: it is an ordinary room again, and
    `closed: true` when nobody was in it. An owner who deletes their account lets their rooms go.
  - `POST /api/rooms/:id/call` → `{ notified, away, nextCallAt }`: "I am here, come and play",
    from any player in the room to those who keep it and are not in it (`room_call`). `away` is
    how many were missing and `notified` how many heard; `nextCallAt` (epoch ms) is when the room
    may call again, 10 minutes later, and null when nobody was reached. Too soon is 409
    `ROOM_CALL_COOLDOWN` with `params: { minutes, seconds }`: show the wait on the button. One
    player hears about the same room once in 30 minutes at most.
- `PATCH /api/rooms/:id { title }` → `{ title }` renames a room: the owner's of a pinned one, else
  the host's. A room's name is one line of at most 80 characters and passes the content rules
  (400 `CONTENT_POLICY`, section 11.6).
- **A room everyone went away from** (0.39.2). A dropped socket keeps its seat: the others get
  `room:presence { connected: false }` and the player comes back with `room:join { roomId }`.
  Only `room:leave` frees a seat, and the last leave closes the room at once, so send it when
  the player leaves on purpose. A room nobody has been connected to for 30 minutes is closed by
  the server (30 to 35 minutes after the last member went). No member is connected to hear
  `room:closed` then: the room is gone from `rooms/mine` and the home list, and `room:join`
  answers `ROOM_NOT_FOUND`. A lobby that comes back from the background rejoins after the
  reconnect; read that code on the rejoin as "this room has closed" and leave the screen.

Match loop:
- Phases: `STARTING (3 s; 8 s for Showdown) → ROUND_INTRO (3 s, or up to 8 s for an item with a picture,
  a sound or a video; ends as soon as everyone sent media_ready)
  → QUESTION (itemTimeMs) → LOCKED (250 ms) → REVEAL (4 s) → … → LEADERBOARD (5 s, every 5 items)
  → … → PODIUM (15 s) → ENDED`, plus `PAUSED` and `ABORTED` (above). `itemTimeMs` is the
  per-item timer, or the quiz timer divided by the item count clamped to 8–30 s, or 30 s when the
  mode has no timer. Count down locally from `endsAt` in `match:phase`.
- `match:item` arrives in ROUND_INTRO with the sanitized item, `preload[]` (media URLs) and the
  format extras (`pool`, `buckets`, `regions`, `image`, `mapAssetId`). Preload, then send
  `match:media_ready { matchId, itemIdx }`; QUESTION starts when everyone is ready, or after 3 s
  (8 s with media). Send it once the picture can be drawn, and also when it failed to load: the
  server does not know the difference, and the others are waiting.
- Answer with `match:answer { matchId, itemIdx, seq, answerId, payload }` where `seq` is the
  `phaseSeq` of the QUESTION phase, `answerId` is a client UUID you reuse on retry, and
  `payload` follows section 5.2. The ack status is one of `accepted`, `dup`, `late`,
  `wrong_phase`, `locked`, `not_player`, `beaten`; it never reveals correctness. Wait for
  `match:reveal { itemIdx, correct, explanation, perPlayer[] }`. QUESTION ends early when every
  active player has answered.
- Buzzer modes: `match:buzz { matchId, itemIdx }` first (ack `won`, `lost`, `wrong_phase` or
  `locked`); everyone receives `match:buzz_winner { itemIdx, userId, serverMs }`. Only the winner
  may answer (others are acked `locked`); a correct answer ends QUESTION, a wrong one locks the
  winner out (`lockoutAfterWrong`) and reopens the buzzer silently, so let the others buzz again.
  Wager modes: `match:wager { matchId, itemIdx, points }` for the current item during ROUND_INTRO
  or QUESTION before answering. A refused bet is not an error: the ack is
  `{ ok: true, accepted: false, wager: null }`, so check `accepted`. Minefield and sudden death emit `match:player_eliminated`; eliminated
  players keep watching.
- Standings: `match:answer_count`, `match:leaderboard { standings, teams }`,
  `match:podium { standings, teams, awards, xp, recapPending }` then `match:recap` when the AI is
  on, plus `progress` (streak, missions, xp) and `badge:unlocked` asynchronously.
- The AI host (`ai_host` flag): `match:host_line { text, mood, audioUrl }` at STARTING (`start`),
  REVEAL (`correct`, `nobody`, `streak`), LEADERBOARD (`leaderboard`) and PODIUM (`podium`,
  `last_place`), where `mood` is the key in brackets; play `audioUrl` when present (Azure voice, cached), otherwise show the text with
  the host character. The host speaks the room `lang` for everyone; the voice is that language's
  default or `settings.hostVoice` (validated against `GET /api/studio/voices`).
- Teams where players answer alone (`rules.team.enabled` with no `answer`, or `answer: 'each'`):
  players are assigned round-robin to teams at start (`match:started.players[].team`); podium
  and leaderboard carry `teams[] { team, score, members }`. Late joiners and promoted players
  have `team: null` and count towards team 0. The game where a team answers together
  (`answer: 'captain'`) is section 8.2 and shares none of this.
- Trivia Bingo live: each player receives a private `match:bingo_card { size, cells, marked, lines }`
  (also in the snapshot as `bingo`); correct taps on a card cell mark it; `match:bingo { userId, lines }`
  announces a completed line and the match goes to PODIUM after that item's reveal.
- Resync any time with `match:resync { matchId }` → `MatchSnapshot` (`seq, phase, phaseSeq,
  questionSeq, startedAt, endsAt, itemIdx, roundIdx, itemCount, kind, quizId, modeId, hostUserId,
  item, reveal, myAnswer, answered, standings, teams, players, rules, itemTimeMs, bingo` plus the
  format extras and the party fields); REST equivalent `GET /api/matches/:id`. Missed events are
  not replayed (`lastSeq` is ignored): rebuild the screen from the snapshot. During REVEAL the
  snapshot holds the correct answer only, without `perPlayer`, `explanation` or `preload`.
- `match:pending`, `match:bingo_card` and `match:recap` carry no `seq`: apply them without the
  seq filter. `match:recap` can arrive after ENDED, and `room:rematch_scheduled` right after
  `match:podium`.
- `server:restart { inSeconds }` precedes a deploy: reconnect with backoff after it fires.

Party (`rules.party.enabled`, official mode `party`):
- `match:started` carries `hostUserId` and `finale`. With `hostPlays` off the host is not in
  `players`: render them as the referee, never show them an answer input (`match:answer` acks
  `not_player`), and give them the host controls below. Members who are not connected when the
  host starts receive the push `match_starting { roomId, roomCode, matchId }`.
- Each QUESTION: the player picks an unused confidence value with `match:wager { matchId, itemIdx,
  points }` (integer 1..itemCount; the ack returns `remaining[]`, a spent value is refused), then
  answers. Answering without a pick spends the lowest unused value; never answering spends the
  pick (or the lowest unused value) for 0 points. `match:reveal.perPlayer[].wager` shows the stake;
  `points` is the stake for a right answer and 0 for a wrong one, whose value is spent all the
  same. Streaks stay 0. Only the finale (below) can take points away, so a score can still go
  negative there. The host may close the answers early with `match:next`.
- REVEAL and LEADERBOARD wait for the host: `match:next { matchId }` → `{ phase }` moves on, and
  `endsAt` is the safety timeout (`reviewSeconds`). During REVEAL the host may flip a verdict with
  `match:override { matchId, itemIdx, userId, isCorrect }` → `{ points, score }` (the row is
  scored again by the same rule: the stake or 0, `±bet` on the finale); everyone receives
  `match:answer_corrected { itemIdx, userId, isCorrect, points, score, byUserId }` and should patch
  that player's row and total (`score` is absolute).
- After the last reveal (when `match:started.finale` is true): `FINALE_VOTE` opens with
  `match:finale_vote { tally, voted, total }` (repeated after every `match:vote { matchId,
  difficulty }`; re-voting replaces), ends when everyone voted, the host sends `match:next`, or
  `voteSeconds` pass. `FINALE_WAGER` begins with `match:finale { difficulty, tally }`; each player
  bets with `match:wager { points }`, one of `rules.party.finale.bets` (`[0, 10, 20]`: show exactly
  those three), the phase ends when everyone bet,
  on `match:next`, or after `wagerSeconds`. Then `match:phase QUESTION` with `itemIdx = itemCount`
  and `match:item { …, finale: true, difficulty }` (no ROUND_INTRO: the item arrives with the
  question, so there is no preload window); answer as usual (right `+bet`, wrong `−bet`, and no
  answer `−bet` too: the silent row has `wager` and `points: −bet`), the reveal is host-paced again, then PODIUM. Snapshots carry `picksUsed`, `myWager`, `myVote` and
  `finale` for a resume.
- The finale item is one of the played quiz's items the match did not draw (a party of 10 from a
  pack of 20 keeps 10 for it); when the match played them all, it comes from another published
  quiz of the same category, format and language. When none exists `finale` is false and the
  last reveal goes to the podium. Its `item.id` is never one already played in the match.
- A value can also travel with the answer: `match:answer { …, wager }` replaces the `match:wager`
  before it, in either flow. An out-of-range or spent value is acked `bad_wager` with
  `remaining[]` and nothing is stored, so let the player pick again; an accepted one is acked
  with `wager` and `remaining[]`. Send `match:next { matchId, phaseSeq }` with the `phaseSeq` of
  the phase your button belongs to: a second tap that arrives after the phase moved on does
  nothing and acks the current phase.

Party, table flow (`rules.party.flow === 'table'` in `match:started.rules`; the host asks for it
with `partyFlow: 'table'`, usually with `hostPlays: true`). The game a group plays around a table:
everyone answers, the host included, and the host walks the room through each question. Nothing
below happens in a match without that key.
- QUESTION: send the answer and the value together (`match:answer.wager`). Everyone gets
  `match:answer_count { answered, total, userId }`, so each player's row can show "sent". A player
  who has answered also sees what the others sent: the ack carries `peers[{ userId, payload,
  wager }]` (the answers already in) and `match:peer_answer { itemIdx, userId, payload, wager }`
  follows for each later one (it can arrive before your own ack). A player who has not answered
  gets none of it. In a room of more than 12 players the answers are not fed at all; show who
  answered and wait for LOCKED.
- Changing the value after answering: while QUESTION is open, `match:wager { matchId, itemIdx,
  points }` with another unspent value moves the answer to it. The ack is `{ ok: true, accepted:
  true, wager, remaining }` (`remaining` counts the new value as spent); the answer keeps its
  verdict, its points follow the new value, and every player who holds that answer (those who
  have answered, and a refereeing host) gets `match:peer_answer` again with the new `wager`:
  replace the row by `userId`. Sending the value the answer already carries is accepted and
  changes nothing. A spent or out-of-range value, the finale item, and anything from LOCKED on
  are `accepted: false` and the answer keeps its value. A client that never sends it plays as
  before.
- LOCKED is held for the host: `match:answers { itemIdx, answers[{ userId, payload | null,
  wager | null }], answered, total }` gives everyone the complete list (replace yours), still
  without verdicts. The host sends `match:next` to show the answer; `endsAt` is the safety
  timeout (`reviewSeconds`). An answer sent after LOCKED began is acked `late` (one already on
  its way within 250 ms is taken, and `match:answers` comes again).
- REVEAL: `match:reveal` as usual. The host may flip any row with `match:override`, their own
  included, then `match:next`. A silent row cannot be flipped (`no such answer`).
- LEADERBOARD follows every item, the last one before the finale included: `match:leaderboard
  { standings }` has the totals, and the points this item moved are the `points` of
  `match:reveal.perPlayer` (patched by `match:answer_corrected`). Do not add reveal points to
  your totals yourself: the server already counted an answer when it was sent. The host sends
  `match:next` for the next question.
- Finale: `match:finale_vote` names the voter (`userId`, `difficulty`). In FINALE_WAGER each bet
  is announced as `match:finale_wagers { wagered, total, userId }`; when everyone has bet, or the
  bet time is up, `match:phase FINALE_WAGER` arrives a second time (new `phaseSeq`, host-paced)
  with `match:finale_wagers { wagered, total, wagers[{ userId, wager, score }] }`: show the table,
  bets are closed (`accepted: false`), and the host opens the finale question with `match:next`.
  The finale question then runs like any other: answers, LOCKED held for the host, REVEAL, PODIUM.
- Reconnect: the snapshot carries `answeredIds`, `total` (the players the item waits for, as in
  `match:answer_count`), `peerAnswers` (under the same rule as the live feed), `lastReveal { itemIdx, correct, explanation, perPlayer }` during REVEAL, LEADERBOARD,
  PODIUM and ENDED, `myPicks[{ itemIdx, pick, isCorrect }]` (`null` for a value spent in silence
  and for the item not shown yet) and, inside `finale`, `votes`, `wagered` and `wagers`. Before
  REVEAL `myAnswer` has no `isCorrect` or `points`. Reset your event filter with `seq`.
- The host can hand over mid-game: `room:host_changed { hostUserId }` reaches the match sockets;
  the new host gets the controls at once when the old one left with `room:leave`, and after the
  15 s host check when their socket dropped.
- A client that does not know the table flow still plays in such a room on the phases it knows: it
  sees a long LOCKED, a leaderboard after every question and FINALE_WAGER twice, and its two-step
  `match:wager` then `match:answer` works. If it inherits the host role it has no button for
  LOCKED, so each hold runs to its `reviewSeconds` timeout.

Showdown: `showdown:queue { lang?, quizId? }` → `{ queued: true, matched? }`; `showdown:matched { roomId, code, quizId, opponent, isBot }`
arrives within 10 s (a bot when nobody is waiting; its `opponent.id` is `bot`, while in the match
the bot plays under its own user id, so match it by `isBot`, not by id); then `room:join { roomId }`
and play as above. A `quizId` that is not public or not a Showdown format is 404
`SHOWDOWN_QUIZ_UNAVAILABLE`. When no quiz exists for the language the bot cannot be seated and
nothing arrives, so give up after your own timeout and offer to try again. The first correct answer per item wins it; a later correct answer is acked `beaten`
with zero points. `showdown:cancel {}` leaves the queue.

### 8.1 Aflam (أفلام): film charades over video

The Egyptian party game «أفلام» (also «بدون كلام»): two sides. One side names a film, a play or a
series in secret to one player of the other side; that player acts it on camera without a word,
and their own side has to say the title before the time is up. A guessed title is a point; the
sides alternate and the actor changes every turn; the first side to the target wins. The server
runs the turns, keeps the title secret, checks typed guesses and takes the actor's microphone.
The app draws the stage. `contracts/events.md` ("Aflam") has every payload;
`test/e2e/socket-aflam.e2e-spec.ts` plays a whole game with four clients.

**Where it shows.** Only while `aflam` is `true` in `GET feature-flags`: the mode is then in
`GET modes` (`slug: 'aflam'`). It needs a room with video (`settings.videoEnabled`; so a private
room of at most 12 players) and four connected players, two on each side.

**Lobby.**
- Two columns, side 0 and side 1 (the server has no names for them; «الفريق الأول» and
  «الفريق التاني» are the app's). A player taps a column: `room:team { roomId, team }`
  (`team: null` leaves it). The host may move anyone: `room:team { roomId, team, userId }`.
  Everyone gets `room:teams_changed { teams }`; after a reconnect read `RoomState.teams`.
  A player with no side is put on the smaller one at the start, so sides are optional.
- The host chooses the target (3 to 30, 10 when not chosen) and the time on stage (30 to 300
  seconds, 120 when not chosen). Put them in the room settings (`nextTargetScore`,
  `nextActSeconds`) so the lobby shows them to everyone, or send them with the start.
- Start: `room:start { roomId, modeId: 'aflam', targetScore?, actSeconds?, difficulty? }`, no
  `quizId` (REST: `POST rooms/:id/start` with the same body). `difficulty` decides how well
  known the suggested titles are. Refusals: `AFLAM_OFF` (re-read the flags),
  `AFLAM_NEEDS_VIDEO` (the room has no video), `AFLAM_TEAMS` (a side has fewer than two
  connected players: say who is missing), `BAD_REQUEST` (a value out of range).
- Ask for the camera permission before the start: every player will be on stage.

**The game, event by event.**
1. `match:started` with `quiz: null`, `teams: [{ team, score, members }]`, `players[]` with
   `team`, and `aflam: { firstTeam, targetScore, scores }`. `STARTING` runs 3 s.
2. `match:phase AFLAM_PICK` with `aflam: { turnIdx, team, actorUserId, pickingTeam, scores,
   targetScore }`: `team` is the side on stage, `pickingTeam` the side that names the title.
   The players of `pickingTeam` also get `match:aflam_suggestions { turnIdx, titles, reshufflesLeft }`.
3. One of them picks: `match:aflam_pick { matchId, turnIdx, titleId }`, or types a title of
   their own `{ matchId, turnIdx, title, kind?, origin? }`. Ack `picked`; `taken` when a
   teammate was first; `refused` with `reason` (`length`: 2 to 60 characters; `policy`: the
   content rules of section 11.6; `unknown_title`). `match:aflam_suggest` brings six other
   titles, three times a turn (`limit` after that). With no pick in `pickSeconds` (45) the
   server picks one of the six.
4. `match:phase AFLAM_ACT` with `aflam.prepMs` and `aflam.hint`. The actor and the players of
   `pickingTeam` get `match:aflam_secret { turnIdx, title, kind, origin, pickedBy, source }`;
   nobody else is sent the title. The stage time starts at `startedAt + prepMs` and ends at `endsAt`.
5. The turn ends by the first of: a teammate's typed guess the server accepts
   (`match:aflam_guess { matchId, turnIdx, text }` → `correct`), the actor's
   `match:aflam_correct { matchId, turnIdx, userId? }` (their side said it aloud; `userId` is
   the teammate who said it, when the actor names one), the actor's `match:aflam_pass`, or the
   clock. A wrong typed guess is acked `wrong` and shown to the room as
   `match:aflam_guessed { turnIdx, userId, text }`.
6. `match:phase AFLAM_RESULT` with `aflam: { …, title, kind, origin, source, pickedBy, outcome,
   guessedBy, ms, scores }`: `outcome` is `guessed` (one point), `timeout`, `passed` or
   `forfeit`. It runs `resultSeconds` (8), then the next turn starts at step 2 with the sides swapped.
7. When a side holds the target and both sides have played the same number of turns:
   `match:podium` with `aflam: { winnerTeam, scores, turns }`, awards `best_actor`,
   `quick_scene`, `sharp_eye`, and `xp`; then `ENDED` and the room is back in its lobby with the
   sides kept. Level on points at that moment, each side plays once more.

**What each player sees.** `aflam.actorUserId`, `aflam.team` and the player's own side give the
part; the snapshot says it outright as `aflam.myPart`.

| Phase | Actor | Actor's side (guessers) | Other side (pickers) | Spectators |
|---|---|---|---|---|
| `AFLAM_PICK` | "Your turn to act" and the countdown | "They are choosing a title" | The six titles as cards (title, kind, origin), "other titles" (`reshufflesLeft`), "write your own" with kind and origin chips | "Choosing a title" |
| `AFLAM_ACT`, first `prepMs` | The title card, large | "Reading the title" | The title card | "Reading the title" |
| `AFLAM_ACT`, on stage | Own camera preview, the title kept small, «صح» and «باس» buttons, a muted-microphone mark that cannot be toggled | The stage, the hint strip, a text box for a typed guess | The stage, the title, the wrong guesses as they come | The stage, the hint strip, the wrong guesses |
| `AFLAM_RESULT` | The title, the outcome and both scores against the target, for everyone. The host also gets "counted wrong?" (below) | | | |

**The stage.** During `AFLAM_ACT` the actor's camera is the screen: draw that one tile large
and wide (16:9 across the full width, in landscape the whole screen behind the controls), and
everyone else as a strip of small tiles. Ask LiveKit for the actor's track at its highest
simulcast layer and the thumbnails at their lowest (video quality and dimensions on the track
publication), and put the tiles back at `AFLAM_RESULT`. The actor's app raises its own capture
to `policy.stageVideoHeight` (720 for every plan; from the call token, section 9) while on
stage and goes back to `policy.maxVideoHeight` after. An actor whose camera is off sees a
prompt to turn it on: a turn nobody can see cannot be guessed.

**Silence.** The server takes the actor's microphone for the turn and gives it back when the
result shows: the local participant's permissions change in the call (section 9), the published
microphone track is dropped by LiveKit, and after the turn the app may publish it again without
rejoining. Do not offer the mute button to the actor meanwhile. A call token asked for during
the turn is camera-only as well.

**The picking side talks in secret.** During `AFLAM_PICK` the players of `pickingTeam` agree
on a title aloud. The server does not separate the audio: for that phase the app of every
player on the acting side (the actor included) stops playing the audio tracks of the
`pickingTeam` players (volume zero or unsubscribe), shows "they are choosing", and plays them
again at `AFLAM_ACT`. Spectators may keep listening; they never get the title in writing.

**Guessing.** Both ways count. Aloud: the side shouts, the actor taps «صح»
(`match:aflam_correct`; the app may ask "who said it?" and send that teammate as `userId`).
In writing: a teammate types the title (`match:aflam_guess`); the server compares it with the
title and its known spellings with the Arabic folding of section 6 and forgives one typo. The
acks `not_guesser`, `not_actor`, `not_picker` mean the button was shown to the wrong part;
`late` means the phase moved on: drop the action and follow `match:phase`.

**Hints.** With `rules.aflam.hints` on (the default) the guessers and spectators get
`hint: { kind: 'film' | 'play' | 'series', origin: 'arab' | 'foreign' | null, words }` and the
app shows it as a strip («فيلم · عربي · ٣ كلمات»): finger signals are hard to read on a phone
tile. A typed title carries the kind and origin its picker chose (`film` and `null` when they
chose none). Offer a short guide sheet of the usual signals as well (the kind of work, Arab or
foreign, the number of words on the fingers, which word is being acted).

**The host puts a result right.** During `AFLAM_RESULT` the host has two buttons, "they got
it" and "they did not": `match:aflam_override { matchId, turnIdx, guessed }` → `{ status,
scores }`. The room receives `match:phase AFLAM_RESULT` again with a new `phaseSeq`,
`aflam.corrected: true`, `aflam.overriddenBy` and the corrected `outcome` and `scores`: replace
the card and restart its countdown from the new `endsAt`. `unchanged`: the result already said
that. A forfeited turn cannot be corrected.

**Leaving and coming back.**
- `room:join` after a reconnect returns the `match` snapshot with `aflam: { firstTeam,
  targetScore, scores, winnerTeam, myTeam, myPart, turn, prepMs, hint, secret, suggestions,
  result, turns }`. Build the screen from `phase` and `myPart`: `secret` is filled only for
  the actor and the side that named the title, `suggestions` only for that side during
  `AFLAM_PICK`, `result` during `AFLAM_RESULT`.
- An actor who is disconnected for 15 s on stage forfeits the turn (`outcome: 'forfeit'`); so
  does a side with nobody connected when its turn comes.
- When every player is gone the match pauses as any match does. The first player back resumes
  it: `match:phase STARTING` with `aflam: { resumed: true, scores, targetScore }` for 5 s, then
  the interrupted turn is played again from `AFLAM_PICK` (the same `turnIdx`, a new title).
- A player who joins late, or a spectator the host promotes, is put on the side with fewer
  players (`team` on `match:player_joined` / `match:role_changed`) and has that side's part at once.
- `room:team` answers `MATCH_RUNNING` during a match: sides change in the lobby only.
- The host's `match:end` stops the game as in any mode; six turns in a row that nobody touched
  abort it. There is no auto-rematch for Aflam: the host starts the next game from the lobby.

**After the game.** `standings[].rank` is 1 for every player of the winning side and 2 for the
others, and `standings[].score` is the titles that player got across as an actor. XP is 20 for
playing, 30 more for winning and 5 per title got across (at most 100), and `progress` follows
the podium as after every live match. Titles are not repeated in a room for a day.

### 8.2 Teams (فريقين): two teams answer together

Two teams play the same quiz at the same time. Each question opens a huddle: every member
proposes an answer that only their teammates see, and the captain locks the team's one answer.
Both teams can score on every question. A team that did not lock in time is held to what most
of its members proposed. The server keeps each team's proposals and answer away from the other
team until the reveal; the app draws the lobby, the huddle and the team table, and keeps each
team's voice private while a question is open. `contracts/events.md` ("Teams") has every
payload; `test/e2e/socket-teams.e2e-spec.ts` plays a whole match with four clients.

**Where it shows.** Only while `team_play` is `true` in `GET feature-flags`: read the official
one from `GET modes/teams` and add it to the modes a room may pick. `GET modes` leaves it out
for the app versions that have none of these screens; creators' own are listed there. It plays any quiz in a room, needs
no video, and at least one connected player on each side (two players is a legal match, one
against one, each their own captain).

**Lobby.** Shown when the host has chosen a Teams mode
(`rules.team.enabled && rules.team.answer === 'captain'`).
- Two panels and a bench. Side 0 is red and side 1 is blue: `teamInfo[].color` says so, the
  shades are the app's. A side's `name` is null until somebody names it: show the app's own
  default («الفريق الأحمر» / «الفريق الأزرق», "Red team" / "Blue team").
- A player taps a panel: `room:team { roomId, team }` (`team: null` goes back to the bench).
  The host moves anyone with `room:team { roomId, team, userId }`, deals everybody at random
  with `room:teams { roomId, action: 'shuffle' }` and empties both panels with `'clear'`.
- The captain is `teamInfo[team].captainId`: the first player who took the side, until the
  side hands the armband over. The captain, or the host, sends
  `room:team_edit { roomId, team, name }` to name the side (at most 24 characters;
  `CONTENT_POLICY` when the content rules refuse it, with `errors[]` whose `path` is `name`,
  shown as for any typed text, section 11.6) and `room:team_edit { roomId, team, captainId }` to hand the armband to a teammate.
  Anyone else gets `NOT_CAPTAIN`: show the edit controls to the captain and the host only.
- Every change comes to the room as one event with the whole roster:
  `room:teams_changed { teams, teamInfo }`. Replace both with it; after a reconnect read
  `RoomState.teams` and `RoomState.teamInfo`. A member with a side who leaves, is kicked or
  becomes a spectator also triggers it.
- Start: `room:start { roomId, quizId, modeId, itemCount?, itemSeconds?, difficulty? }` as for
  any quiz mode. Players still on the bench are dealt to the smaller side. Refusals:
  `TEAMS_OFF` (re-read the flags), `TEAM_EMPTY` (a side has nobody connected: say which),
  and every refusal of a normal start. Sides cannot be changed during a match
  (`MATCH_RUNNING`); they are kept for the next one, so a rematch starts with the same teams.

**The match, event by event.**
1. `match:started` with `teams: TeamRow[]` and `players[]` carrying `team`.
   `TeamRow = { team, name, color, captainId, score, rank, streak, members[] }`, always both
   sides, side 0 first. Keep it as the table and replace it whenever `match:teams`,
   `match:leaderboard.teams` or `match:podium.teams` arrives.
2. `match:item`, `match:phase ROUND_INTRO`, `match:phase QUESTION` as in any match.
3. **Huddle** (QUESTION). Every member, the captain included, sees the question and the answer
   input. Choosing or typing an answer sends
   `match:suggest { matchId, itemIdx, seq, payload }` with the same `payload` an answer would
   carry; sending again replaces it, `payload: null` withdraws it. Acks: `accepted`,
   `team_locked` (the captain has already answered: close the input), `locked` (this player
   left the app on this question), `wrong_phase`, `not_player`. Teammates get
   `match:team_suggestion { itemIdx, team, userId, payload }`: draw each member's proposal
   beside their avatar and count equal proposals (the captain decides, the count is advice).
   The sender gets no echo, so draw the own proposal from the ack.
4. **Lock.** Only the captain has the lock button. It sends the usual
   `match:answer { matchId, itemIdx, seq, answerId, payload }`, with any payload: their own
   proposal or a teammate's. It is final. Acks: `accepted`, `dup` (the team had already
   answered), `not_captain` (the armband moved: read `match:teams`), `late`, `wrong_phase`.
   The room gets `match:team_locked { itemIdx, team, byUserId }` (show "locked" on that
   team's side of the screen; it never says what), the teammates get
   `match:team_answer { itemIdx, team, byUserId, payload }` (show the locked answer and close
   the input), and `match:answer_count { answered, total }` counts sides.
5. The question closes when both sides have locked, or when the time is up. A lock sent in the
   last moment still counts within LOCKED, as any answer does.
6. `match:reveal` with `perTeam[]` (each side's answer: `byUserId`, `auto`, `payload`,
   `isCorrect`, `ms`, `points`, `streak`) and `perPlayer[]` (what every player proposed and
   whether it was right; `points` is always 0). `auto: true` means nobody locked and the server
   sent the most proposed answer: say so ("sent for you"). `byUserId: null` with
   `payload: null` is a side that had nothing to send. This is the screen for "Ahmed had it":
   a member whose proposal was right while the team's answer was wrong is visible here.
7. Every five questions `match:leaderboard { standings, teams }`; at the end
   `match:podium { standings, teams, awards, xp }`. Draw the team table from `teams`; every
   member's `standings[]` row carries the team's `score` and `rank`. Both `rank: 1` is a draw.
   Awards are per player: `team_brain` (most right proposals), `unheard` (right while the
   team's answer was not) and `sharpshooter` (percent of right proposals).

**What changes during a match.**
- `match:teams { teams }` replaces the table: the armband moved, somebody joined late, or the
  host promoted or demoted somebody. The lock button belongs to whoever `captainId` names now.
- A captain whose connection drops, or who leaves the app while the question is open, passes
  the armband to the next connected teammate at once and does not get it back by returning.
- A member who leaves the app during an open question, before the team has answered, loses
  their say on it (`match:left_app` with `forfeited: true`, as in every mode); their proposal
  disappears for the teammates (`match:team_suggestion` with `payload: null`).
- A player who joins late, or a spectator the host promotes, is put on the side with fewer
  players (`team` on `match:player_joined` / `match:role_changed`, then `match:teams`).
- Spectators see the question, both `match:team_locked` marks and the reveal, and no proposal.
- The snapshot (`room:join`, `match:resync`) has the table and, for the caller's own side
  only, what was proposed and locked: `myTeam`, `teamsLocked`, `teamSuggestions`,
  `teamAnswer`, and `teamReveal` during REVEAL. `myAnswer` is always null in a Teams match.
- The host line `mood` may be `team_correct`, `team_both`, `team_podium` or `draw` beside the
  common ones; the text already names the team.

**Private team voice.** While `QUESTION` is open each team must hear only itself; from `LOCKED`
on the whole room is one call again. The server does not move anybody between calls: each
client restricts who may subscribe to its own microphone, and the LiveKit server enforces that
for the tracks this client publishes, so a team's talk cannot be pulled by a client of the
other side. With `livekit_client` (2.13), where the participant identity is the userId:

```dart
// match:phase QUESTION in a Teams match, for a player on a side
room.localParticipant?.setTrackSubscriptionPermissions(
  allParticipantsAllowed: false,
  trackPermissions: [
    for (final userId in myTeam.members.where((id) => id != me))
      ParticipantTrackPermission(userId, true, null),
    // Everyone else keeps the camera and loses the microphone.
    for (final userId in everyoneElseInTheCall)
      ParticipantTrackPermission(userId, false, cameraTrackSids),
  ],
);

// every other phase, match:podium, a match that ended or was aborted, leaving the room
room.localParticipant?.setTrackSubscriptionPermissions(allParticipantsAllowed: true);
```

- `cameraTrackSids` are the sids of the local camera publications (an empty list, or leaving
  those participants out, when there is no camera). Permissions given per track do not cover
  a track published later: send the permissions again after publishing the camera.
- Send them again on `match:teams` and on `media:participant` (somebody joined the call) while
  a question is open, and after the call reconnects (the SDK does not keep them across a new
  connection). `myTeam.members` comes from the table in step 1.
- Spectators publish nothing and are in nobody's list of teammates, so they hear neither team
  during a question. A player who is not on a side yet (none should exist after the start)
  opens their microphone to nobody.
- The host character's lines are played from `audioUrl` by each app, not through the call, so
  they are not affected.
- Tell the players: a small "team only" mark on the microphone while the huddle is on.

### 8.3 Rooms on home and join requests

Flag `room_lobby` (fail-closed, seeded off): while `GET /feature-flags` reads it off, keep the
existing "Public rooms" section and hide everything below; the routes answer 403
`ROOM_LOBBY_OFF`.

**The list.** `GET /api/rooms/lobby?lang=&cursor=` → `{ items, nextCursor }`, 20 a page, newest
activity first. It holds every open public room and every private room whose host left
"Show on home" on (`settings.listed`, default `true`), without rooms whose host is banned or is
blocked either way with you. An item:

```json
{ "id", "code": "482913" | null, "title", "lang", "visibility": "PUBLIC" | "PRIVATE", "status",
  "settings", "createdAt", "lastActivityAt", "host": { "id", "name", "username", "avatarUrl" },
  "members": 3, "access": "OPEN" | "MEMBER" | "REQUEST" | "PENDING" | "APPROVED" | "REJECTED" }
```

`code` is `null` for a private room: the code opens it, so it reaches only its members. (So
`GET /api/rooms/:id` now answers `room.code: null` for a private room you are not in.) Show by
`access`:

| `access` | Button | Does |
|---|---|---|
| `OPEN` | Join | `room:join { roomId }` (a public room) |
| `MEMBER` | Open | you are in it already |
| `REQUEST` | Ask to join | `POST /api/rooms/:id/requests` |
| `PENDING` | Requested (tap to cancel) | `DELETE /api/rooms/:id/requests/mine` → `{ cancelled }` |
| `APPROVED` | Join | `room:join { roomId }` with no code |
| `REJECTED` | Declined (greyed) | the host said no in the last ten minutes |

`POST /api/rooms/:id/requests` → `{ request: { id, status, createdAt, decidedAt } }` (10 a
minute; asking again while waiting or approved returns the same request). Refusals: 404
`ROOM_NOT_FOUND`, 409 `ALREADY_IN_ROOM`, 409 `JOIN_REQUEST_NOT_NEEDED` (a public room: join it),
403 `ROOM_NOT_LISTED`, 403 `ROOM_UNAVAILABLE` (a block), 403 `JOIN_REQUEST_COOLDOWN`
(`params.minutes`). The answer arrives as `room:join_request_decided { roomId, requestId,
status: 'APPROVED' | 'REJECTED' }`; show a snackbar with "Join" for an approval (with the app
closed, an approval comes as a push of kind `join_request_approved`, `data.roomId`). A kick
turns an approval into a refusal, and closing the room expires every request.

**The host.** `RoomState.joinRequests` (in the `room:join` ack, `GET /api/rooms/:id`) lists the
waiting requests, oldest first, for the host only: `[{ id, user: { id, name, username,
avatarUrl }, createdAt }]`. Live: `room:join_request { roomId, request, pending }` adds one and
`room:join_request_cancelled { roomId, requestId, pending }` removes one (taken back, or the
player can no longer come in); `pending` is the count for a badge. With the app closed the host
gets a push of kind `join_request` (`data.roomId`, `data.requestId`). Answer with
`POST /api/rooms/:id/requests/:requestId/approve` or `…/reject` → `{ request: { id, status,
decidedAt }, pending }` (403 `NOT_HOST`; 404 `JOIN_REQUEST_NOT_FOUND` once it was answered or
taken back: drop it). `GET /api/rooms/:id/requests` → `{ items }` reads the list again. A host
who takes over after a migration sees the same list.

**The switch.** Create a private room with `settings.listed` (default `true`) and change it with
`room:settings { patch: { listed } }`: a "Show on home" switch, shown for private rooms only (a
public room is always listed).

### 8.4 Reactions

Things players throw at each other for fun (0.43.0): `tomato`, `heart`, `laugh`, `zaghrouta`.
Show the button only while the flag `reactions` is explicitly `true` and the room's
`settings.reactions` is not `false` (the host's switch, default true).

`room:react { roomId, kind, toUserId? }` → `{ sent }`, in the lobby and in every phase of a
match; with no `toUserId` it goes to the whole room. Everyone in the room, the sender included,
gets `room:reaction { userId, toUserId, kind, serverNow }`. It is decoration: never draw it over
the question or the answers, skip it under reduced motion, drop the ones you cannot draw in
time, and ignore the ones from a player the caller has blocked. Six at once, then two a second
(`RATE_LIMITED`); `REACTIONS_OFF` when the host or the flag turned them off.

## 9. Audio/video

`POST /api/rooms/:id/livekit/token` → `{ url, token, roomName, canPublish, videoAllowed, policy }`
(join the room over the socket first: 404 `LIVEKIT_JOIN_ROOM_FIRST` otherwise).
Connect with `livekit_client` using `url` and `token`. Players publish microphone (and camera
when `videoAllowed`), spectators only subscribe. `policy` carries the plan's limits
(`maxVideoHeight` 360 free / 720 Pro, simulcast, adaptive stream, dynacast) and the rule to
drop to audio-only after 5 s of poor connection quality; `policy.stageVideoHeight` (720, or the
plan's height when that is more) is what a player may publish at while they are the actor of an
Aflam turn (section 8.1). The LiveKit room is per social room
(`room-<roomId>`) and survives rematches, so keep the call up between matches. Public rooms and
rooms with no player limit (`maxPlayers: null`) are audio-only. Host controls: `POST /api/rooms/:id/livekit/mute { userId? }` (everyone when omitted)
and `POST /api/rooms/:id/livekit/kick { userId }`; the socket event `media:muted` tells the
muted side. Mirror mic and camera toggles with `media:state`; `media:participant { userId, joined }`
tells you who joined or left the call. When LiveKit is not configured the token call returns
403 `LIVEKIT_OFF`: hide the call UI and play the match without it. `GET feature-flags` says so
beforehand: `voice_calls` is `false` on such a server, so check it before showing any call
button. Game events never travel over LiveKit data channels.

The call follows room membership, and the server enforces it: `room:leave`, a kick from the room
and the host closing the room disconnect you from LiveKit (`PARTICIPANT_REMOVED`, `ROOM_DELETED`).
Hang up yourself as you leave, and treat either reason as a normal end, not an error. A role
change reaches a member already in the call as a LiveKit permission update
(`ParticipantPermissionsUpdated`): a new spectator's tracks are unpublished, a new player may
publish without rejoining. The actor of an Aflam turn gets the same kind of update: camera only
for the turn, microphone and camera again after it. A camera can be drawn once its track is subscribed, which comes after
`TrackPublished`: build video tiles from `TrackSubscribed`, and list participants again after a
reconnect.

## 10. Media

Upload: `POST /api/media/presign { kind: IMAGE|AUDIO|VIDEO, mime, bytes, attribution? }` →
`{ assetId, uploadUrl, method, headers }` → PUT the bytes to `uploadUrl` with those headers
within 15 minutes →
`POST /api/media/:id/complete { startMs?, endMs? }` (audio trim window, capped at 15 s) → poll
`GET /api/media/:id` until `status` is `READY` (`FAILED` and `REJECTED` carry `error`;
`moderation.status` is `ok`, `rejected` or `skipped`; audio is not moderated and has
`moderation: null`; completing before the upload is 400 `UPLOAD_MISSING`). READY assets expose `urls.variants`:
images `1600`, `800`, `thumb` (WebP); audio `aac`. Asset URLs are signed for an hour: cache the
bytes, not the URL, and re-read the asset or quiz for fresh ones. Limits: image 10 MB (`image/jpeg`,
`image/png`, `image/webp`), audio 20 MB (`audio/mpeg`, `audio/mp4`, `audio/x-m4a`, `audio/aac`,
`audio/ogg`, `audio/wav`, `audio/webm`; other spellings such as `audio/mp3` are 400
`UNSUPPORTED_MIME`), video deferred to v1.1. Quiz reads include `preload[]`
with resolved URLs for every media reference; in live matches `match:item.preload` does the
same per item. Host-voiced prompts: `GET /api/studio/voices`,
`POST /api/studio/tts { text, voice?, style?, lang? }` → an audio asset plus a ready `mediaRef`
to put in the document. Maps: `GET /api/maps`, `GET /api/maps/:ref` (regions + `svgUrl`);
bundled maps are `world`, `arab-world`, `egypt-governorates`, `saudi-regions` and `africa`.
Palestine is one region, `PS`, over the whole of its land on `world` and `arab-world`; no map
has a region, a path id or a label for Israel (section 11.6).

Profile picture: upload an image as above (a square around 512 px is enough), then
`PATCH /api/auth/me { avatarMediaId }`. Every payload shows it as `avatarUrl`, which is
`<API>/api/media/<id>/avatar`: a public link that redirects (302) to the 200 px WebP thumbnail
and, unlike asset URLs, never expires, so cache by it. A new picture has a new id and therefore
a new link. Setting a new picture deletes the asset it replaces, and `DELETE /api/media/:id` of
the asset in use removes the picture, so use a dedicated upload for the avatar. A picture
rejected by moderation never becomes `READY` and is refused with 400 `MEDIA_NOT_READY`.

Quiz covers: a card's `coverMediaId` (set on catalogue quizzes) is shown through
`<API>/api/media/<coverMediaId>/cover`, a public link that redirects (302) to the 800 px image and
never expires, like the avatar link.

## 11. Studio

### 11.1 Drafts and publishing

`POST /api/studio/quizzes { title, format, lang?, description?, categoryId?, subcategoryId?, tags?, difficulty?, doc? }`
→ card + `draftVersion` + `doc`. `GET /api/studio/quizzes/:id` → the full draft (answers
included) plus `problems[]` (semantic validation to show inline). `PUT /api/studio/quizzes/:id/draft { doc?, title?, description?, lang?, categoryId?, subcategoryId?, tags?, difficulty?, defaultModeId? }`
(schema-validated; incomplete documents are allowed; autosave here; a document whose format does
not match the quiz is 400 `INVALID_DOCUMENT` with `details[]`). Creating answers 403 `STUDIO_OFF`
when the `studio` flag is off. `POST /api/studio/quizzes/:id/publish`
validates fully (400 `INVALID_DOCUMENT` with `errors[]`; 400 `NOTHING_TO_PUBLISH` when the draft
equals the live version, `QUIZ_HAS_NO_ITEMS` for a document without items), enforces the monthly
quota by trust level on a quiz's first publish (403 `PUBLISH_QUOTA`; guests get
`GUEST_RESTRICTED`), returns the quiz as `GET /api/quizzes/:id` would, and moves it to `REVIEW`
until an admin approves it (`LAB`, listed) or declines it (`PRIVATE`, with a `reason`); the AI
pre-review, when on, only leaves notes for the admin. A new version of a `LAB` quiz waits in
`REVIEW` again; curated statuses stay; an admin's own quiz goes straight to `LAB`. While in
`REVIEW` the author plays it solo and in any room they are in. The author hears the decision as
the `notify` / push `quiz_approved` or `quiz_declined` (`data.quizId`, `data.status`, and
`data.reason` on a decline, which is also the body). Publishing a draft with
`{ visibility: 'private' }` makes it a private pack instead (`PRIVATE`): no review, no quota, never
listed, playable by its author solo and in any room the author is in; at most 50 per player (403
`PRIVATE_QUIZ_CAP`). `POST /api/studio/quizzes/:id/visibility { visibility: 'private'|'public' }`
changes it later: going public waits for an admin and is counted like a first publish; going private works
from `LAB` or `REVIEW` only (403 `QUIZ_CURATED`, `QUIZ_MODERATED`). `GET /api/studio/quizzes?q=`
lists mine (author or collaborator, last edited first; `q` filters by title, case-insensitive
substring); `DELETE /api/studio/quizzes/:id` removes (author only, collaborators get 403
`NOT_QUIZ_AUTHOR`).

Content rules (section 11.6) apply on these routes. A title, a description or a tag the rules
refuse is 400 `CONTENT_POLICY` on create and on save. `GET /api/studio/quizzes/:id` carries
`policy` beside `problems[]`: show both inline. Publish and the change to public answer 400
`CONTENT_POLICY` with `errors[]` for what cannot be published, and a publish **rewrites text**:
every ayah of the Quran in the document comes back with its tashkil, in the published quiz and
in the next draft. Re-read the draft after a publish; do not keep the text that was sent.

Imports: `POST /api/studio/imports/parse { text, kind?: 'paste'|'csv' }` → candidate items +
`suggestedFormat`; `POST /api/studio/imports/document { items, format? }` (send the parse, photo or voice
items back unchanged, edited or not: `{ prompt, answer, aliases[], hint?, options?, correctIndex? }`;
`format` is `CLASSIC` by default or `MULTIPLE_CHOICE`, any other value builds a CLASSIC document,
and MULTIPLE_CHOICE drops items with fewer than two options) → a document to put into the draft;
`POST /api/studio/imports/photo { imageBase64, mime, lang }` (AI vision) → `{ items, skipped }` without
`options` or `correctIndex` (`skipped`: how many lines of the photo the content rules left out;
say so when it is not 0); `POST /api/studio/imports/voice { audioBase64, mime, lang }` (speech
to text) → `{ items, transcript }`.

AI draft: `POST /api/studio/quizzes/:id/ai-draft { topic, count?, lang?, difficulty?, inputKinds?, instructions? }`
→ `{ doc, problems, policy, usage }` saved as the draft (`policy` as on the draft read; the
ayahs in `doc` are vowelled already). A `topic` or `instructions` the content rules refuse is 400
`CONTENT_POLICY` (`errors[].path` is `topic` or `instructions`) and takes no quota. `count` is 3–30 (default 10); `inputKinds` takes
at most four kinds and keeps only those the format supports. Author only (collaborators get 403
`QUIZ_ACCESS_DENIED`, guests `GUEST_RESTRICTED`). The daily quota is the higher of the trust-level
limit (3, 10, 30, 1000) and the plan's `aiDraftsPerDay`; 403 `AI_DRAFT_QUOTA` when used up. 403
`AI_DRAFTS_OFF` when the `ai_drafts` flag is off (checked first), 503 `AI_UNAVAILABLE` when AI is
off, 400 `AI_DRAFT_INVALID` with `errors[]` when the model's draft fails validation.

### 11.2 Creator helpers

| Call | Use in the editor |
|---|---|
| `POST /api/studio/aliases { lang?, items: [{ id?, canonical, aliases? }], useAi? }` | After the creator types an answer: `{ ai, items: [{ id, canonical, suggestions: [{ text, source: rule \| ai }] }] }`; show the suggestions as chips to accept. Only variants the matcher cannot already fold are returned; `ai: false` means the AI pass was skipped. |
| `POST /api/studio/grid/slots { rows, cols, cells: [{ row, col, block? }] }` | Crossword numbering: `numbers[]` to print in cells, `slots[]` (`number`, `direction`, `cells`) to build the clue list. Pure; call on every layout change. |
| `POST /api/studio/grid/clues { lang?, theme?, words: [{ id, answer, direction? }] }` | AI clue suggestions per slot; 503 when the AI is off, so keep the manual clue field. |
| `POST /api/studio/images/:mediaId/suggest { lang?, context? }` | After an image upload (own assets only): `subject`, `answer`, `aliases`, `tags`, `prompt`, `decoys`, `confidence`, `notes`, `usage`. Prefill, never auto-save. 503 when the AI is off; 400 `CONTENT_POLICY` when the picture is of something the content rules refuse (show the message, propose nothing). |
| `GET/POST/DELETE /api/studio/quizzes/:id/collaborators[/:userId]` | Co-authors and editors (`{ userId \| username, role: CO_AUTHOR \| EDITOR }`, author only, max 10). Collaborators read and edit the draft and can publish; a collaborator can remove themselves. |
| `GET /api/studio/quizzes/:id/versions`, `GET …/versions/:n`, `POST …/versions/:n/restore` | History (`isDraft`, `isLive`, `publishedAt`, `changelog`); restore copies an older document into the current draft; the live version changes only on the next publish. |
| `GET /api/studio/quizzes/:id/analytics?days=30` | `lifetime`, `window` (plays, by context, live matches), `series[]` per day, `completion`, `gaveUpRate`, `items[]` (`shown`, `correctRate`, `popularWrong[]`). When `locked` is `creatorAnalytics` the user lacks that capability and `completion`, `gaveUpRate` and `items[]` are left out (only once the `subscription` flag is on). |

Image moderation: every processed image carries `moderation.status`; a `REJECTED` asset cannot
be used in a quiz, so show its `error` to the creator. `moderation.categories` may hold `policy`:
the picture breaks a content rule (section 11.6).

### 11.3 Recognition fallbacks and the AI referee

- `POST /api/recognition/handwriting { imageBase64, mime, lang, quizId?, version?, itemId? }` and
  `POST /api/recognition/voice { audioBase64 (wav/ogg-opus/webm-opus ≤ 5 s), mime, lang, … }` →
  `{ candidates: [{ text, confidence, normalized }], matched, matchedText }`. `lang` is optional;
images are png, jpeg or webp up to 2 MB, audio up to 1.5 MB. With the `handwriting_input` or
`voice_input` flag off the call answers 403 `FEATURE_UNAVAILABLE`. Use on-device
  recognition first and call these on low confidence; in Showdown and live matches the server
  result is authoritative.
- On the result screen of a typed item offer "I typed X, it should have counted":
  `POST /api/quizzes/:id/disputes { itemId, typed, version? }` → `{ accepted, source: match | fuzzy | ai | rules, alias, reason }`
  (`reason` is written in your locale).
  When accepted the alias is added to the live version for everyone (re-fetch `answerKeys`
  before replaying). `DISPUTE_LIMIT` (403) after 20 disputes per day; 400 `NOT_TYPED` for non-text items.

### 11.4 Community, curation, discovery

- Community: `GET /api/quizzes/:id/comments?cursor=` (30 per page, oldest first) →
  `{ items: [{ id, body, parentId, createdAt, user: { id, name, username, avatarUrl } }], nextCursor }`;
  `POST /api/quizzes/:id/comments { body, parentId? }` (`body` 1–1000 characters after trimming,
  `parentId` a comment id to reply to; guests get `GUEST_RESTRICTED`) → the new comment in the same
  shape; `DELETE /api/comments/:id` (the author, the quiz author or an admin) → `{ deleted: true }`.
  `PUT /api/quizzes/:id/rating { stars }` (1–5, not on your own quiz) → `{ stars, average, count }`.
  `POST/DELETE /api/quizzes/:id/favorite` → `{ favorited }`. `GET /api/me/favorites?cursor=&q=` →
  `{ items: [{ id, createdAt, quiz: { id, title, format, lang, itemCount, plays, ratingSum,
  ratingCount, coverMediaId, categoryId, category, author: { id, name, username } } }], nextCursor }` (newest first; the
  card is nested under `quiz`, and `id` is the favorite's id, used as the cursor; `q` filters by
  quiz title, case-insensitive substring). Reports: `POST /api/reports { targetType: QUIZ|COMMENT|USER|ROOM|MODE, targetId, reason, details?, drawing? }` (`drawing: { matchId, round }`, 0.46.0, is a drawing of that `USER` in «ارسم وخمّن»: the server keeps it in the report's `evidence.svg`, and answers `MATCH_NOT_FOUND` to anyone who was not in the match)
→ `{ id, duplicate }`; `reason` is one of `wrong_answer`, `offensive`, `copyright`, `spam`,
`cheating`, `harassment`, `other` (free text goes in `details`); 30 per hour.
- Curation (users with roles): `GET /api/curation/me` (my roles), `GET /api/curation/queue`,
  `POST /api/curation/quizzes/:id/pick { type: CURATOR|EDITOR|FEATURED, note? }`,
  `DELETE …/pick/:type`, `POST /api/curation/apply { subcategoryId, note }`.
- Discovery: `GET /api/search?q=&lang=&format=&formats=&categoryId=&limit=` (ranked, not paginated; `formats` a comma list; `limit`
  20 by default, at most 50; a `q` under two characters returns nothing) → `{ items, query }`,
  `GET /api/discover?lang=&country=` (`featured`, `popular`, `new`, `nearYou`, `forYou`),
  `GET /api/discover/random?lang=&format=&difficulty=` → one card (the level is a preference:
  any quiz when none is tagged with it), or 404 `NO_QUIZZES_YET` when nothing
  matches. Search, discover, random and creator cards are lighter than `GET /api/quizzes` cards:
  `author { id, name, username, avatarUrl }`, `categoryId` with its `category` object (section
  5.1), `subcategoryId` without the `subcategory` object, `ratingSum`/`ratingCount`,
  `favoritesCount`, no `commentsCount`.
  `GET /api/creators/:username`, `GET /api/categories` (categories with subcategories, Arabic
  and English names), playlists (`GET /api/playlists?authorId=&cursor=`, `POST /api/playlists`,
  `GET /api/playlists/mine`, `GET/PATCH/DELETE /api/playlists/:id`; create and update take
  `{ title (2–80 characters), description?, isPublic?, quizIds? (at most 200) }`; a playlist is
  `{ id, title, description, isPublic, author, itemsCount, createdAt, items: [{ order, played,
  quiz: { id, title, format, lang, itemCount, difficulty, plays, ratingSum, ratingCount,
  coverMediaId, status, categoryId, category, author: { id, name, username } } }],
  progress: { played, total } }`; 403 `FEATURE_UNAVAILABLE` when the `playlists` flag is off).

### 11.5 AI packs ("surprise me")

A pack is a themed bundle of up to five quizzes (usually three or more) the backend assembles for one player: quizzes from the
catalogue they have not played, plus at most one quiz written for them by the AI. Show the entry
point only when the `ai_packs` flag is explicitly `true` (`POST /api/packs/ai` answers 403
`AI_PACKS_OFF` otherwise; reading existing packs and sending feedback keep working).

- `POST /api/packs/ai { lang?, categoryId?, difficulty? }` → a pack object. `status` is `READY` when the
  rules fallback built it on the spot (guests, used-up daily quota, AI off), or `PENDING` while
  the AI builds it (with `items: []` until then), or `FAILED` with `failReason: "no_content"` when
nothing is left to put in it: poll a `PENDING` pack with `GET /api/packs/ai/:id` every few seconds or wait for the `notify`
  event / push with `data.kind = "pack_ready"` or `"pack_failed"` (`data.packId`, `data.status`).
  409 `AI_PACK_PENDING` while one is in flight; one request per 10 s. `categoryId` (from
  `GET /api/categories`) constrains the theme; the AI still picks the subcategory.
- Pack object: `{ id, status: PENDING|READY|FAILED|EXPIRED, generator: AI|RULES, lang, title,
  description, theme: { category, subcategory }, items: [{ order, source: CATALOGUE|SHELF|GENERATED,
  played, playedAt, reaction, quiz: card }], progress: { played, total }, reaction,
  degradedReason, failReason, expiresAt, createdAt }`. `source: GENERATED` (and `SHELF`, a quiz
  written for another player's pack) have `quiz.isAiGenerated: true` and author `lamma_ai`:
  label them "written by Lamma AI". The item's `quiz` card is `{ id, title, description, lang,
  format, categoryId, subcategoryId, tags, difficulty, status, publishedVersion, itemCount,
  estimatedSeconds, coverMediaId, isAiGenerated, isPremium, plays, avgScorePct, ratingSum, ratingCount,
  author, category }` with `category` as in section 5.1. `degradedReason` explains a pack with fewer or no generated
  quizzes (`quota`, `guest`, `ai_unavailable`, `global_cap`, `rejected: …`); it is informational.
- Play an item with the normal flow: `GET /api/quizzes/:id` (generated quizzes open only for
  the player who received them), then `POST /api/quizzes/:id/plays` with `context: "PACK"` and
  `packId`. Pack plays feed streaks, missions and badges; they never enter public leaderboards
  for generated quizzes.
- `POST /api/packs/ai/:id/feedback { reaction: up|down, quizId?, reason?: wrong_answer|offensive|boring|other }`
  → `{ ok, reported }`.
  Without `quizId` it rates the pack; with one it rates that quiz. A `down` with
  `wrong_answer` or `offensive` on a generated quiz opens a report automatically.
- `GET /api/packs/ai/mine?cursor=&limit=` lists the player's packs, newest first; packs expire
  after 7 days (`EXPIRED`).

### 11.6 Content rules

Lamma has three content rules. The server enforces them on everything a player, an admin or the
AI writes; the app shows what the server found and follows the three points under "What the app
does itself". The rules' data is `contracts/content-rules.json`.

1. **Religion is Islam only.** Nothing about another religion, its scripture, saints, feasts or
   worship, and nothing about another god or a mythology. A church or a temple may be named as a
   place, like any landmark.
2. **An ayah of the Quran is written with its tashkil**, word for word as the mushaf writes it.
3. **Palestine only.** Israel is never named, drawn on a map or shown as a flag; the land is
   Palestine (فلسطين, `PS`).

**What the server answers.** 400 `CONTENT_POLICY`, with the localized `message` and:

```json
"errors": [
  { "rule": "palestine", "code": "israel_named", "path": "items[2].input.options[1].text",
    "itemId": "i3", "term": "إسرائيل", "message": "items[2].input.options[1].text (i3): names Israel: Lamma knows Palestine only («إسرائيل»)" }
]
```

`rule` is `palestine`, `religion` or `ayah`. `code` is one of the keys of `error.codes` in
`content-rules.json`, each with a `label` in `ar-EG`, `ar` and `en`: show that label beside the
field `path` points at (`title`, `description`, `tags[1]`, `items[n]…`, `regions[n].id`; in an
AI-draft request `topic` or `instructions`; in an image suggestion `subject`, `answer` or
`prompt`). `itemId` is the item's id when the place is inside an item. `message` is English, for
logs.

| Where | What happens |
|---|---|
| Title, description, tags (`POST /api/studio/quizzes`, `PUT …/draft`) | Refused with `CONTENT_POLICY`: they are live as soon as they are saved. |
| The draft document (`PUT …/draft`) | Never refused on save. `GET /api/studio/quizzes/:id` reports it in `policy`. |
| Publish, private → public | Naming Israel (a word, the flag emoji, a map region `IL`, `ISR`, `IL-…`) is always refused. A god, a feast or a scripture that is not Islam's is refused for a private pack; in a publish that waits for an admin it goes through flagged, and the admin decides. |
| An ayah at publish | Written with its tashkil in the published quiz and in the next draft. A quote given as Quran that is not the mushaf's wording, or a wrong surah or ayah number, is flagged for the admin (codes `ayah_unmatched`, `ayah_ambiguous`, `ayah_citation`). |
| AI draft, aliases, clues, photo import, image suggestion | Section 11.1 and 11.2: a refused topic or picture is `CONTENT_POLICY`; a refused suggestion is simply not returned. |
| A dispute's alias | Not added: `accepted: false`. |
| Uploaded images | `REJECTED` with `moderation.categories` holding `policy`. |

`policy` on the draft read (and on the AI-draft answer):

```json
"policy": {
  "violations": [ { "rule": "religion", "code": "other_god", "path": "items[0].prompt.text", "itemId": "i1", "term": "زيوس", "message": "…" } ],
  "notes":      [ { "rule": "religion", "code": "other_religion", "path": "items[4].explanation", "itemId": "i5", "term": "كاتدرائية", "message": "…" } ],
  "ayahs":      [ { "path": "items[1].prompt.text", "itemId": "i2", "before": "قال تعالى: «إنا أعطيناك الكوثر»", "after": "قال تعالى: «إِنَّا أَعْطَيْنَاكَ الْكَوْثَرَ»" } ]
}
```

`violations` are certain: mark them as errors (a publish refuses or flags them as in the table).
`notes` are for a reviewer's judgement (a cathedral named as a landmark is fine): mark them as
hints, never as errors, and never block on them. `ayahs` is a preview: the texts the publish will
write with their tashkil (`before` → `after`); offer "apply now" by putting `after` in the field,
or just let the publish do it.

How an ayah is recognised, for the hint text of the editor: after «قال تعالى» / «قوله تعالى» /
«الآية», beside a citation such as `(البقرة: 255)` or `(سورة طه)`, or anywhere in a quiz filed
under the `religion` category or the `ramadan` or `islamic-history` subcategory. The recommended way to write one is inside «» followed by
`(surah: ayah)`. In a multiple-choice question the choices are vowelled all together or not at
all, so a question whose choices are ayahs needs every choice to be a real ayah (code
`ayah_mixed_choices` otherwise). A typed answer keeps matching what players type: when the
mushaf's spelling differs from the typed one, the vowelled wording is put in `answer.display`
(show it on the reveal) and `answer.canonical` stays as typed.

**What the app does itself.**

- **Fonts.** Every font that draws quiz text must draw the nine marks in `ayah.marks`
  (U+064B..U+0652 and U+0670) without clipping; check the reveal, the option buttons and the
  live match screens with a vowelled ayah. Never strip marks from text the server sent.
- **Maps.** A map drawing has one region `PS` over the whole of Palestine's land, labelled
  فلسطين / Palestine, and no path, id or label for Israel: `palestine.blockedRegionIds` and
  `palestine.blockedRegionPrefix` are the ids that must not appear in any SVG the app bundles or
  uploads. The globe and "tap the country" games follow the same list.
- **Countries.** Any country picker the app draws from its own data (profile, sign-up) lists
  Palestine under `PS` with the names in `palestine.names`, and has no row for the codes in
  `palestine.countryAliases`. The server stores and returns `PS` for those codes, so a flag or a
  name is always looked up by the code the server sent. `GET /api/auth/phone/countries` already
  follows this: it has one row `PS` (`+970`), and a number of the land's other calling code typed
  under it, or typed in full with `+972`, signs in as `PS`.
- **Credits.** The Quran text is the Tanzil project's; its licence asks for the credit. Show
  `ayah.source.name` with a link to `ayah.source.url` on the app's credits screen.

## 12. Social, push and presence

Friends: `GET /api/social/friends?q=` (each with `presence.status`: `online`, `in_room`, `in_match`,
`offline`; `q` filters by name or `@username` with the `social/users` rule and keeps the online-first
order), `GET /api/social/requests` → `{ incoming, outgoing }`, `POST /api/social/requests { username }`
or `{ userId }` → `{ status: PENDING|ACCEPTED, friend }` (ACCEPTED when they had already asked
you; 404 `USER_NOT_FOUND` when neither field matches, `CANNOT_FRIEND_SELF`, 403 `USER_BLOCKED`,
60 per hour), `POST /api/social/requests/:id/accept|decline` (accept → `{ status, friend }`, 404
`FRIEND_REQUEST_NOT_FOUND`), `DELETE /api/social/friends/:userId`,
`POST/DELETE /api/social/block/:userId` (blocking yourself is 400 `BAD_REQUEST`), `GET /api/social/blocked`
(the people I blocked, newest first: a bare array of users), `GET /api/social/users?q=` (a `q` under two characters
returns `[]`), `GET /api/social/presence?ids=a,b`. Socket events `social:friend_request
{ from: { id, name }, serverNow }` (no request id: fetch `GET /api/social/requests` to accept) and
`social:friend_accepted` arrive live. Invite links: `POST /api/social/invite-link` →
`{ code, link, whatsapp, expiresAt }` (`link` is `<APP_LINK_BASE>/f/<code>`; 7 days, 100 uses),
`POST /api/social/invite-link/:code/accept` → `{ status, friend }` (404 `INVITE_EXPIRED`, 409
`OWN_INVITE_LINK`, 403 `USER_BLOCKED`); the link's owner then gets `friend_joined_app`.

Both links are https links on the link host (`APP_LINK_BASE`), which this API serves at the root of
the host, outside `/api`: `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json`
claim `/r/*`, `/f/*` and `/d/*` (a dare, section 7.2) for the apps (so an installed app opens the link directly: add the host
as an Associated Domain on iOS and an `autoVerify` intent filter on Android), and `/r/<code>`,
`/f/<code>` and `/d/<code>` answer a browser with a page whose button opens `lamma://r/<code>?i=…`,
`lamma://f/<code>` or `lamma://d/<code>`. An app must handle both forms of the link.

A room code is six digits (`482913`) for a room made from 0.37.0 on; a room made before keeps
its six letters and digits (`XQ9BU4`), and `rooms/code/:code`, `room:join { code }` and the room
link still find it (any case). Take digits in the code field, and let a pasted link or old code
through.

Room links are `<APP_LINK_BASE>/r/<roomCode>?i=<inviteCode>`; `POST /api/rooms/:id/invites { toUserId? }`
returns `{ code, link, whatsapp, expiresAt, delivery }` (`whatsapp` is a ready `wa.me` share
URL). Only members of the room can create one (403 `JOIN_ROOM_FIRST`); invites last 24 h and
admit up to 50 people. Resolve a link with `GET /api/invites/:code` or `GET /api/rooms/code/:code`, then
`room:join { code, inviteCode }`. An invite created with `toUserId` admits only that user; the
use count is enforced atomically, so the last use cannot be taken twice. Direct invites reach the
invitee as `social:invite` while online and as a push (`data.kind = invite`, `data.roomId`,
`data.roomCode`, `data.inviteCode`) otherwise; `delivery` (`socket`, `push`, `skipped`) says
which, and is `null` without `toUserId`.

Push: register the FCM token with `POST /api/push/devices { token, platform: IOS|ANDROID|WEB, lang? }`
(`lang` is informational; notification text follows `user.locale`),
remove it with `DELETE /api/push/devices/:token` (only removes your own device). While the socket is connected notifications
arrive as the `notify` socket event instead of a push. `data.kind` is one of `invite`,
`room_opened_by_friend`, `match_starting`, `friend_request`, `friend_accepted`,
`friend_joined_app`, `pack_ready`, `pack_failed`, `quiz_approved`, `quiz_declined`, `moderation_warning`, `join_request`, `join_request_approved`, `room_call`, `head_to_head_reset_request`, `head_to_head_reset_done`, `dare_beaten`, `dare_kept`, `dare_tied`, `generic`. Data keys: `invite` → `roomId`,
`roomCode`, `inviteCode`; `room_opened_by_friend` → `roomId`, `roomCode`; `match_starting` →
`roomId`, `roomCode`, `matchId`; `friend_request`, `friend_accepted`, `friend_joined_app` →
`userId`; `pack_ready`, `pack_failed` → `packId`, `status`; `quiz_approved`, `quiz_declined` → `quizId`, `status`, `reason?`; `moderation_warning` → `warningId` (open the app and read `GET me/warnings`, section 3.3); `join_request` → `roomId`, `requestId` (open the room's requests); `join_request_approved` → `roomId` (offer Join); `room_call` → `roomId`, `roomCode` (open the pinned room); `head_to_head_reset_request`, `head_to_head_reset_done` → `userId` (open the record with that player, section 12.2); `dare_beaten`, `dare_kept`, `dare_tied` → `code` (open the dare, section 7.2). Deep-link on `data.roomCode` /
`data.inviteCode` when present and open the pack on `data.packId`.

### 12.1 Moderator tools (super admins)

Shown only when `user.isSuperAdmin` is true (an Architecto admin sets it from the admin pages;
the app can never set it). Every route below answers 403 `SUPER_ADMIN_REQUIRED` to anyone else,
and an admin, another super admin, staff and Lamma's own accounts can never be warned or banned
(403 `MODERATION_PROTECTED`). A reason is 2–500 characters for a warning and 2–300 for a ban, and
passes the content rules (400 `CONTENT_POLICY`, section 11.6).

| Screen | Calls |
|---|---|
| All rooms | `GET /api/admin/moderation/rooms?status=&visibility=&search=&cursor=` → `{ items: [{ id, code, title, lang, visibility, listed, status, host, members, connected, callActive, match: { id, kind, startedAt, quiz \| null, mode } \| null, … }], nextCursor, total, page, pageSize }`: every open room, private and unlisted ones too; `code` is null for a private one, and `watch: { reports, until } \| null` says whether it may be watched (null: no) (`search` matches the title, the code or the host). `members` are the seats held and `connected` how many of them are connected now: a room at `connected: 0` is one everyone dropped from, and it closes after 30 minutes like that |
| Watch a room | `mod:watch { roomId }` (below), only where `watch` is not null |
| A player | `GET /api/admin/moderation/users/:id` → `{ id, name, username, avatarUrl, email, phone, isBanned, banReason, bannedAt, bannedBy, warningCount, warnings: [{ id, reason, roomId, createdAt, acknowledgedAt, issuedBy }] }`. Warn: `POST …/users/:id/warnings { reason, roomId? }` → `{ warning, warningCount }`. Ban: `POST …/users/:id/ban { reason, roomId? }` → the card. Unban: `POST …/users/:id/unban` → the card. When `warningCount` is already 1 or more, say so in the warn dialog and offer Ban beside Warn; nothing bans by itself |
| Banned | `GET /api/admin/moderation/banned?search=&cursor=` → `{ items: [{ id, name, username, avatarUrl, email, banReason, bannedAt, bannedBy, warningCount }], nextCursor, total, page, pageSize }` |
| Warned | `GET /api/admin/moderation/warned?search=&cursor=` → `{ items: [{ id, name, username, avatarUrl, email, isBanned, bannedAt, warningCount, lastWarnedAt }], nextCursor, total, page, pageSize }` |

The three lists page by `cursor` as every other list in the app does; `total` is how many rows
match (for a count beside the title), and `page`/`pageSize` serve the admin pages, which page
by number (`?page=` from 0, `?pageSize=` up to 200) and may be ignored here.

**Unseen watch.** Only a room a player has reported (`POST /api/reports`, target `ROOM`; anyone
signed in may, in the room or not) can be watched: within 2 hours of the report, for 30 minutes
from the first watch or until the report is closed. Otherwise the answer is `ROOM_NOT_REPORTED`,
and a report by an admin or a super admin opens nothing. `mod:watch { roomId }` → `{ snapshot:
RoomState, match: MatchSnapshot | null, until, livekit: { url, token, roomName, identity } | null }`.
At `until`, or when the report is closed, `mod:watch_ended { roomId }` arrives and the call seat is
taken back: leave the screen. While it lasts the socket hears every event
the room hears, as a spectator would, but it is not a member: it is not in the players or the
spectators, nobody gets `room:player_joined` or `media:participant` for it, and anything it sends
that needs membership is refused. Render the lobby and the match read-only from the same events
(`snapshot.me.role` is `OBSERVER`) and send nothing but `mod:unwatch`. Join LiveKit with the
`livekit` token, subscribe-only: it is `hidden`, so the call lists it to nobody; show no
microphone or camera controls, and a banner "Hidden: nobody in the room can see you". Leave with
`mod:unwatch` (or `room:leave`, which says nothing to the room for a watcher) and disconnect
LiveKit. Watching is refused in a room you play in (`ALREADY_IN_ROOM`). A watcher does not get
what goes to one side only (team proposals and locks, the Aflam title). Every watch is written to
the audit log with the moderator's name. Each player row there offers Warn and Ban, with the
room's id as `roomId`.

### 12.2 The record between two players (head-to-head)

Any two players have a running record of the live matches both finished: «إنت 5 : 3 أحمد».
The app records nothing and starts nothing: the server reads the record from the matches it
already stores, so it also holds every match played before 0.40.0. Two players need not be
friends. Either of them can ask to reset it, and it is reset only when the other agrees.

**What counts.** A match that reached its podium, in which both were ranked players: a room
match of any size and any mode, and Showdown. Not counted: a solo play, a match that was ended
early, a bot, a spectator, a party's host who only referees, a player moved to the audience
before the end. In a room of six, every pair of the six gets that match in its record.

| `outcome` (mine) | When |
|---|---|
| `TOGETHER` | We finished on the same team (Teams, Aflam, any mode with teams). Counted in `together`, a win or loss for neither |
| `WIN`, `LOSS` | Teams and Aflam: my team's rank against theirs. Every other mode: my points against theirs |
| `DRAW` | Teams: both sides finished level (both rank 1). Every other mode: equal points. The podium still lists one of two equal scores first; the record does not read that as a win |

```ts
type HeadToHead = {
  user: { id: string; name: string; username: string | null; avatarUrl: string | null;
          country: string | null; xp: number };   // the other player
  record: {
    played: number;        // wins + losses + draws + together
    wins: number;          // mine
    losses: number;        // mine, so the other player's wins
    draws: number;
    together: number;
    lastPlayedAt: string | null;   // null while played is 0
  };
  since: string | null;    // when the record was last reset; null: never
  resets: number;          // how many times it has been
  reset: null | {          // a reset one of us agreed to and the other has not answered
    requestedBy: string;   // user id
    byMe: boolean;
    requestedAt: string;
    expiresAt: string;     // 7 days after requestedAt; then it is as if nobody asked
  };
};

type HeadToHeadGame = {
  matchId: string;
  endedAt: string;
  kind: 'ROOM' | 'SHOWDOWN' | 'LIVE5';
  outcome: 'WIN' | 'LOSS' | 'DRAW' | 'TOGETHER';
  mode: { id: string; slug: string | null; name: string };   // name in my locale for an official mode
  quiz: { id: string; title: string } | null;                // null for a match with no quiz (Aflam)
  // With a team (`team` not null) `score` is not that player's own points (in Teams and Aflam
  // the team scores): show the outcome there, and the two numbers only when both teams are null.
  me:   { score: number; rank: number; team: number | null };
  them: { score: number; rank: number; team: number | null };
  players: number;         // ranked players in that match, bots left out
};
```

| Route | Answer |
|---|---|
| `GET /api/social/head-to-head/:userId` | `HeadToHead`, mine against that player. All zeros for two players with no match. 400 `BAD_REQUEST` for my own id, 404 `USER_NOT_FOUND` |
| `GET /api/social/head-to-head?ids=a,b&limit=` | `{ items: HeadToHead[] }`: everyone I have a record with since our last reset, the latest opponent first. `limit` 1 to 100 (50 when absent), not paged. `ids` narrows it to those players (at most 100): one call for a friends list or a room's members; a player with nothing counted is simply not in `items` |
| `GET /api/social/head-to-head/:userId/games?cursor=` | `{ items: HeadToHeadGame[], nextCursor }`, the matches behind the record, newest first, 20 a page |
| `POST /api/social/head-to-head/:userId/reset` | `{ status: 'PENDING' \| 'RESET', headToHead }`: my yes to a reset (below). 409 `HEAD_TO_HEAD_EMPTY`, 403 `USER_BLOCKED`, 30 an hour |
| `DELETE /api/social/head-to-head/:userId/reset` | `{ status: 'NONE', headToHead }`: takes back my request, or declines theirs. 200 also when nothing was waiting |

```json
{
  "user": { "id": "6f1c…", "name": "أحمد", "username": "ahmed", "avatarUrl": null, "country": "EG", "xp": 1240 },
  "record": { "played": 9, "wins": 5, "losses": 3, "draws": 0, "together": 1, "lastPlayedAt": "2026-12-22T19:04:11.512Z" },
  "since": "2026-11-30T21:15:02.000Z",
  "resets": 1,
  "reset": { "requestedBy": "6f1c…", "byMe": false, "requestedAt": "2026-12-23T08:00:00.000Z", "expiresAt": "2026-12-30T08:00:00.000Z" }
}
```

**The reset takes both players, and both send the same call.** `POST …/reset` is one player's
yes:

1. The first yes answers `PENDING`. The other player gets `social:head_to_head_reset` with
   `status: 'REQUESTED'` (and, like any notification, `notify` while connected or a push
   otherwise, kind `head_to_head_reset_request`, `data.userId` = who asked). Nothing changes in
   the record yet. Sent again by the same player it stays `PENDING`, keeps its `requestedAt` and
   tells nobody.
2. The other player answers with the same `POST …/reset` (to my id) → `RESET`: `record` is all
   zeros, `since` is now, `resets` is one more, and `reset` is null. I get
   `social:head_to_head_reset` with `status: 'RESET'` and the kind `head_to_head_reset_done`.
   Or they answer `DELETE …/reset`, and I get `status: 'DECLINED'`.
3. Before an answer I can take it back with `DELETE …/reset`; they get `status: 'WITHDRAWN'`.
   With no answer in 7 days the request is gone by itself (`reset` reads null, no event).

So show «صفّر النتيجة» while `reset` is null, «مستني موافقة {name}» with a way to take it back
while `reset.byMe`, and «{name} عايز يصفّر النتيجة: موافق / لأ» while `reset` is there and not
mine. A reset wipes nothing from the players' history elsewhere (XP, leaderboards, plays): it
only moves the point this record counts from, and matches from before it are no longer listed
by `…/games`. It cannot be undone. `409 HEAD_TO_HEAD_EMPTY` means there is nothing counted to
reset; `403 USER_BLOCKED` that one of the two blocked the other (the record still reads, and a
waiting request can still be declined).

`social:head_to_head_reset { status, headToHead, serverNow }` carries the pair as the receiver
sees it (`headToHead.user` is the player who acted): replace what the screen holds for that
player with it. The record itself changes when a match ends, with no event: read it again when
a podium is left or the screen is opened.

## 13. Gamification

`GET /api/me/progress` (`xp`, `level`, `xpIntoLevel`, `xpForNextLevel`, `coins`, `streak`,
`league`, unlocked `badges`, `badgeCount`, `badgeTotal`), `GET /api/me/streak`
(`atRisk` means play today or lose it; freezes cover one missed day), `GET /api/me/badges`
(a flat list of every definition, sorted by `category`, each with `category`, `level`, `value`,
`nextThreshold`, `unlockedAt`; categories PLAY, CREATE, STREAK, SOCIAL, LIVE, SHOWDOWN, DATE,
SPECIAL; 140 today), `GET /api/leagues/me`,
`POST /api/leagues/preference { enabled }`, `GET /api/daily?lang=` (defaults to your locale; today's `quiz`
card `{ id, title, format, lang, itemCount, difficulty, estimatedSeconds, coverMediaId, plays,
categoryId, category, author: { id, name, username } }` with `category` as in section 5.1 (`quiz` is
`null` when that language has nothing to play yet), `modeId`, `played` (`{ score, correct, total }`
of today's Daily Dose play, in whichever language it was, or `null`), three missions with
progress, the same whatever `lang` is; play it with `context: "DAILY"`: only the first Daily
play of a UTC day counts as one, a later one is stored as `SOLO`). Missions count finished plays
only: a play sent with `finished: false` (given up) moves no mission, streak or progress. Each
mission's `rule.metric` says what it counts (`plays`, `perfect`, `category_plays`, `comments`,
and the party-side `live_matches` and `showdown_wins`). The Daily quiz rolls over at UTC
midnight; streak days follow the user's `timezone` (Cairo by default). Every finished play
response carries `progress.streak`, `progress.missions` and `progress.level`; the socket event `badge:unlocked`
arrives asynchronously after plays and matches, and `progress` after live matches only, so
refresh the relevant screens on them. Date badges
use Cairo local time and the Umm al-Qura Hijri calendar (Ramadan, both Eids, national days).

**Player level.** The server turns lifetime `xp` into a level. The app shows the fields it is
sent and must never derive a level from `xp`: the curve belongs to the server and can change
without an app release. `GET /api/me/progress` carries `level` (1 for a new account),
`xpIntoLevel` (XP earned since that level started) and `xpForNextLevel` (the size of the current
level), so the bar is `xpIntoLevel / xpForNextLevel` and `xpForNextLevel − xpIntoLevel` is what
is left to the next level. A finished play's `progress.level` holds the same three fields plus
`previousLevel` (section 5.4). XP also arrives outside solo plays (live matches, badge rewards):
after the socket `progress` or `badge:unlocked` event, read `GET /api/me/progress` again for the
level. For orientation only, today's curve: leaving level L costs 50 × L XP, so level 2 starts at
50 XP, 3 at 150, 4 at 300, 5 at 500 and 10 at 2,250. The `level` on a badge is that badge's own
tier and has nothing to do with the player level.

### 13.1 Nightly riddles («فوازير لمّة»)

A season of thirty riddles, one a night and the same for everyone (0.44.0). A night opens at
19:00 in Cairo and is worth full points until the next one opens; a night missed can still be
played for half. Show nothing unless the flag `ramadan_nights` is explicitly `true` and
`GET /api/riddles` has a `season`, which it does from a week before the first night to a week
after the last.

`GET /api/riddles` (a session is optional) → `{ season: { slug, title, lang, nights, tonight,
finished, firstOpensAt, nextOpensAt, maxPoints, serverNow }, nights: [{ night, state, kind,
answer }], me: { points, solved } }`. `tonight` is 0 before the first night and after the last
one closed. `state` is `locked`, `open` (tonight) or `late`; `kind` is null while locked;
`answer` is `{ isCorrect, points, late }` once given. Count down to `nextOpensAt` by
`serverNow`, never by the phone's clock.

`GET /api/riddles/{night}` → `{ night, kind, lang, late, doc, preload, answer }`. `doc` is a quiz
document of one item, without its answer, drawn like any other (section 5): `verse` is a text
prompt of four lines with four choices, `hidden` a photo to cover with tiles that lift over 20
seconds, `where` a photo and a pin (`point_map`, a reach of 3000 km). A night that is not open
is 404 `RIDDLE_LOCKED`.

`POST /api/riddles/{night}/answer { payload, latencyMs? }` → `{ payload, isCorrect, points, late,
reveal, answer, emoji, fact }`. `payload` is `{ optionId }` or `{ lat, lng }`; send `latencyMs`
with a `hidden` night (an early answer is worth more). One answer a night: sent again it returns
the first result, so a retry is safe. `answer` is the answer in words. `GET` shows the same object
under `answer` afterwards.

`GET /api/riddles/table` → `{ rows: [{ user, points, solved, rank }] }`, the player and their
friends; with `?roomId=` everyone who keeps that pinned room (404 `ROOM_NOT_FOUND` for a room
that is not pinned or not theirs). Players level on points share a `rank`. Guests play too.

## 14. Monetization plumbing (flag-off)

`user.subscription` is null for everyone until the paid phase. The flags `subscription`,
`payment_revenuecat`, `payment_paymob`, `coins_store`, `gifting` are off; hide every paid surface
unless a flag is explicitly true. Coins already accrue from missions so the store can light up
later without a migration. Read entitlements from the server, never from a hard-coded plan:

| Call | Returns |
|---|---|
| `GET /api/subscription/me` | `{ planSlug, capabilities, maxPlayers, aiDraftsPerDay, maxVideoHeight, launchPerks, subscription, providers }`; `launchPerks` lists the capability keys a free user holds only because they are open to everyone for now (already counted in `capabilities` and the numbers; use it for a "free for now" line, never to decide access; empty for a subscriber); `providers` lists the payment providers that are on (`REVENUECAT`, `PAYMOB`), empty until something is sold; `subscription` is `null` or `{ planSlug, status, provider, billingCycle, currentPeriodEnd, cancelledAt, passUntil, paidAccess, accessUntil }` (`passUntil`: pass or granted days held beside a store subscription; `accessUntil`: when paid access ends as far as the server knows). Use `maxPlayers` to cap the room-size picker: a number is the largest room the plan allows, `null` means the plan has no limit, so offer 2–12 and "no limit" (sent as `maxPlayers: null`); `capabilities` says which of `videoHd`, `biggerRooms`, `unlimitedAiDrafts`, `creatorAnalytics`, `customHostVoice`, `earlyEvents`, `premiumPacks` the user holds (`premiumPacks`: the packs marked premium, section 5.1). |
| `GET /api/subscription/plans` | Catalogue for the future paywall (public, bearer optional): `{ currency, plans: [{ slug, name, nameEn, nameAr, description, descriptionAr, price, annualPrice?, features, featuresAr, limits, store }], dayPasses: [{ slug, name, nameEn, nameAr, price, days, store }], kits: [{ slug, name, nameEn, nameAr, price, store }] }` (`kits` since 0.48.0, `[]` while `occasion_kit` is off; section 14.1). `store.ios` and `store.android` (0.48.0) hold the product ids the item is sold as in the App Store and on Google Play (`monthly`, `annual` for a plan, `oneTime` for a pass or a kit; a product that is not configured is left out): ask the phone's own store for these products and show the store's own price. On Google Play a subscription's id names its base plan too, `<product>:<base plan>`. A pass is a **gathering pass**: whoever holds it hosts, and everyone in the room plays with what it opens. `name`, `description` and `features` are already in your locale; `limits` holds `maxPlayers` (`null` = no limit), `aiDraftsPerDay`, `maxVideoHeight` and one boolean per capability key. `price` is in `currency` (EGP) and is what the web checkout charges; it is never the price a store shows. |
| `POST /api/subscription/checkout { provider: 'REVENUECAT'\|'PAYMOB', planSlug?, billing?: 'monthly'\|'annual', passSlug? }` | `{ checkoutUrl, checkoutId }`. Send `planSlug` (with `billing`, default `monthly`) for a subscription or `passSlug` for a day pass; neither is 400 `CHECKOUT_TARGET_REQUIRED`, an unknown or free plan 400 `PLAN_NOT_FOUND`, an unknown pass 400 `PASS_NOT_FOUND`. 403 `PAYMENTS_OFF` unless both `subscription` and the provider's flag (`payment_revenuecat`, `payment_paymob`) are explicitly on. Paymob: open `checkoutUrl` in the browser (`LaunchMode.externalApplication`), never an embedded web view: when the payment ends the checkout lands on `<APP_LINK_BASE>/billing/return`, a page that says what happened and holds one button, `lamma://plans`, which brings the player back to the plans screen. The page grants nothing and the app does not read its address: on returning, wait for `subscription:changed` or read `subscription/me` again. RevenueCat: the app runs the store purchase and the backend learns about it from the RevenueCat webhook. |
| `POST /api/subscription/sync` | The `subscription/me` body, after the server read the caller's subscription from the store (6 a minute). Call it when the store says a purchase went through, so access does not wait for the webhook, and for "Restore purchases". It changes nothing when the store cannot be read; a pass is applied by its webhook alone, so after buying a pass wait for `subscription:changed` or read `subscription/me` again. |
| `POST /api/subscription/cancel` | `{ status: 'CANCELLED', accessUntil }`; Paymob subscriptions cancel at period end. Store subscriptions answer 400 `MANAGE_IN_STORE` (open the OS subscription screen); nothing to cancel is 404 `NO_ACTIVE_SUBSCRIPTION`. |

Errors that mean "upgrade": `ROOM_SIZE_PLAN` (room bigger than the plan allows, or no limit asked on a plan that has one; `params.max` is the plan's limit),
`AI_DRAFT_QUOTA` (daily AI drafts used). `PAYMENTS_OFF` means checkout is not open yet. Paid access holds while `subscription.status` is
`ACTIVE`, or `CANCELLED` / `PAST_DUE` with `currentPeriodEnd` in the future.

Buying in the app: on iOS only through the App Store, and on a build from Google Play only through
Google Play. Tell the store SDK the Lamma user id as
its customer id before any purchase (`Purchases.logIn(user.id)` with RevenueCat; a guest has a
real id and keeps it when they sign up), and reset it on sign-out: the webhook finds the user by
that id. Never unlock from what the SDK reports: after a purchase call `subscription/sync`, then
wait for `subscription/me` to show the plan (or for `subscription:changed` on the socket). Offer
the store only when `subscription/me` lists `REVENUECAT` in `providers`; the hosted checkout
(`PAYMOB`) must never be opened from either build. A store subscription moves with the Apple or Google account:
restoring under a second Lamma account transfers it there and ends it for the first.

The numbers follow the capabilities: a plan that holds `biggerRooms` answers `maxPlayers: null`,
one that holds `videoHd` answers `maxVideoHeight: 720`. During launch an admin opens some paid
capabilities to the free plan (`launchPerks`); when selling starts they are closed again, so read
`subscription/me` when the app comes to the front, not once per sign-in.

### 14.1 The occasion kit («طقم المناسبة»)

Bought once, used once (0.48.0, flag `occasion_kit`, off unless explicitly `true`): one private pack
about one person, and every room that plays it dressed for their day. Hide it all while the flag is off.

| Call | Returns |
|---|---|
| `GET /api/occasions/mine` | `{ available, packs: [{ quizId, occasion, name, photoUrl }] }`: how many kits wait to be used, and the packs dressed already. After buying a kit, read this until `available` grows: the store's word is not enough. |
| `PUT /api/occasions/:quizId { occasion, name, photoId? }` | The dressed pack. `occasion` is `birthday`, `wedding`, `graduation`, `farewell` or `gathering`; `name` at most 40 characters, held to the content rules; `photoId` a `READY` image the caller uploaded (`null` takes it off, left out keeps it). The first time uses a kit (403 `OCCASION_KIT_NEEDED` with none waiting); changing a dressed pack is free. |

- Only a private pack or a draft of the caller's own can be dressed, and a dressed pack never goes
  public: 400 `OCCASION_PRIVATE_ONLY` for both.
- The pictures of a dressed pack, in it and on it, are seen by its author and by the rooms that play it,
  and are deleted with it.
- In a room `RoomState.occasion` is the day and the name to dress the lobby, the podium and the result
  picture with. `photoUrl` is for the room's screens only: never in a picture that can be shared.

### 14.2 Decorations for coins

Looks bought with the coins missions give (0.48.0, flag `coins_store`, off unless explicitly `true`).
Coins are not sold, prices are shown, and nothing is drawn by lot.

| Call | Returns |
|---|---|
| `GET /api/decor` | `{ coins, items: [{ key, kind: 'frame' \| 'table' \| 'celebration', name, price, owned }], wearing: { frame, table, celebration } }`. Draw the keys you know and leave the rest out. 404 `DECOR_NOT_FOUND` while the flag is off. |
| `POST /api/decor/:key/buy` | The same body: the coins are taken once and the item is put on. 400 `NOT_ENOUGH_COINS` (`params.price`). An account is needed, a guest's will do. |
| `PUT /api/decor/wearing { frame?, table?, celebration? }` | The same body. A key puts it on (400 `DECOR_NOT_OWNED`), `null` takes it off, a kind left out stays as it is. |

A room shows `players[].frame` around each picture, the host's `table` under it, and the winner's
`celebration` to everyone at the end.

## 15. Observability

Send batched product events: `POST /api/analytics/events { events: [{ name, props?, ts, sessionId? }] }`
→ `{ accepted }` (`ts` is epoch milliseconds, an integer, clamped to at most a minute ahead; max 50
per call, 20 calls per 10 s; `name` matches `^[a-z][a-z0-9_.]{1,60}$`, like `screen_view`,
`room_open`, `quiz_start`, `quiz_finish`, `invite_share`; `props` is an object; `sessionId` at most
64 characters). Names that start with `srv.` belong to the server: one sent by a client is dropped
and left out of `accepted`. You may send an `X-Request-Id` per request and log it on your side; the server
records it among the logged request headers but does not echo it or use it as its own log id.
`/api/health` is not logged. `GET /api/health`
reports database, redis and the task's socket count.

## 16. Recommended Flutter architecture (guidance, not a requirement)

Feature-first folders; Riverpod (the match screen merges Socket.IO and LiveKit streams and needs
per-tile rebuilds); `freezed` models generated from `contracts/schemas` with quicktype; `dio`
with an interceptor that refreshes on 401 once and then signs out; `socket_io_client` with the
websocket transport only; `livekit_client`; `google_mlkit_digital_ink_recognition` for
handwriting; on-device speech for voice answers; `firebase_messaging`; Drift for draft
autosave and offline play history. Keep the typed-answer input, the normalizer and the hash
check in an isolate-free hot path; they run on every keystroke.

## 17. Acceptance checklist per milestone

| Backend milestone | The app can verify |
|---|---|
| v0.1 | Sign up with email + OTP, Google, Apple, guest; refresh; profile edit; flags; error envelope. |
| v0.2 | Render all ten formats from the golden fixtures; local hashed-key checks; solo play submission with score parity against `npm run ref:play`; Mode Builder; studio draft → publish. |
| v0.3 | Create a quiz per format in the studio; upload image and audio (`test/e2e/media-files.e2e-spec.ts`); publish to the Lab; comments, ratings, favorites, search, discover (`test/e2e/community.e2e-spec.ts`, `discovery-taxonomy.e2e-spec.ts`). |
| v0.4–0.5 | Join a room, play a synchronized match to the podium; reconnect mid-item; LiveKit call; Showdown and bot; friends and presence; push devices (`test/e2e/socket-*.e2e-spec.ts`, `livekit.e2e-spec.ts`, `social.e2e-spec.ts`). |
| v0.6 | Progress, streak, badges, leagues, Daily Dose and missions, playlists, analytics (`test/e2e/gamification.e2e-spec.ts`, `playlists.e2e-spec.ts`). |
| v0.7 | Refresh rotation, logout, age gate (`test/e2e/auth.e2e-spec.ts`); entitlements and flag-off checkout (`subscription.e2e-spec.ts`); promote mid-match, auto-rematch, offline invite push (`socket-room`, `socket-match`); Trivia Bingo solo and live, team mode (`quiz`, `socket-match`); creator helpers, collaborators, versions, analytics, AI referee (`studio-helpers`, `studio-quizzes`); 140 badges. |
| v0.8 | AI packs: request, poll or `pack_ready`, play with `context: "PACK"`, feedback (`test/e2e/packs.e2e-spec.ts`). |
| v0.9 | Party: host referees, confidence picks, `match:next` / `match:override`, voted and wagered finale, `match_starting` push to offline members, lobby preview `nextQuizId` / `nextModeId` (`test/e2e/socket-party.e2e-spec.ts`, `rooms`). |
| v0.10 | Difficulty levels: an EASY / MEDIUM / HARD / RANDOM picker on every mode, `difficulty` on plays and `room:start`, lobby `nextDifficulty`, `match:started.difficulty`, content preference on `discover/random`, the quiz list and AI packs (`test/e2e/quiz.e2e-spec.ts`, `socket-room`, `discovery-taxonomy`). |
| v0.11 | A category chip on every quiz card from the card's own `category` object; the player level and its bar from `GET me/progress`, a level-up from a play result's `progress.level` (`test/e2e/discovery-taxonomy.e2e-spec.ts`, `gamification`, `quiz`, `playlists`, `packs`, `community`). |
| v0.12 | Open the app as a guest with no sign-in screen; a guest signs up by email and keeps the same account (`guest/upgrade`); a profile picture uploaded through media and set with `avatarMediaId` (`test/e2e/auth.e2e-spec.ts`, `media-files.e2e-spec.ts`). |
| v0.13 | A room-size picker that offers "no limit" when `subscription/me` answers `maxPlayers: null`, sends `maxPlayers: null`, shows such a room without a seat count and keeps it audio-only (`test/e2e/subscription.e2e-spec.ts`, `socket-room.e2e-spec.ts`). |
| v0.14 | The auto-rematch banner clears the moment `room:rematch_cancelled` arrives (host turns it off, last opponent leaves, host gone with nobody to take over); a host who leaves during the countdown is replaced at once and the rematch still starts; rejoining during the countdown restores it from `RoomState.scheduledRematch` (`test/e2e/socket-room.e2e-spec.ts`, `socket-match`, `modes`). |
| v0.16 | A launch catalogue seeded into every database (the fixtures only on demand), private player packs (`PRIVATE`, `publish { visibility }`, `studio/quizzes/:id/visibility`), `tag`/`formats` on browse and search, `PreloadEntry.attribution` for picture credits, and a daily quiz that never goes missing. |
| v0.42 (current) | The mode picked with the pack: on the screen that sets a room up, and kept when the host changes the pack while the new one has it; Speed Run on every quiz a room plays, at the seconds the host chose; Teams (section 8.2) read from `GET modes/teams` and added to a room's modes while `team_play` is on; a way to play any pack alone from wherever it is hosted (`test/e2e/modes.e2e-spec.ts`, `socket-teams`). |
| v0.41 | Rooms that stay (section 8): a pin from the host with a name, the pinned rooms on home whether anybody is in them or not, a way in without a code, and a button that calls the players who are not there with its 10-minute wait; one way of answering picked before a game (`answerWay`) and kept for all of it; a short list of modes, each with a line on how it plays; pictures waited for, up to 8 s, and a way to load one again (`test/e2e/pinned-rooms.e2e-spec.ts`, `socket-party-table`, `modes`). |
| v0.40 | The record between two players (section 12.2): the score against a player from `GET social/head-to-head/:userId` and its matches from `…/games`; one call with `ids` for a friends list or a room; a reset asked with `POST …/reset`, shown to the other player from `social:head_to_head_reset` or `reset.byMe === false`, agreed with the same call or declined with `DELETE`, and the record at zeros for both after it (`test/e2e/head-to-head.e2e-spec.ts`). |
| v0.37 | Room codes of six digits typed on a number pad, older letter codes still accepted when pasted or opened from a link; the finale offers exactly the bets of `rules.party.finale.bets` (`[0, 10, 20]`) and shows a silent player's lost bet; the party picker lists Lamma's starter packs with `tag=party&bank=false` (`test/e2e/rooms.e2e-spec.ts`, `socket-party*.e2e-spec.ts`, `quiz-bank.e2e-spec.ts`). |
| v0.36 | Sign in with Apple bound to a challenge (section 3.2): `apple/challenge` before every attempt, its `nonce` given to Apple unchanged, `challengeId` and `authorizationCode` sent with the token; `APPLE_CHALLENGE_INVALID` and `APPLE_TOKEN_INVALID` start the attempt again, `APPLE_CHALLENGE_REQUIRED` says to update the app; deleting an Apple account handles 409 `APPLE_CONFIRM_REQUIRED` by asking Apple again and resending with `appleAuthorizationCode`, and 400 `APPLE_CODE_INVALID` / 503 `APPLE_UNAVAILABLE` leave the account in place (`test/e2e/auth.e2e-spec.ts`, "Sign in with Apple bound to a challenge"). |
| v0.35 | Premium packs (section 5.1): a lock on every card with `isPremium: true`; a pack page that shows the card and the paywall when `GET /quizzes/:id` answers `locked: true` (no `doc`); the paywall on 403 `PREMIUM_REQUIRED` from a solo play, a check, a Bingo card and, for the host only, from starting a room game; no lock once `subscription/me` shows `premiumPacks` (`test/e2e/premium-packs.e2e-spec.ts`). |
| v0.34 | Teams (section 8.2), shown only while `team_play` is `true`: two panels and a bench in the lobby (`room:team`, the host's shuffle and clear, the captain's name and hand-over with `room:team_edit`), drawn from `room:teams_changed { teams, teamInfo }`; the huddle (`match:suggest`, teammates' proposals from `match:team_suggestion`); the lock button for the captain only (`match:answer`, `not_captain`); the other side shown as locked without its answer; the reveal with `perTeam` and the members' proposals; the team table from `TeamRow[]`, a draw when both ranks are 1; the armband following `match:teams`; each team's microphone private while QUESTION is open (`test/e2e/socket-teams.e2e-spec.ts`). |
| v0.33 | Aflam (section 8.1), shown only while `aflam` is `true`: sides taken in the lobby with `room:team`; a game started with no quiz; the six titles and a typed title for the side that picks; the title on the actor's and the pickers' screens and on no other before the result; the actor's tile large and wide, their microphone off for the turn; typed guesses, «صح» and «باس»; the hint strip; the host's correction redrawing the result; the picking side's audio not played to the acting side during `AFLAM_PICK`; the right screen for each part after a reconnect; the podium by side (`test/e2e/socket-aflam.e2e-spec.ts`). |
| v0.32 | The code of phone sign-in by SMS: every line that says where the code went is worded from `channel` (`sms` or `whatsapp`), read from `phone/countries` before the player asks, from the answer of `phone/start`, and from `params.channel` of `PHONE_CODE_COOLDOWN`; no screen names WhatsApp while the server says `sms`; the code box is a one-time-code field (`test/e2e/phone-auth.e2e-spec.ts`, "the channel"). |
| v0.24 | Sign in with a phone number: the entry point shows only while `phone_auth` is `true`, next to email, Google and Apple; a country picker from `phone/countries` (every country in production) whose `code` goes as `country`; `phone/start` with the number as typed and a resend countdown from `resendInSeconds` (or `params.seconds` of `PHONE_CODE_COOLDOWN`, whose `params.phone` opens the code screen); `phone/verify` with the E.164 `phone`, the 13+ line and `ageConfirmed: true`; a name asked for when `isNewUser` is `true`; a guest carried over with its bearer and `guestUserId`; `user.phone` shown and `user.email` `null` in the profile; every code of section 3.1 handled (`test/e2e/phone-auth.e2e-spec.ts`). |
| v0.27 | Topics at parties: the party picker lists topics (`tag=party`); the level picker is shown for them and its choice goes into `settings.nextDifficulty`, so a round of a topic is of that level and a rematch keeps it; a topic's picture question shows its picture and credit; `me/bank-progress` refreshed after a match (`test/e2e/quiz-bank.e2e-spec.ts`, `socket-match`). |
| v0.26 | Back to the lobby: the host's End game sends `match:end`, and every player's match screen closes on `match:phase ABORTED` with `endedBy`, leaving them in the room's lobby (`src/match/match.engine.spec.ts`, `src/realtime/game.gateway.spec.ts`). |
| v0.25 | Content rules (section 11.6): a title naming Israel is refused on save and a document naming it on publish, each with `CONTENT_POLICY` and the label of its `code` beside the field; the draft read shows `policy` (errors, hints, ayah preview); a published ayah comes back vowelled and renders without clipping; `skipped` shown after a photo import; `PS` on the `world` and `arab-world` maps and no `IL` anywhere; a profile saved with country `IL` reads back `PS`; the Quran text's credit on the credits screen (`test/e2e/content-rules.e2e-spec.ts`). |
| v0.23 | Question banks: a topic (`drawCount` on its card, `GET /quizzes?tag=topic`) deals a round of 10 questions on `GET /quizzes/:id`, the same round until it is played and another after; a play is scored against its round; no question comes to one player more than 3 times and a finished topic answers `doc: null` with `bank.finished`; progress per topic from `bank` and `GET me/bank-progress` (`test/e2e/quiz-bank.e2e-spec.ts`, `socket-match`). |
| v0.21 | A party around a table: a wrong answer on a question scores 0 and the value stays spent (the finale keeps `±bet`); a player who has answered may move the answer to another unspent value with `match:wager` until answers close, and the others see `match:peer_answer` again; `voice_calls` in `feature-flags` hides the call UI on a server without LiveKit; an unnamed guest is `ضيف NNNN` or `Guest NNNN` (`test/e2e/socket-party-table.e2e-spec.ts`, `socket-party`, `auth`). |
| v0.20 | Buying through the store, behind the flags: product ids from `subscription/plans` (`store.ios`), the store offered only when `subscription/me` lists `REVENUECAT` (a per-account preview while the flags are off), `subscription/sync` after a purchase and for restore, `passUntil` / `accessUntil`, and `subscription:changed` on every change (`test/e2e/subscription.e2e-spec.ts`). |
| v0.19 | `launchPerks` on `subscription/me`: a free host is offered "no limit" in the room-size picker while `biggerRooms` is open to everyone, with a "free for now" line and no plan wording; the picker returns to 8 when the perk is closed (`test/e2e/subscription.e2e-spec.ts`, `analytics.e2e-spec.ts`). |
| v0.18 | Players' packs: `GET /quizzes?source=community` lists what players made and an admin approved, with `plays`, `itemCount` and `author`; every player's public quiz waits in `REVIEW` for an admin (`GET /admin/review-queue`, `GET /admin/review-queue/:id` with the answers, `POST /admin/curation/quizzes/:id/status` `LAB` or `PRIVATE`), and the author gets `quiz_approved` / `quiz_declined` (`test/e2e/private-packs.e2e-spec.ts`, `studio-quizzes`, `curation`). |
| v0.17 | Leaving the app during a question: `match:focus` on hide and show, `match:left_app` and the snapshot's `leftApp` (a scored match takes the question; a party shows the mark to the whole room and the host judges), `leftApp` on solo plays; emails folded to lowercase on every auth route; guests no longer counted per IP (`test/e2e/auth.e2e-spec.ts`, `throttling.e2e-spec.ts`). |
| v0.15 | A host chooses how many questions a game plays and the seconds per question (`itemCount`, `itemSeconds` on `room:start` or `nextItemCount` / `nextItemSeconds` in the room settings), and a party can be played as a table game (`partyFlow: 'table'`, `hostPlays: true`): the value travels with the answer, players who have answered see the others' answers, the host shows the answer from LOCKED, judges any row, shows the scores after every question, and the finale bets are put on the table before the last question (`test/e2e/socket-party-table.e2e-spec.ts`, `socket-party`, `rooms`). |

Running the suites: `npm run test:e2e` (or one file: `npx jest --config test/jest-e2e.json
--runInBand test/e2e/socket-match`) with Postgres and Redis from `docker compose`; no API process
is needed. Load reference: `k6 run tools/load/k6-live.js`
drove 80 phones through 10 full matches with p95 join ack 15 ms, answer ack 18 ms, fan-out 1 ms.

## Appendix A. Error codes

`code` is stable; `message` is localized and displayable. Generic fallbacks when a response has
no specific code: `BAD_REQUEST`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`,
`PAYLOAD_TOO_LARGE`, `RATE_LIMITED`, `INTERNAL`, `SERVICE_UNAVAILABLE`; validation failures are
`VALIDATION` with `details[]`. Every other failure carries a specific code (`QUIZ_NOT_FOUND`,
`ROOM_NOT_FOUND`, `INVALID_CREDENTIALS`, …); the full list is `src/i18n/messages/errors/*.ts`.

| Code | Where | Meaning |
|---|---|---|
| `UNAUTHORIZED`, `RATE_LIMITED`, `BAD_REQUEST` | sockets | not authenticated (wait for `hello`), per-socket bucket exceeded, invalid payload |
| `NOT_HOST`, `ROOM_PRIVATE`, `ROOM_UNAVAILABLE`, `ROOM_FULL`, `MATCH_RUNNING`, `NO_PLAYERS`, `MODE_NOT_APPLICABLE` | rooms | host-only action (also `match:next` / `match:override`), invite needed, a block stands with someone in the room (either side; say only that the room cannot be joined), capacity reached, a match already runs, nobody connected (party: no player besides the referee), mode not valid for the quiz format |
| `MODE_LIVE_ONLY` | solo plays | the mode (party, Teams) is only played in a room |
| `BANK_ROUND_MISMATCH` | solo plays | a play of a question bank answers more questions than a round holds (`params.max`) |
| `ROOMS_OFF`, `SHOWDOWN_OFF`, `LIVEKIT_OFF`, `MODE_BUILDER_OFF`, `FEATURE_UNAVAILABLE` | flags / config | feature disabled; hide the entry point |
| `AFLAM_OFF`, `AFLAM_NEEDS_VIDEO`, `AFLAM_TEAMS` | Aflam (section 8.1) | the flag is off (hide the mode; re-read `feature-flags`); the room has no video; a side has fewer than two connected players |
| `TEAMS_OFF`, `TEAM_EMPTY`, `NOT_CAPTAIN` | Teams (section 8.2) | the flag is off (hide the mode; re-read `feature-flags`); a side has no connected player; only that side's captain or the host may name the side or hand its armband over |
| `BOARD_OFF` | games with no quiz (section 7.1) | the game is switched off or this app names one the server does not have; read `GET /games` again |
| `BOARD_PLAYERS` | `room:start` | a game in a room needs two connected players |
| `BOARD_PLAY_OVER` | `boards/plays` | the game was finished, left too long, or is not finished yet; start a new one |
| `EVENING_OFF` | `room:start` with `evening` | the flag is off, or fewer than two games are on; hide the card |
| `EVENING_OVER` | `room:evening` | there is no next game to start; read the room again |
| `DARE_NOT_FOUND` | dares (section 7.2) | no such dare, the flag is off, or a block stands between the two |
| `DARE_OVER` | dares | its day is over, or its quiz is gone |
| `DARE_OWN`, `DARE_ANSWERED` | dares | your own, or played already; show both scores |
| `DARE_NOT_POSSIBLE` | `POST /dares` | this round cannot be sent (section 7.2); offer a new one |
| `RIDDLES_OFF`, `RIDDLE_LOCKED` | riddles (section 13.1) | no season now, or that night has not opened; read `GET /riddles` again |
| `RIDDLE_ANSWER_INVALID` | riddles | the payload does not fit the night; the one answer is not used up |
| `REACTIONS_OFF` | rooms (section 8.4) | the host or the `reactions` flag turned throwing things off; hide the button |
| `ROOM_SIZE_PLAN`, `AI_DRAFT_QUOTA`, `PAYMENTS_OFF` | plan | needs Pro, or checkout is not open yet |
| `PREMIUM_REQUIRED` | premium packs (section 5.1) | the pack is premium and the caller's plan (starting a room game: the host's) does not hold `premiumPacks`; show the paywall |
| `OCCASION_KIT_NEEDED`, `OCCASION_PRIVATE_ONLY` | occasion kit (section 14.1) | no kit waits to be used (offer one); the pack is public, or is dressed and must stay private |
| `DECOR_NOT_FOUND`, `DECOR_NOT_OWNED`, `NOT_ENOUGH_COINS` | decorations (section 14.2) | no such item or the flag is off; buy it first; `params.price` is more than the coins they have |
| `CHECKOUT_TARGET_REQUIRED`, `PLAN_NOT_FOUND`, `PASS_NOT_FOUND`, `NO_ACTIVE_SUBSCRIPTION`, `MANAGE_IN_STORE` | subscription | send `planSlug` or `passSlug`; unknown plan; unknown day pass; nothing to cancel; cancel in the store |
| `GUEST_RESTRICTED`, `PUBLISH_QUOTA`, `INVALID_DOCUMENT`, `INVALID_MODE`, `COLLABORATOR_LIMIT` | studio | sign in to publish; monthly limit; validation `errors[]`; max 10 collaborators |
| `PRIVATE_QUIZ_CAP`, `QUIZ_CURATED`, `QUIZ_MODERATED` | private packs | 50 private packs kept; a picked quiz cannot go private; a moderated quiz keeps its status |
| `BINGO_CARD_REQUIRED`, `BINGO_POOL_TOO_SMALL`, `MODE_NOT_BINGO` | Bingo | deal a card first; pool under 2×2; wrong mode |
| `DISPUTE_LIMIT`, `NOT_TYPED` | referee | 20 per day; only typed items |
| `CONTENT_POLICY` | studio, AI helpers, team names | section 11.6: the text breaks a content rule; `errors[]` says where (`rule`, `code`, `path`, `itemId?`, `term?`) |
| `AI_UNAVAILABLE`, `SPEECH_UNAVAILABLE` | AI / speech | provider off or down; show the manual path |
| `AI_PACKS_OFF`, `AI_PACK_PENDING`, `PACK_NOT_FOUND`, `QUIZ_NOT_IN_PACK`, `CATEGORY_NOT_FOUND` | AI packs | flag off (hide the entry point); a pack is already being built (show it); not yours or expired; feedback for a quiz outside the pack; unknown `categoryId` |
| `INVALID_ROOM_SETTINGS`, `PUBLIC_ROOMS_OFF`, `CANNOT_KICK_SELF`, `JOIN_ROOM_FIRST`, `INVITE_EXPIRED`, `MATCH_NOT_FOUND`, `QUIZ_HAS_NO_ITEMS` | rooms and matches | settings `errors[]`; public rooms off; host kicked themselves; invite from outside the room; dead invite or friend link; unknown match; quiz without items |
| `SHOWDOWN_QUIZ_UNAVAILABLE`, `LIVEKIT_JOIN_ROOM_FIRST` | Showdown, calls | the requested quiz cannot be played 1v1; join the room before asking for a call token |
| `UPLOAD_MISSING`, `UNSUPPORTED_MIME`, `FILE_TOO_LARGE`, `MEDIA_NOT_FOUND`, `NOT_MEDIA_OWNER`, `MEDIA_NOT_READY`, `MAP_NOT_FOUND` | media and maps | complete after the PUT; exact MIME list in section 10; size limit; unknown asset; not your asset; a profile picture must be a `READY` image; unknown map |
| `ACCOUNT_LOCKED`, `OTP_LOCKED`, `OTP_INVALID`, `SIGNUP_VELOCITY`, `REFRESH_REVOKED`, `SESSION_SIGNED_OUT`, `NOT_A_GUEST` | auth | section 3; `NOT_A_GUEST`: the caller already has an account, so `guest/upgrade` does not apply |
| `APPLE_CHALLENGE_INVALID`, `APPLE_CHALLENGE_REQUIRED`, `APPLE_TOKEN_INVALID`, `APPLE_CONFIRM_REQUIRED`, `APPLE_CODE_INVALID`, `APPLE_UNAVAILABLE` | Sign in with Apple | section 3.2: start the attempt again from a new challenge; the build must be updated (or the token came without its challenge); the token or its nonce is wrong; confirm with Apple before the account is deleted; Apple refused that confirmation; Apple could not be asked |
| `PHONE_AUTH_OFF`, `PHONE_AUTH_UNAVAILABLE`, `PHONE_INVALID`, `PHONE_COUNTRY_UNSUPPORTED`, `PHONE_UNREACHABLE`, `PHONE_CODE_COOLDOWN`, `PHONE_CODE_LIMIT` | phone sign-in | section 3.1: flag off (hide the entry point); no code can be sent now; not a mobile number; country not open (`params.countries`); the sender refused the number (`params.channel`); wait `params.seconds`; daily budget of the number or the address used up |
| `ACCOUNT_SUSPENDED`, `ACCOUNT_SUSPENDED_REASON` | everywhere | section 3.3: the account is banned; sign out on the device and show the ban (`params.reason`) |
| `WARNING_NOT_FOUND` | warnings | section 3.3: not one of your warnings |
| `HEAD_TO_HEAD_EMPTY` | the record between two players | section 12.2: nothing is counted between the two, so there is nothing to reset |
| `ROOM_LOBBY_OFF`, `ROOM_NOT_LISTED`, `JOIN_REQUEST_NOT_NEEDED`, `ALREADY_IN_ROOM`, `JOIN_REQUEST_COOLDOWN`, `JOIN_REQUEST_NOT_FOUND` | rooms on home (section 8.3) | flag off (keep the old list); the host hid the room from home; a public room needs no request (join it); you are in the room already (also `mod:watch` in your own room); wait `params.minutes`; the request was answered or taken back |
| `PINNED_ROOMS_LIMIT`, `ROOM_NOT_PINNED`, `NOT_ROOM_OWNER`, `ROOM_CALL_COOLDOWN` | pinned rooms (section 8) | the player owns `params.max` pinned rooms already; calling players or unpinning needs a pinned room; the room's owner only; wait `params.seconds` |
| `ROOM_NOT_REPORTED` | watching a room (section 12.1) | no player's report opens it: say so, offer nothing |
| `SUPER_ADMIN_REQUIRED`, `MODERATION_PROTECTED` | moderator tools (section 12.1) | not a super admin (hide the tools); that account cannot be warned or banned |
| `ERROR` | sockets | an unexpected server failure; retry or resync |
| `HTTP_<status>` | sockets | only for a body without a code; rooms, matches and quizzes answer specific `*_NOT_FOUND` codes |

## Appendix B. A room match, event by event

1. Host: `POST /api/rooms` → share `link` from `POST /api/rooms/:id/invites`.
2. Everyone: connect to `/game`, wait for `hello`, `room:join { code, inviteCode }` → `snapshot`.
   Others see `room:player_joined`. Optional: `POST /api/rooms/:id/livekit/token` and join the call.
3. Host: `room:start { roomId, quizId, modeId }` → ack `{ matchId }`. All players receive
   `match:pending` then `match:started { quiz, mode, rules, difficulty, players, itemTimeMs }` (and
   `match:bingo_card` in Bingo modes).
4. `match:phase STARTING` → `match:host_line` (intro) → `match:phase ROUND_INTRO` with
   `match:item` → preload → `match:media_ready`.
5. `match:phase QUESTION { phaseSeq, endsAt }` → the player answers once with `match:answer`
   (`seq = phaseSeq`) → `match:answer_count` as others answer → `match:phase LOCKED` →
   `match:phase REVEAL` + `match:reveal { correct, perPlayer }` (+ `match:host_line`).
6. Repeat from step 4 for the next item; `match:leaderboard` after every five items.
7. `match:phase PODIUM` + `match:podium { standings, awards, xp }` → `match:host_line` →
   `progress`, `badge:unlocked`, optionally `match:recap` → `match:phase ENDED`. With
   `autoRematch`, `room:rematch_scheduled { startsAt }` follows and step 3 repeats on its own.
8. Dropped mid-match: reconnect → `room:join` → apply `match` snapshot → keep applying events with
   a higher `seq`. Dropped during the rematch countdown: the `room:join` snapshot's
   `scheduledRematch.startsAt` restores it.

Party variant: in step 5 the player sends `match:wager` (the pick) before `match:answer`; after
`match:reveal` the host reviews, optionally `match:override`, then `match:next`; after the last
reveal `match:phase FINALE_VOTE` + `match:finale_vote` → `match:vote` → `match:phase FINALE_WAGER`
+ `match:finale` → `match:wager` (the bet) → `match:phase QUESTION { itemIdx: itemCount }` +
`match:item { finale: true }` → answer → reveal → `match:next` → podium.

Table-flow party variant: in step 5 the player sends one `match:answer { wager }` and, once it is
acked, shows `peers` and each `match:peer_answer` (and may send `match:wager` to change the value
until LOCKED); `match:phase LOCKED` + `match:answers` → the host
sends `match:next` → `match:reveal` → host `match:override` if needed, `match:next` →
`match:phase LEADERBOARD` + `match:leaderboard` → host `match:next` → the next item. After the last
leaderboard: `FINALE_VOTE` → `match:vote` → `FINALE_WAGER` + `match:finale` → `match:wager` (the bet,
each announced by `match:finale_wagers`) → `match:phase FINALE_WAGER` again + `match:finale_wagers
{ wagers }` → host `match:next` → the finale question → `LOCKED` → host `match:next` → reveal →
host `match:next` → podium.