# Lamma mobile handoff (Flutter) — v0.9

This is the complete guide for building the Flutter app against this backend. You should not
need to read backend source code: everything the app relies on is either in this document or in
the versioned `contracts/` folder (`contracts/VERSION` = **0.9.0**). When the backend changes
something you depend on, `contracts/VERSION` is bumped and `contracts/CHANGELOG.md` says what
changed; vendor a tagged copy of `contracts/` in the app repo.

What you receive:

| Artifact | Use |
|---|---|
| `contracts/openapi.json` | Every REST route with request and response shapes (Swagger UI at `/api/docs` when the backend runs). |
| `contracts/schemas/*.schema.json` | Quiz document, mode rules and room settings (JSON Schema 2020-12); generate Dart models from them. |
| `contracts/events.md` | The Socket.IO event catalog with payloads, acks, error codes, phases and timing. |
| `contracts/answer-match.md` + `contracts/vectors.json` | The typed-answer normalizer you port to Dart and the test vectors both sides must pass. |
| `contracts/fixtures/*.json` | 50 golden quizzes, five per format, covering every prompt medium and answer input. They are seeded locally so you can render and play each one. |
| `tools/reference-client`, `test/e2e/*.e2e-spec.ts` | Headless TypeScript clients that do everything the app does: the reference client plays every fixture, and the e2e suites (one per area, plus `socket-room`, `socket-match`, `socket-showdown`) show the exact request and event order for every route. |

Table of contents: 1 Product and glossary · 2 Local setup · 3 Auth · 4 REST conventions and
route index · 5 Quiz document and rendering · 6 Answer matching · 7 Modes · 8 Realtime · 9
Audio/video · 10 Media · 11 Studio · 12 Social, push, presence · 13 Gamification · 14
Monetization plumbing · 15 Observability · 16 Recommended Flutter architecture · 17 Acceptance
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
| Room | A persistent social space with a host, players (up to 8 free, 12 Pro) and spectators (up to 50), one LiveKit audio/video session, and zero or more matches. |
| Match | One synchronized game inside a room (or a Showdown pair). Server-authoritative phases (section 8). |
| Showdown | Real-time 1v1 on a quiz; the first correct answer takes the item. A scripted bot steps in when nobody is queued. |
| Lab, picks | Publishing pipeline: DRAFT → REVIEW (AI pre-review) → LAB → CURATOR_PICK → EDITOR_PICK → FEATURED; side states UNLISTED, REMOVED. |
| Guest | A user created without an email to play before signing up; upgraded in place on Google or Apple sign-in. |
| Daily Dose | One quiz per day per language plus three missions. |

## 2. Environments and local setup

```bash
git clone <backend repo> && cd lamma-backend
nvm use && npm install                                    # Node 20
docker compose up -d postgres redis livekit               # Postgres 5434, Redis 6380, LiveKit 7880
cp .env.example .env && npm run gen:jwt-keys >> .env && echo SEED_DEV_USERS=true >> .env
npx prisma migrate dev && npm run db:seed                 # taxonomy, modes, badges, 50 golden quizzes, dev users
npm run start:dev                                         # http://localhost:3100/api
```

- Base URL locally: `http://localhost:3100/api` (use `10.0.2.2` from the Android emulator, your
  LAN IP from a phone). Socket.IO: same host, namespace `/game`. Staging and production URLs
  will be added here once the domain exists.
- Swagger UI: `http://localhost:3100/api/docs`; raw spec `/api/docs-json` (same as
  `contracts/openapi.json`). Health: `GET /api/health` → `{ status, database, redis, sockets }`.
- Dev users (password `Passw0rd!`): `admin@dev.local`, `tester1@dev.local`, `tester2@dev.local`,
  `tester3@dev.local`.
- OTP and password-reset codes are printed in the server log when SMTP is not configured:
  `[MAIL-DRY] … code is: 123456`.
- Media is stored on local disk and served from `/api/files/*` (no S3 needed); uploads use the
  same presigned flow as production (section 10).
- AI (Claude), speech (Azure) and push (Firebase) are off without keys: the related endpoints
  answer 503 `AI_UNAVAILABLE` / `SPEECH_UNAVAILABLE`, and notifications arrive over the socket
  only. Build the UI so those states are normal, not errors.
- Feature flags: `GET /api/feature-flags` (public, no auth). Fetch at startup and after sign-in.
  Treat a missing flag as **on**, except `subscription`, `payment_revenuecat`, `payment_paymob`,
  `coins_store`, `gifting` and `ai_packs`, which are **off** unless explicitly `true`. Flags you will switch UI
  on: `rooms`, `video_rooms`, `public_rooms`, `showdown`, `studio`, `mode_builder`, `playlists`,
  `daily_dose`, `leagues`, `badges`, `push`, `guest_play`, `ai_drafts`, `ai_host`,
  `ai_referee`, `handwriting_input`, `voice_input`, `audio_prompts`, `video_prompts`.
  The server enforces them too: with the flag off, `playlists/*` (`playlists`), `me/badges`
  (`badges`), `leagues/me` and `leagues/preference` (`leagues`), `daily` (`daily_dose`) and the
  recognition fallbacks (`handwriting_input`, `voice_input`) answer 403 `FEATURE_UNAVAILABLE`;
  creating, editing, publishing or deleting a mode answers 403 `MODE_BUILDER_OFF`. Hide the entry point instead of
  showing the error.
- Local anti-abuse: at most 5 sign-ups or guest sessions per IP per 24 h. If you hit the 403,
  the backend developer can reset it; it is per client IP in production.

## 3. Auth

All routes are under `/api/auth`. Tokens are RS256 JWTs; public keys at `GET /api/auth/jwks`.

| Flow | Calls |
|---|---|
| Email sign-up | `POST register { name, email, password, ageConfirmed: true, locale?, country?, turnstileToken?, powSolution?, signupSource? }` → `{ requiresVerification: true, email }` → `POST verify-otp { email, otp }` → session. `POST resend-otp { email }`. `ageConfirmed` must be `true` (show a 13+ gate; 400 otherwise). |
| Email login | `POST login { email, password }` → session, or `{ requiresVerification: true }` (a new OTP was sent), or 401. Five failures lock the account for 15 minutes (403). |
| Google | Native Google Sign-In → `POST google/mobile { idToken, guestUserId?, ageConfirmed? }` → session + `isNewUser`. Send `ageConfirmed: true` after the age gate on first sign-in. |
| Apple | Sign in with Apple → `POST apple/mobile { identityToken, fullName?, guestUserId?, ageConfirmed? }` → session + `isNewUser`. |
| Guest | `POST guest { name?, locale?, country? }` → session with `user.isGuest = true`. Keep the guest `user.id` and pass it as `guestUserId` on Google or Apple sign-in so progress carries over. Guests cannot publish, enter leaderboards or add collaborators (`GUEST_RESTRICTED`). |
| Refresh | `POST refresh { refreshToken }` → new `{ accessToken, refreshToken }`. Access lasts 6 h, refresh 30 d. **Each refresh token is single-use**: store the new one immediately. Reusing an old one, or one revoked by logout, returns 401 → go to sign-in. A refresh token used as a bearer is rejected. |
| Logout | `POST logout { refreshToken?, everywhere? }` (bearer required). With `refreshToken` that token is revoked; with `everywhere: true` every refresh and access token issued before now is revoked (401 `SESSION_SIGNED_OUT` on REST, `reason: session signed out` at the socket handshake). Clear local tokens afterwards. |
| Profile | `GET me`, `PATCH me { name?, username?, avatarUrl?, bio?, locale?, country?, timezone?, pushEnabled?, leaguesEnabled? }`. |
| Password | `POST forgot-password { email }` → code by email → `POST reset-password { email, code, password }`. Five wrong codes lock it for 15 minutes (403 `OTP_LOCKED`, `params.mins`). |
| Delete | `DELETE account { confirmation: "DELETE MY ACCOUNT" }`. |
| Anti-bot | `GET pow/challenge` → `{ enabled: false }` or `{ enabled: true, challenge }`; when enabled solve it and send `powSolution` on register. Send a Turnstile token only when the `signup_captcha` flag is on. |

Session shape:

```json
{
  "user": { "id", "email|null", "name", "username", "avatarUrl", "bio", "locale", "country", "timezone",
            "isAdmin", "isGuest", "isEmailVerified", "trustLevel", "xp", "coins", "pushEnabled",
            "leaguesEnabled", "createdAt", "subscription": { "planSlug", "status", "currentPeriodEnd" } | null },
  "accessToken": "…", "refreshToken": "…"
}
```

Error envelope for every non-2xx response:
`{ statusCode, timestamp, path, method, code, message, locale, params?, details?, errors?, error? }`.
`code` is the stable discriminator to switch on (Appendix A); `message` is already in the caller's
locale and safe to show, `params` holds the values used in it (for your own wording), `details`
lists validation problems (`code: "VALIDATION"`) and `errors` structured ones (quiz documents,
room settings). Rate limits: 10 per second, 60 per 10 s and 300 per minute, counted per user
when the request carries a valid access token and per IP otherwise (a refresh, expired or bad
token counts as anonymous); responses carry `X-RateLimit-*` headers; 429 `RATE_LIMITED` on a
breach. Request bodies reject unknown fields (400 `VALIDATION`); `GET modes?format=` rejects an
unknown format the same way. Register is 3 per 10 s and 10 per hour; guest sessions 3 per minute and 20 per hour;
play submissions (`POST quizzes/:id/plays`) 10 per 10 s and 300 per hour.

Locales: `ar-EG` (default), `ar`, `en`; see §4.1 Localization. Send `Accept-Language` on every
request; after sign-in `user.locale` is the saved preference and wins.

## 4. REST conventions and route index

- JSON everywhere (`content-type: application/json`). Unknown body fields are rejected with 400,
  so send only documented fields.
- Lists are cursor-paginated: `?cursor=&limit=` → `{ items, nextCursor }` (`nextCursor` null at
  the end).
- Times are ISO-8601 UTC strings; durations are milliseconds; money is minor units with a
  currency code.
- Retries are safe: solo plays carry client-generated item answers, live answers carry an
  `answerId` you reuse, uploads are idempotent per asset. There is no separate idempotency header.
- `GET /api/quizzes/:id` and similar public reads accept an optional bearer and personalize
  (`myBest`, favorites) when present.

Route index (full shapes in `contracts/openapi.json`):

| Area | Routes |
|---|---|
| Auth | `POST auth/register`, `verify-otp`, `resend-otp`, `login`, `refresh`, `logout`, `guest`, `google/mobile`, `apple/mobile`, `forgot-password`, `reset-password`; `GET/PATCH auth/me`; `DELETE auth/account`; `GET auth/jwks`, `auth/pow/challenge` |
| Catalogue | `GET quizzes`, `quizzes/:id`, `quizzes/:id/leaderboard`, `quizzes/:id/bingo-card`; `GET categories`, `maps`, `maps/:ref`; `GET search`, `discover`, `discover/random`, `creators/:username`; `GET feature-flags` |
| Play | `POST quizzes/:id/check`, `quizzes/:id/plays`, `quizzes/:id/disputes`; `GET me/plays`; `POST recognition/handwriting`, `recognition/voice` |
| Community | `GET/POST quizzes/:id/comments`, `DELETE comments/:id`, `PUT quizzes/:id/rating`, `POST/DELETE quizzes/:id/favorite`, `GET me/favorites`, `POST reports` |
| Modes | `GET/POST modes`, `GET modes/mine`, `GET modes/:ref`, `PATCH/DELETE modes/:id`, `POST modes/:id/publish` |
| Playlists | `GET/POST playlists`, `GET playlists/mine`, `GET/PATCH/DELETE playlists/:id` |
| AI packs | `POST packs/ai`, `GET packs/ai/mine`, `GET packs/ai/:id`, `POST packs/ai/:id/feedback` |
| Studio | `GET/POST studio/quizzes`, `GET/DELETE studio/quizzes/:id`, `PUT …/draft`, `POST …/publish`, `POST …/ai-draft`, `GET …/analytics`, `GET/POST …/collaborators`, `DELETE …/collaborators/:userId`, `GET …/versions`, `GET …/versions/:n`, `POST …/versions/:n/restore`; `POST studio/imports/parse`, `imports/document`, `imports/photo`, `imports/voice`; `POST studio/aliases`, `studio/grid/slots`, `studio/grid/clues`, `studio/images/:mediaId/suggest`; `GET studio/voices`, `POST studio/tts` |
| Media | `POST media/presign`, `media/:id/complete`; `GET/DELETE media/:id` |
| Rooms and matches | `POST rooms`, `GET rooms/mine`, `rooms/public`, `rooms/code/:code`, `rooms/:id`; `POST rooms/:id/invites`, `rooms/:id/start`, `rooms/:id/close`; `GET invites/:code`; `GET matches/:id`; `POST rooms/:id/livekit/token`, `rooms/:id/livekit/mute`, `rooms/:id/livekit/kick` |
| Social and push | `GET social/friends`, `DELETE social/friends/:userId`, `GET/POST social/requests`, `POST social/requests/:id/accept`, `…/decline`, `POST/DELETE social/block/:userId`, `GET social/users`, `social/presence`, `POST social/invite-link`, `social/invite-link/:code/accept`; `POST push/devices`, `DELETE push/devices/:token` |
| Gamification | `GET me/progress`, `me/streak`, `me/badges`, `leagues/me`, `POST leagues/preference`, `GET daily` |
| Curation (curators, editors) | `GET curation/me`, `curation/queue`, `POST curation/quizzes/:id/pick`, `DELETE curation/quizzes/:id/pick/:type`, `POST curation/apply` |
| Subscription (flag-off) | `GET subscription/plans`, `subscription/me`, `POST subscription/checkout`, `subscription/cancel` |
| Analytics | `POST analytics/events` |

Admin routes (`/api/admin/*`) exist for the web console and are not part of the app.

### 4.1 Localization

| Locale | Meaning | Notes |
|---|---|---|
| `ar-EG` | Egyptian Arabic | the default for new users and for requests without a preference |
| `ar` | Modern Standard Arabic (fusha) | replaces the old `ar-SA`; legacy `ar-SA` is accepted anywhere and stored as `ar` |
| `en` | English | |

- Resolution for everything the server writes: an explicit `?lang=` (content only) > `user.locale`
  > `Accept-Language` > `ar-EG`. Send `Accept-Language` on every request so sign-up, login and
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
  `GET /api/daily` without `?lang=` uses the user's locale, and mission progress always lands on
  the user's own locale. Search, discovery and the public lobby treat a missing `lang` as "all".
- `settings.hostVoice` must be an id from `GET /api/studio/voices` for the room `lang`; anything
  else is `INVALID_ROOM_SETTINGS` with `errors[]`.

## 5. Quiz document and rendering spec

Source of truth: `contracts/schemas/quiz-document.schema.json`. Worked examples for every
format, prompt medium and input: `contracts/fixtures/*.json` (seeded locally; find them with
`GET /api/quizzes?limit=50` and the tag `fixture:<name>`).

### 5.1 Reading a quiz

`GET /api/quizzes/:id` returns the card (title, author, category, counts, rating), `doc` (the
**sanitized** published document), `answerKeys` (`{ salt, items: { [itemId]: hashedKey[] } }`),
`modes` (compatible modes, official first), `preload[]` (resolved media URLs) and `myBest`
(per-mode best when signed in). The sanitized document never contains `answer`,
`correctOptionId`, `correct`, `correctValue`, `correctPoint`, `correctEmoji`, `regionId`,
`orderIndex`, `bucketId`, `gridCells`, `poolOptionId`, `explanation` or grid-cell answers.
`explanation` usually gives the answer away, so it arrives with the answer instead (the check
call, the play result's `perItem[]` and `match:reveal`). In PICTURE_BOX quizzes item `mediaId`s
are removed and `doc.media[]` is in an order unrelated to the items: never pair a box with a
picture by position.

`GET /api/quizzes?lang=&format=&categoryId=&subcategoryId=&sort=new|popular|rating|featured&cursor=&limit=`
lists cards with cursor pagination.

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
`POST /api/quizzes/:id/check { version, itemId, payload, modeId? }` →
`{ isCorrect, closeness, reveal, explanation }` (10 per second per user) or wait for the play
result. A quiz can disable `handwriting`/`voice` per item through `settings.allowedInputs`.

### 5.3 Format renderers

| Format | Layout |
|---|---|
| CLASSIC | list; `columns` are extra columns (`item.columns[key]`, `hint` is the usual one); answered rows fill in; typed by default |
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
{ "version": 1, "modeId": "<id or slug>", "durationMs": 61234, "finished": true, "context": "SOLO",
  "answers": [{ "itemId": "i1", "payload": { "text": "القاهرة" }, "latencyMs": 2300, "wager": 300 }] }
```

`context` is `SOLO`, `DAILY` or `PACK`; a pack play also sends `packId` (section 11.5) so the
pack marks the quiz as played.

Response: `{ playId, score, maxScore, correct, total, bestStreak, xpAwarded, rank, perItem: [{ itemId, points, isCorrect, closeness, streak, reveal, explanation }], progress: { streak, missions }, bingo }`.
`explanation` is a string or `null`. `rank` is your place on the (quiz, mode) leaderboard from
your best entry, with the leaderboard's own order (score, then time, then whoever set it first),
so a play below your best still shows your best's place; `null` when the play does not rank.
In wager modes each answer's `wager` is clamped server-side as described in section 7.

Rules the server applies: duplicate `itemId` → 400; unanswered items count as wrong; after a
minefield (`lives`) or sudden-death stop the remaining answers are ignored; guests and
unfinished plays never enter the leaderboard; `gaveUp: true` records the play without ranking.
Timing is clamped server-side: each `latencyMs` counts as at least 250 ms and at most the item
timer, and the stored `durationMs` is at least the sum of the answer latencies and at most items ×
the per-item limit. Send the real measurements; the clamps only stop impossible values.

Trivia Bingo (a `bingo.enabled` mode on a CLICKABLE quiz): first
`GET /api/quizzes/:id/bingo-card?modeId=` → `{ cardSeed, size, cells: [{ id, text, mediaId }], lineBonus }`.
Render the `size × size` card from `cells` (row-major) and mark a cell when the player taps the
pool option that answers the current item. Send `cardSeed` with the play; the response adds
`bingo: { size, cells, marked, lines, bingoAtItem, bonus }`. The first completed row, column or
diagonal ends the play (`bingoAtItem` is 1-based; later answers are ignored) and adds
`lineBonus`. Without `cardSeed` the play is refused (`BINGO_CARD_REQUIRED`); a pool smaller than
2×2 cannot be played in Bingo (`BINGO_POOL_TOO_SMALL`). Read `size` instead of assuming 5.

Leaderboards: `GET /api/quizzes/:id/leaderboard?modeId=&scope=global|country&limit=` →
`{ modeId, entries: [{ rank, userId, name, username, avatarUrl, bestScore, bestTimeMs, country }], me: { rank, bestScore, bestTimeMs } | null }`.
History: `GET /api/me/plays?cursor=`.

## 6. Answer matching

Port `contracts/answer-match.md` to Dart exactly and run `contracts/vectors.json` in the app's
test suite (CI on the backend runs the same file). Per-quiz overrides arrive in
`doc.settings.typedMatching` (`fuzzy`, `stripArticle`, `unifyHamza`, `foldTaaMarbuta`,
`foldAlefMaqsura`). Fuzzy matching (Damerau-Levenshtein ≤ 1 on keys of five or more characters)
is only used when the creator turned it on. Handwriting and voice candidates go through the same
normalizer, so one implementation serves three inputs.

## 7. Modes

`GET /api/modes?format=` (official first), `GET /api/modes/:idOrSlug`. Official modes return
`name` and `description` in your locale; user-made modes come back as written. Official slugs:
`classic`, `minefield`, `forced-order`, `random-order`, `sudden-death`, `speed-run`,
`wager-party`, `buzzer`, `live-5`, `showdown`, `trivia-bingo`, `party`. Rules schema:
`contracts/schemas/mode-rules.schema.json`.

`party` is live-only (solo plays answer 400 `MODE_LIVE_ONLY`): the host referees instead of
playing, every player spends the confidence values 1..itemCount once each, the host paces each
reveal and may flip a verdict, and a voted finale question with a free bet closes the match. Its
rules block is `party: { enabled, hostPlays, uniquePicks, reviewSeconds, finale: { enabled,
voteSeconds, wagerSeconds } }`; it needs a per-item timer and excludes wager, buzzer, bingo,
team, suddenDeath and minefield. The match loop is in section 8 ("Party").

Mode Builder: `POST /api/modes { name, description?, rules (partial), applicableFormats, publish? }`,
`PATCH /api/modes/:id`, `POST /api/modes/:id/publish`, `DELETE /api/modes/:id`, `GET /api/modes/mine`.
Invalid combinations return 400 with `code: "INVALID_MODE"` and an `errors[]` list (for example
"wager requires a per-item timer", "bingo applies to CLICKABLE quizzes only", "team size must
be between 2 and 4", "wager.min must be at least 1"). With `mode_builder` off, create,
`PATCH`, publish and `DELETE` answer 403 `MODE_BUILDER_OFF`.

What the client renders from a mode: `timer`, `order` (forced = next item only; random =
shuffle `items` once per play), `minefield.lives` (hearts), `hints` (`afterSeconds` reveals
`item.hint` after `hintDelaySec`), `showWrongInRed`, `giveUpAllowed`, `revealAtEnd`, `wager`
(ask before each item; offer `min` to `min(max, max(score, min))`, where `score` is the player's
score before the item: the server clamps every bet to that range in solo plays and live matches,
so a player at zero can still bet `min`. `wager-party` uses 100–1000), `team`, `buzzer`, `suddenDeath`, `bingo` (section
5.4 solo, section 8 live), `tolerance` (slider percent, map kilometres: full points inside,
linear decay to zero at three times the tolerance).

Every leaderboard is keyed by (quiz, mode), so a user-made mode has its own ranking.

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
  with an `error` event (`reason` says which).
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
  settings are `maxPlayers` (2–12, plan-limited: 8 free), `maxSpectators` (≤ 50), `videoEnabled`
  (forced off in PUBLIC rooms), `allowLateJoin`, `lang`, `hostVoice`, `autoRematch`, and the lobby
  preview `nextQuizId` / `nextModeId` (nullable; what the host intends to start, shown to everyone
  through `room:settings_changed`; `room:start` still names the quiz and mode)
  (`contracts/schemas/room-settings.schema.json`).
- Join with `room:join { roomId }` or `{ code, inviteCode? }` → `{ snapshot: RoomState, match }`.
  `RoomState` = `{ room, players[], spectators[], me: { role } }`; members beyond `maxPlayers` or
  arriving during a match with `allowLateJoin` off become spectators.
- Host-only: `room:settings { roomId, patch }`, `room:kick`, `room:promote { userId, role }`
  (works mid-match: the player joins the running match and scores from the current item on;
  listen for `match:player_joined` or `match:role_changed`), `room:start { roomId, quizId, modeId, kind? }`
  (`kind: 'LIVE5'` picks five random items). Everyone: `room:leave`, `room:ping { rtt }` (the
  server credits up to 150 ms of your RTT on answers), `media:state { mic, cam }` (UI mirror).
- `autoRematch: true` in settings replays the same quiz and mode after every podium:
  `room:rematch_scheduled` carries `startsAt` for a countdown, then the usual `match:pending` and
  `match:started`; `room:rematch_cancelled` says why it did not happen (`disabled`, `host_away`,
  `not_enough_players`, `start_failed`).
- Host migration: if the host socket is gone for 15 s the earliest connected player becomes host
  (`room:host_changed`). A match with nobody connected pauses and aborts after 60 s.
- Public lobby: `GET /api/rooms/public?lang=`; mine: `GET /api/rooms/mine`; close: `POST /api/rooms/:id/close`.

Match loop:
- Phases: `STARTING (3 s; 8 s for Showdown) → ROUND_INTRO (3 s or until everyone sent media_ready)
  → QUESTION (itemTimeMs) → LOCKED (250 ms) → REVEAL (4 s) → … → LEADERBOARD (5 s, every 5 items)
  → … → PODIUM (15 s) → ENDED`. `itemTimeMs` is the per-item timer, or the quiz timer divided by
  the item count clamped to 8–30 s. Count down locally from `endsAt` in `match:phase`.
- `match:item` arrives in ROUND_INTRO with the sanitized item, `preload[]` (media URLs) and the
  format extras (`pool`, `buckets`, `regions`, `image`, `mapAssetId`). Preload, then send
  `match:media_ready { matchId, itemIdx }`; QUESTION starts when everyone is ready or after 3 s.
- Answer with `match:answer { matchId, itemIdx, seq, answerId, payload }` where `seq` is the
  `phaseSeq` of the QUESTION phase, `answerId` is a client UUID you reuse on retry, and
  `payload` follows section 5.2. The ack status is one of `accepted`, `dup`, `late`,
  `wrong_phase`, `locked`, `not_player`, `beaten`; it never reveals correctness. Wait for
  `match:reveal { itemIdx, correct, explanation, perPlayer[] }`. QUESTION ends early when every
  active player has answered.
- Buzzer modes: `match:buzz` first; the winner answers, a wrong answer locks them out
  (`lockoutAfterWrong`). Wager modes: `match:wager { points }` during ROUND_INTRO or QUESTION
  before answering. Minefield and sudden death emit `match:player_eliminated`; eliminated
  players keep watching.
- Standings: `match:answer_count`, `match:leaderboard { standings, teams }`,
  `match:podium { standings, teams, awards, xp, recapPending }` then `match:recap` when the AI is
  on, plus `progress` (streak, missions, xp) and `badge:unlocked` asynchronously.
- The AI host: `match:host_line { text, mood, audioUrl }` at round intros, reveals, streaks and
  the podium; play `audioUrl` when present (Azure voice, cached), otherwise show the text with
  the host character. The host speaks the room `lang` for everyone; the voice is that language's
  default or `settings.hostVoice` (validated against `GET /api/studio/voices`).
- Team mode (`rules.team.enabled`): players are assigned round-robin to teams at start
  (`match:started.players[].team`); podium and leaderboard carry `teams[] { team, score, members }`.
- Trivia Bingo live: each player receives a private `match:bingo_card { size, cells, marked, lines }`
  (also in the snapshot as `bingo`); correct taps on a card cell mark it; `match:bingo { userId, lines }`
  announces a completed line and the match goes to PODIUM after that item's reveal.
- Resync any time with `match:resync { matchId, lastSeq? }` → `MatchSnapshot` (`phase, phaseSeq,
  questionSeq, endsAt, itemIdx, item, reveal, myAnswer, standings, players, rules, itemTimeMs,
  bingo` plus the format extras); REST equivalent `GET /api/matches/:id`.
- `server:restart { inSeconds }` precedes a deploy: reconnect with backoff after it fires.

Party (`rules.party.enabled`, official mode `party`):
- `match:started` carries `hostUserId` and `finale`. With `hostPlays` off the host is not in
  `players`: render them as the referee, never show them an answer input (`match:answer` acks
  `not_player`), and give them the host controls below. Members who are not connected when the
  host starts receive the push `match_starting { roomId, roomCode, matchId }`.
- Each QUESTION: the player picks an unused confidence value with `match:wager { matchId, itemIdx,
  points }` (integer 1..itemCount; the ack returns `remaining[]`, a spent value is refused), then
  answers. Answering without a pick spends the lowest unused value; never answering spends the
  pick (or the lowest unused value) for 0 points. `match:reveal.perPlayer[].wager` shows the stake,
  `points` is `±stake`. Streaks stay 0 and scores can go negative. The host may close the answers
  early with `match:next`.
- REVEAL and LEADERBOARD wait for the host: `match:next { matchId }` → `{ phase }` moves on, and
  `endsAt` is the safety timeout (`reviewSeconds`). During REVEAL the host may flip a verdict with
  `match:override { matchId, itemIdx, userId, isCorrect }` → `{ points, score }`; everyone receives
  `match:answer_corrected { itemIdx, userId, isCorrect, points, score, byUserId }` and should patch
  that player's row and total (`score` is absolute).
- After the last reveal (when `match:started.finale` is true): `FINALE_VOTE` opens with
  `match:finale_vote { tally, voted, total }` (repeated after every `match:vote { matchId,
  difficulty }`; re-voting replaces), ends when everyone voted, the host sends `match:next`, or
  `voteSeconds` pass. `FINALE_WAGER` begins with `match:finale { difficulty, tally }`; each player
  bets with `match:wager { points }` (`0..max(score, itemCount)`), the phase ends when everyone bet,
  on `match:next`, or after `wagerSeconds`. Then `match:phase QUESTION` with `itemIdx = itemCount`
  and `match:item { …, finale: true, difficulty }` (no ROUND_INTRO: the item arrives with the
  question, so there is no preload window); answer as usual, the reveal is host-paced again, then
  PODIUM. Snapshots carry `picksUsed`, `myWager`, `myVote` and `finale` for a resume.
- The finale item comes from another published quiz of the same format and language (same
  category preferred); when none exists `finale` is false and the last reveal goes to the podium.

Showdown: `showdown:queue { lang?, quizId? }` → `{ queued: true, matched? }`; `showdown:matched { roomId, code, quizId, opponent, isBot }`
arrives within 10 s (a bot when nobody is waiting); then `room:join { roomId }` and play as
above. The first correct answer per item wins it; a later correct answer is acked `beaten`
with zero points. `showdown:cancel {}` leaves the queue.

## 9. Audio/video

`POST /api/rooms/:id/livekit/token` → `{ url, token, roomName, canPublish, videoAllowed, policy }`.
Connect with `livekit_client` using `url` and `token`. Players publish microphone (and camera
when `videoAllowed`), spectators only subscribe. `policy` carries the plan's limits
(`maxVideoHeight` 360 free / 720 Pro, simulcast, adaptive stream, dynacast) and the rule to
drop to audio-only after 5 s of poor connection quality. The LiveKit room is per social room
(`room:<roomId>`) and survives rematches, so keep the call up between matches. Public rooms are
audio-only. Host controls: `POST /api/rooms/:id/livekit/mute { userId? }` (everyone when omitted)
and `POST /api/rooms/:id/livekit/kick { userId }`; the socket event `media:muted` tells the
muted side. Mirror mic and camera toggles with `media:state`; `media:participant { userId, joined }`
tells you who joined or left the call. When LiveKit is not configured the token call returns
403 `LIVEKIT_OFF`: hide the call UI and play the match without it. Game events never travel
over LiveKit data channels.

## 10. Media

Upload: `POST /api/media/presign { kind: IMAGE|AUDIO|VIDEO, mime, bytes, attribution? }` →
`{ assetId, uploadUrl, method, headers }` → PUT the bytes to `uploadUrl` with those headers →
`POST /api/media/:id/complete { startMs?, endMs? }` (audio trim window, capped at 15 s) → poll
`GET /api/media/:id` until `status` is `READY` (`FAILED` and `REJECTED` carry `error`;
`moderation.status` is `ok`, `rejected` or `skipped`). READY assets expose `urls.variants`:
images `1600`, `800`, `thumb` (WebP); audio `aac`. Limits: image 10 MB (jpeg, png, webp), audio
20 MB (mp3, m4a, aac, ogg, wav, webm), video deferred to v1.1. Quiz reads include `preload[]`
with resolved URLs for every media reference; in live matches `match:item.preload` does the
same per item. Host-voiced prompts: `GET /api/studio/voices`,
`POST /api/studio/tts { text, voice?, style?, lang? }` → an audio asset plus a ready `mediaRef`
to put in the document. Maps: `GET /api/maps`, `GET /api/maps/:ref` (regions + `svgUrl`);
bundled maps cover the world, the Arab world, Egypt, Saudi Arabia, Africa and Europe.

## 11. Studio

### 11.1 Drafts and publishing

`POST /api/studio/quizzes { title, format, lang?, description?, categoryId?, subcategoryId?, tags?, difficulty?, doc? }`
→ card + `draftVersion` + `doc`. `GET /api/studio/quizzes/:id` → the full draft (answers
included) plus `problems[]` (semantic validation to show inline). `PUT /api/studio/quizzes/:id/draft { doc?, title?, description?, categoryId?, subcategoryId?, tags?, difficulty?, defaultModeId? }`
(schema-validated; incomplete documents are allowed; autosave here). `POST /api/studio/quizzes/:id/publish`
validates fully (400 `INVALID_DOCUMENT` with `errors[]`), enforces the monthly quota by trust
level (403 `PUBLISH_QUOTA`; guests get `GUEST_RESTRICTED`) and moves the quiz to `REVIEW` (AI
pre-review, minutes) then `LAB`, or straight to `LAB` without AI. A quiz kept in `REVIEW` carries
`reviewNotes` the creator can act on. `GET /api/studio/quizzes` lists mine;
`DELETE /api/studio/quizzes/:id` removes.

Imports: `POST /api/studio/imports/parse { text, kind?: 'paste'|'csv' }` → candidate items +
`suggestedFormat`; `POST /api/studio/imports/document { items, format? }` (send the parse, photo or voice
items back unchanged, edited or not: `{ prompt, answer, aliases[], hint?, options?, correctIndex? }`;
`format` is `CLASSIC` by default or `MULTIPLE_CHOICE`) → a document to put into the draft; `POST /api/studio/imports/photo { imageBase64, mime, lang }` (AI vision);
`POST /api/studio/imports/voice { audioBase64, mime, lang }` (speech to text).

AI draft: `POST /api/studio/quizzes/:id/ai-draft { topic, count?, lang?, difficulty?, inputKinds?, instructions? }`
→ `{ doc, problems, usage }` saved as the draft. Daily quota by plan (3 free); 503
`AI_UNAVAILABLE` when AI is off; 403 `AI_DRAFT_QUOTA` when used up.

### 11.2 Creator helpers

| Call | Use in the editor |
|---|---|
| `POST /api/studio/aliases { lang?, items: [{ id?, canonical, aliases? }], useAi? }` | After the creator types an answer: show `suggestions[]` (`source: rule \| ai`) as chips to accept. Only variants the matcher cannot already fold are returned; `ai: false` means the AI pass was skipped. |
| `POST /api/studio/grid/slots { rows, cols, cells: [{ row, col, block? }] }` | Crossword numbering: `numbers[]` to print in cells, `slots[]` (`number`, `direction`, `cells`) to build the clue list. Pure; call on every layout change. |
| `POST /api/studio/grid/clues { lang?, theme?, words: [{ id, answer, direction? }] }` | AI clue suggestions per slot; 503 when the AI is off, so keep the manual clue field. |
| `POST /api/studio/images/:mediaId/suggest { lang?, context? }` | After an image upload (own assets only): `subject`, `answer`, `aliases`, `tags`, `prompt`, `decoys`, `confidence`, `notes`. Prefill, never auto-save. 503 when the AI is off. |
| `GET/POST/DELETE /api/studio/quizzes/:id/collaborators[/:userId]` | Co-authors and editors (`{ userId \| username, role: CO_AUTHOR \| EDITOR }`, author only, max 10). Collaborators read and edit the draft and can publish; a collaborator can remove themselves. |
| `GET /api/studio/quizzes/:id/versions`, `GET …/versions/:n`, `POST …/versions/:n/restore` | History (`isDraft`, `isLive`, `publishedAt`, `changelog`); restore copies an older document into the current draft; the live version changes only on the next publish. |
| `GET /api/studio/quizzes/:id/analytics?days=30` | `lifetime`, `window` (plays, by context, live matches), `series[]` per day, `completion`, `gaveUpRate`, `items[]` (`shown`, `correctRate`, `popularWrong[]`). When `locked` is `creatorAnalytics` the per-item part needs the Pro capability (only once the `subscription` flag is on). |

Image moderation: every processed image carries `moderation.status`; a `REJECTED` asset cannot
be used in a quiz, so show its `error` to the creator.

### 11.3 Recognition fallbacks and the AI referee

- `POST /api/recognition/handwriting { imageBase64, mime, lang, quizId?, version?, itemId? }` and
  `POST /api/recognition/voice { audioBase64 (wav/ogg-opus/webm-opus ≤ 5 s), mime, lang, … }` →
  `{ candidates: [{ text, confidence, normalized }], matched, matchedText }`. Use on-device
  recognition first and call these on low confidence; in Showdown and live matches the server
  result is authoritative.
- On the result screen of a typed item offer "I typed X, it should have counted":
  `POST /api/quizzes/:id/disputes { itemId, typed, version? }` → `{ accepted, source: match | fuzzy | ai | rules, alias, reason }`
  (`reason` is written in your locale).
  When accepted the alias is added to the live version for everyone (re-fetch `answerKeys`
  before replaying). `DISPUTE_LIMIT` (403) after 20 disputes per day; `NOT_TYPED` for non-text items.

### 11.4 Community, curation, discovery

- Community: `GET/POST /api/quizzes/:id/comments` (`{ body }`, 1–1000 characters after trimming), `DELETE /api/comments/:id`,
  `PUT /api/quizzes/:id/rating { stars }`, `POST/DELETE /api/quizzes/:id/favorite`,
  `GET /api/me/favorites`. Reports: `POST /api/reports { targetType: QUIZ|COMMENT|USER|ROOM|MODE, targetId, reason, details? }`.
- Curation (users with roles): `GET /api/curation/me` (my roles), `GET /api/curation/queue`,
  `POST /api/curation/quizzes/:id/pick { type: CURATOR|EDITOR|FEATURED, note? }`,
  `DELETE …/pick/:type`, `POST /api/curation/apply { subcategoryId, note }`.
- Discovery: `GET /api/search?q=&lang=&format=&categoryId=&limit=` (ranked, not paginated), `GET /api/discover?lang=&country=`
  (`featured`, `popular`, `new`, `nearYou`, `forYou`), `GET /api/discover/random?lang=&format=`,
  `GET /api/creators/:username`, `GET /api/categories` (categories with subcategories, Arabic
  and English names), playlists (`GET/POST /api/playlists`, `GET /api/playlists/mine`,
  `GET/PATCH/DELETE /api/playlists/:id`; create and update take `{ title, description?, isPublic?, quizIds? }`).

### 11.5 AI packs ("surprise me")

A pack is a themed bundle of 3–5 quizzes the backend assembles for one player: quizzes from the
catalogue they have not played, plus at most one quiz written for them by the AI. Show the entry
point only when the `ai_packs` flag is explicitly `true` (403 `AI_PACKS_OFF` otherwise).

- `POST /api/packs/ai { lang?, categoryId? }` → a pack object. `status` is `READY` when the
  rules fallback built it on the spot (guests, used-up daily quota, AI off), or `PENDING` while
  the AI builds it: poll `GET /api/packs/ai/:id` every few seconds or wait for the `notify`
  event / push with `data.kind = "pack_ready"` or `"pack_failed"` (`data.packId`, `data.status`).
  409 `AI_PACK_PENDING` while one is in flight; one request per 10 s. `categoryId` (from
  `GET /api/categories`) constrains the theme; the AI still picks the subcategory.
- Pack object: `{ id, status: PENDING|READY|FAILED|EXPIRED, generator: AI|RULES, lang, title,
  description, theme: { category, subcategory }, items: [{ order, source: CATALOGUE|SHELF|GENERATED,
  played, playedAt, reaction, quiz: card }], progress: { played, total }, reaction,
  degradedReason, failReason, expiresAt, createdAt }`. `source: GENERATED` (and `SHELF`, a quiz
  written for another player's pack) have `quiz.isAiGenerated: true` and author `lamma_ai`:
  label them "written by Lamma AI". `degradedReason` explains a pack with fewer or no generated
  quizzes (`quota`, `guest`, `ai_unavailable`, `global_cap`, `rejected: …`); it is informational.
- Play an item with the normal flow: `GET /api/quizzes/:id` (generated quizzes open only for
  the player who received them), then `POST /api/quizzes/:id/plays` with `context: "PACK"` and
  `packId`. Pack plays feed streaks, missions and badges; they never enter public leaderboards
  for generated quizzes.
- `POST /api/packs/ai/:id/feedback { reaction: up|down, quizId?, reason?: wrong_answer|offensive|boring|other }`.
  Without `quizId` it rates the pack; with one it rates that quiz. A `down` with
  `wrong_answer` or `offensive` on a generated quiz opens a report automatically.
- `GET /api/packs/ai/mine?cursor=&limit=` lists the player's packs, newest first; packs expire
  after 7 days (`EXPIRED`).

## 12. Social, push and presence

Friends: `GET /api/social/friends` (each with `presence.status`: `online`, `in_room`, `in_match`,
`offline`), `GET/POST /api/social/requests` (`{ username }` or `{ userId }`),
`POST /api/social/requests/:id/accept|decline`, `DELETE /api/social/friends/:userId`,
`POST/DELETE /api/social/block/:userId`, `GET /api/social/users?q=`,
`GET /api/social/presence?ids=a,b`. Socket events `social:friend_request` and
`social:friend_accepted` arrive live. Invite links: `POST /api/social/invite-link` → `link`
(`<APP_LINK_BASE>/f/<code>`), `POST /api/social/invite-link/:code/accept`.

Room links are `<APP_LINK_BASE>/r/<roomCode>?i=<inviteCode>`; `POST /api/rooms/:id/invites { toUserId? }`
returns `{ code, link, whatsapp, expiresAt, delivery }` (`whatsapp` is a ready `wa.me` share
URL). Resolve a link with `GET /api/invites/:code` or `GET /api/rooms/code/:code`, then
`room:join { code, inviteCode }`. An invite created with `toUserId` admits only that user, and a
single-use invite admits exactly one, even when two people join at the same moment. Direct invites reach the invitee as `social:invite` while
online and as a push (`data.kind = invite`, `data.roomCode`, `data.inviteCode`) otherwise;
`delivery` (`socket`, `push`, `skipped`) says which.

Push: register the FCM token with `POST /api/push/devices { token, platform: IOS|ANDROID, lang }`
(`lang` is informational; notification text follows `user.locale`),
remove it with `DELETE /api/push/devices/:token` (only removes your own device). While the socket is connected notifications
arrive as the `notify` socket event instead of a push. `data.kind` is one of `invite`,
`room_opened_by_friend`, `match_starting`, `friend_request`, `friend_accepted`,
`friend_joined_app`, `pack_ready`, `pack_failed`, `generic`; deep-link on `data.roomCode` / `data.inviteCode`
when present and open the pack on `data.packId`.

## 13. Gamification

`GET /api/me/progress` (xp, coins, streak, league, unlocked badges), `GET /api/me/streak`
(`atRisk` means play today or lose it; freezes cover one missed day), `GET /api/me/badges`
(every definition with `level`, `value`, `nextThreshold`, `unlockedAt`, grouped by `category`:
PLAY, CREATE, STREAK, SOCIAL, LIVE, SHOWDOWN, DATE, SPECIAL; 140 today), `GET /api/leagues/me`,
`POST /api/leagues/preference { enabled }`, `GET /api/daily?lang=` (defaults to your locale; today's quiz, `modeId`, three
missions with progress; play it with `context: "DAILY"`). Every play response carries
`progress.streak` and `progress.missions`; socket events `badge:unlocked` and `progress` arrive
asynchronously after plays and matches, so refresh the relevant screens on them. Date badges
use Cairo local time and the Umm al-Qura Hijri calendar (Ramadan, both Eids, national days).

## 14. Monetization plumbing (flag-off)

`user.subscription` is null for everyone until the paid phase. The flags `subscription`,
`payment_revenuecat`, `payment_paymob`, `coins_store`, `gifting` are off; hide every paid surface
unless a flag is explicitly true. Coins already accrue from missions so the store can light up
later without a migration. Read entitlements from the server, never from a hard-coded plan:

| Call | Returns |
|---|---|
| `GET /api/subscription/me` | `{ planSlug, maxPlayers, aiDraftsPerDay, maxVideoHeight, capabilities, subscription }`. Use `maxPlayers` to cap the room-size picker; `capabilities` says which of `videoHd`, `biggerRooms`, `unlimitedAiDrafts`, `creatorAnalytics`, `customHostVoice`, `earlyEvents` the user holds. |
| `GET /api/subscription/plans` | Catalogue for the future paywall: `{ slug, name, priceEgp, priceUsd, annual, limits, capabilities, providers }` plus day passes. |
| `POST /api/subscription/checkout { planSlug, interval: 'monthly'\|'annual', provider: 'REVENUECAT'\|'PAYMOB' }` | 403 `UPGRADE_UNAVAILABLE` while the flags are off. RevenueCat: the app runs the store purchase and the backend learns about it from the RevenueCat webhook. Paymob: a hosted checkout URL to open in a web view. |
| `POST /api/subscription/cancel` | Store subscriptions answer `MANAGE_IN_STORE` (open the OS subscription screen); Paymob subscriptions cancel at period end. |

Errors that mean "upgrade": `ROOM_SIZE_PLAN` (room bigger than the plan allows),
`AI_DRAFT_QUOTA` (daily AI drafts used). Paid access holds while `subscription.status` is
`ACTIVE`, or `CANCELLED` / `PAST_DUE` with `currentPeriodEnd` in the future.

## 15. Observability

Send batched product events: `POST /api/analytics/events { events: [{ name, props?, ts, sessionId? }] }`
(`ts` is epoch milliseconds; max 50 per call; names like `screen_view`, `room_open`, `quiz_start`, `quiz_finish`,
`invite_share`). Generate an `X-Request-Id` per request and log it on your side; the server logs
every request with its id, so support can match a crash to a server log line. `GET /api/health`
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
| v0.8 (current) | AI packs: request, poll or `pack_ready`, play with `context: "PACK"`, feedback (`test/e2e/packs.e2e-spec.ts`). |
| v0.7 | Refresh rotation, logout, age gate (`test/e2e/auth.e2e-spec.ts`); entitlements and flag-off checkout (`subscription.e2e-spec.ts`); promote mid-match, auto-rematch, offline invite push (`socket-room`, `socket-match`); Trivia Bingo solo and live, team mode (`quiz`, `socket-match`); creator helpers, collaborators, versions, analytics, AI referee (`studio-helpers`, `studio-quizzes`); 140 badges. |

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
| `NOT_HOST`, `ROOM_PRIVATE`, `ROOM_FULL`, `MATCH_RUNNING`, `NO_PLAYERS`, `MODE_NOT_APPLICABLE` | rooms | host-only action (also `match:next` / `match:override`), invite needed, capacity reached, a match already runs, nobody connected (party: no player besides the referee), mode not valid for the quiz format |
| `MODE_LIVE_ONLY` | solo plays | the mode (party) is only played in a room |
| `ROOMS_OFF`, `SHOWDOWN_OFF`, `LIVEKIT_OFF`, `MODE_BUILDER_OFF`, `FEATURE_UNAVAILABLE` | flags / config | feature disabled; hide the entry point |
| `ROOM_SIZE_PLAN`, `AI_DRAFT_QUOTA`, `UPGRADE_UNAVAILABLE` | plan | needs Pro, or checkout is not open yet |
| `GUEST_RESTRICTED`, `PUBLISH_QUOTA`, `INVALID_DOCUMENT`, `INVALID_MODE`, `COLLABORATOR_LIMIT` | studio | sign in to publish; monthly limit; validation `errors[]`; max 10 collaborators |
| `BINGO_CARD_REQUIRED`, `BINGO_POOL_TOO_SMALL`, `MODE_NOT_BINGO` | Bingo | deal a card first; pool under 2×2; wrong mode |
| `DISPUTE_LIMIT`, `NOT_TYPED` | referee | 20 per day; only typed items |
| `AI_UNAVAILABLE`, `SPEECH_UNAVAILABLE` | AI / speech | provider off or down; show the manual path |
| `AI_PACKS_OFF`, `AI_PACK_PENDING`, `PACK_NOT_FOUND`, `QUIZ_NOT_IN_PACK`, `CATEGORY_NOT_FOUND` | AI packs | flag off (hide the entry point); a pack is already being built (show it); not yours or expired; feedback for a quiz outside the pack; unknown `categoryId` |
| `HTTP_<status>` | sockets | only for a body without a code; rooms, matches and quizzes answer specific `*_NOT_FOUND` codes |

## Appendix B. A room match, event by event

1. Host: `POST /api/rooms` → share `link` from `POST /api/rooms/:id/invites`.
2. Everyone: connect to `/game`, wait for `hello`, `room:join { code, inviteCode }` → `snapshot`.
   Others see `room:player_joined`. Optional: `POST /api/rooms/:id/livekit/token` and join the call.
3. Host: `room:start { roomId, quizId, modeId }` → ack `{ matchId }`. All players receive
   `match:pending` then `match:started { quiz, mode, rules, players, itemTimeMs }` (and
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
   a higher `seq`.

Party variant: in step 5 the player sends `match:wager` (the pick) before `match:answer`; after
`match:reveal` the host reviews, optionally `match:override`, then `match:next`; after the last
reveal `match:phase FINALE_VOTE` + `match:finale_vote` → `match:vote` → `match:phase FINALE_WAGER`
+ `match:finale` → `match:wager` (the bet) → `match:phase QUESTION { itemIdx: itemCount }` +
`match:item { finale: true }` → answer → reveal → `match:next` → podium.
