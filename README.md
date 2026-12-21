# Lamma backend (لمّة)

Backend for **Lamma**, an ad-free, Arabic-first social trivia platform. Players solve quizzes in
ten formats, build their own quizzes and game modes, duel 1v1 in Showdown, and play together in
live audio/video rooms with an AI host.

This repo is the backend only. The Flutter app is in a separate repo and is built from
[docs/MOBILE_HANDOFF.md](docs/MOBILE_HANDOFF.md) and the versioned [contracts/](contracts/) package.

| | |
|---|---|
| **Stack** | Node 20 · NestJS 11 · TypeScript 5 · PostgreSQL 16 (Prisma 5.22) · Redis 7 · BullMQ · Socket.IO 4 · LiveKit |
| **AI / speech** | Anthropic (Sonnet 5.5, Haiku 5.5) · Azure Speech TTS/STT |
| **API** | REST under `/api` (≈140 paths), Swagger at `/api/docs`, sockets on namespace `/game` |
| **Contracts** | `contracts/VERSION` **0.13.0** |
| **Locales** | `ar-EG` (default), `ar` (Modern Standard Arabic), `en` |

## Contents

1. [What the service does](#1-what-the-service-does)
2. [System overview](#2-system-overview)
3. [Module map](#3-module-map)
4. [Quick start](#4-quick-start)
5. [How a request is handled](#5-how-a-request-is-handled)
6. [Authentication](#6-authentication)
7. [Quizzes: content model and lifecycle](#7-quizzes-content-model-and-lifecycle)
8. [Live matches](#8-live-matches)
9. [Showdown 1v1](#9-showdown-1v1)
10. [AI features](#10-ai-features)
11. [Background jobs and crons](#11-background-jobs-and-crons)
12. [Data: what lives where](#12-data-what-lives-where)
13. [Feature flags](#13-feature-flags)
14. [Contracts with the mobile app](#14-contracts-with-the-mobile-app)
15. [Testing and verification](#15-testing-and-verification)
16. [Configuration](#16-configuration)
17. [Deployment](#17-deployment)
18. [Repository layout](#18-repository-layout)
19. [Gotchas](#19-gotchas)
20. [Further reading](#20-further-reading)

---

## 1. What the service does

| Area | What players and creators get |
|---|---|
| **Play** | Solo play of any quiz under any mode, leaderboards per (quiz, mode), Daily Dose and missions |
| **Create** | Quiz Studio for all ten formats, Mode Builder, collaborators, version history, AI drafting helpers, creator analytics |
| **Compete** | Showdown 1v1 with matchmaking (or a bot after 10 s), live rooms for groups with audio/video |
| **Social** | Friends, presence, invite links, comments, ratings, favorites, playlists, push notifications |
| **Progress** | XP, streaks with freezes, weekly leagues, 138 badges (including Ramadan, Eid and Hijri dates) |
| **Discover** | Search, feeds, curator and editor picks, categories, AI "surprise me" packs |
| **Operate** | Admin console, moderation queue, reports, feature flags, audit log, payments (built, switched off) |

The ten quiz formats:

| Format | Idea |
|---|---|
| `CLASSIC` | Type every answer in a list |
| `MULTIPLE_CHOICE` | Pick one option per question |
| `CLICKABLE` | Click the right items in a set |
| `PICTURE_CLICK` | Click the right spot on an image |
| `MAP` | Locate places on a map |
| `GRID` | Crossword-style grid |
| `ORDER_UP` | Put items in order |
| `SORTABLE` | Drag items into buckets |
| `SLIDESHOW` | One media prompt at a time |
| `PICTURE_BOX` | Name what each picture shows |

The ten official modes: `classic`, `minefield`, `forced-order`, `random-order`, `sudden-death`,
`speed-run`, `wager-party`, `buzzer`, `showdown`, `trivia-bingo`. Users can author more.

## 2. System overview

```mermaid
flowchart LR
    subgraph Clients
        APP["Flutter app<br/>(separate repo)"]
        ADMIN["Admin pages<br/>Architecto web app, /admin/lamma"]
    end

    subgraph API["Lamma API (NestJS, one image)"]
        REST["REST /api"]
        WS["Socket.IO /game"]
        WORKERS["BullMQ workers"]
        CRON["Crons<br/>(advisory-locked)"]
    end

    PG[("PostgreSQL 16<br/>system of record")]
    REDIS[("Redis 7<br/>live state, queues,<br/>rate limits, presence")]
    LK["LiveKit<br/>audio/video"]
    S3[("S3 or local disk<br/>media")]

    subgraph External["External providers (all optional locally)"]
        CLAUDE["Anthropic Claude"]
        AZURE["Azure Speech"]
        FCM["Firebase FCM"]
        PAY["RevenueCat · Paymob"]
        SMTP["Resend mail (SMTP fallback)"]
    end

    APP -- HTTPS --> REST
    APP -- WebSocket --> WS
    APP -- "WebRTC (media never<br/>passes through the API)" --> LK
    ADMIN -- HTTPS --> REST

    REST --> PG
    REST --> REDIS
    WS --> REDIS
    WORKERS --> REDIS
    WORKERS --> PG
    CRON --> PG
    REST -- "mint tokens,<br/>room controls" --> LK
    LK -- webhooks --> REST
    WORKERS --> S3
    WORKERS --> CLAUDE
    WORKERS --> AZURE
    WORKERS --> FCM
    REST --> SMTP
    PAY -- webhooks --> REST
```

Every task of the one Docker image serves HTTP, sockets, queue workers and crons. Sockets fan out
across tasks through the Redis adapter, and timers are BullMQ jobs, so any task can pick up any
match.

## 3. Module map

```mermaid
flowchart TB
    LIVE["Live<br/>room · match · realtime · livekit ·<br/>showdown · social · push"]
    ENG["Engagement<br/>gamification · badge · daily ·<br/>pack · analytics · admin"]
    CONTENT["Content<br/>quiz · answer-match · mode · scoring ·<br/>taxonomy · media · recognition · studio ·<br/>curation · community · discovery · playlist"]
    IDENT["Identity<br/>auth · subscription"]
    AIM["AI and speech<br/>ai · tts"]
    PLAT["Platform<br/>config · prisma · redis · queue · common ·<br/>audit · feature-flag · mail · phone-code · i18n"]

    LIVE --> CONTENT
    LIVE --> IDENT
    ENG --> CONTENT
    CONTENT --> AIM
    LIVE --> AIM
    ENG --> AIM
    CONTENT --> PLAT
    IDENT --> PLAT
    AIM --> PLAT
```

| Area | Modules in `src/` | Owns |
|---|---|---|
| Platform | `config`, `prisma`, `redis`, `queue`, `common`, `audit`, `feature-flag`, `mail`, `phone-code`, `i18n`, `sentry.ts` | Env validation, DB and Redis clients, queues, guards, pipes, error envelope, throttler storage, audit log, flags, mail and WhatsApp code senders, translations |
| Identity | `auth`, `subscription` | Email + OTP, Google/Apple sign-in, phone number + code, guests, JWT and refresh rotation, anti-abuse; plans, entitlements, payment webhooks |
| Content | `quiz`, `answer-match`, `mode`, `scoring`, `taxonomy`, `media`, `recognition`, `studio`, `curation`, `community`, `discovery`, `playlist`, `comment` | Quiz documents, answer matching, mode rules, scoring, categories, uploads, handwriting/voice, creator tools, publishing and moderation, search and feeds |
| Live | `room`, `match`, `realtime`, `livekit`, `showdown`, `social`, `push` | Rooms, the match engine, the socket gateway, LiveKit, matchmaking and bot, friends and presence, notifications |
| Engagement | `gamification`, `badge`, `daily`, `pack`, `analytics`, `admin` | Streaks, leagues, XP, badges, Daily Dose, AI packs, events, admin API |
| AI and speech | `ai`, `tts` | Claude client with cached prompts and a circuit breaker; Azure TTS with a Redis audio cache |

**Pure logic has no I/O.** Document validation, the answer normalizer, scoring, mode rules, Bingo
cards, grid numbering and alias rules are plain functions with Jest tests. The Flutter app ports
them to Dart and checks itself against the same vectors and fixtures in `contracts/`.

## 4. Quick start

**Prerequisites:** Node 20.20.2 (via `nvm`), Docker Desktop.

```bash
nvm use 20.20.2                                   # older Node breaks jest and eslint
npm install
docker compose up -d postgres redis livekit       # ports 5434, 6380, 7880
cp .env.example .env
npm run gen:jwt-keys >> .env
echo SEED_DEV_USERS=true >> .env
set -a && . ./.env && set +a
npx prisma migrate dev                            # apply migrations
npm run db:seed                                   # taxonomy, modes, 138 badges, the launch catalogue, flags, dev users
npm run start:dev                                 # http://localhost:3100/api
```

Then:

- Swagger UI: <http://localhost:3100/api/docs>
- Health: `curl localhost:3100/api/health`
- Full test suite: `npm run test:all` (unit, integration, e2e; see §15)

**Dev users** (password `Passw0rd!`): `admin@dev.local`, `tester1@dev.local`,
`tester2@dev.local`, `tester3@dev.local`. Without a mail transport (`RESEND_API_KEY` or SMTP), OTP
and reset codes are printed in the API log with the `[MAIL-DRY]` prefix.

**Optional pieces:**

| Want | Do |
|---|---|
| S3-compatible media store | `docker compose --profile s3 up -d s3mock`, then set `MEDIA_DRIVER=s3` and the `S3_*` vars (see `docker-compose.yml`) |
| API in Docker too | `docker compose --profile full up -d` |
| Admin pages | In `../architecto`: run its backend and `frontend` (`npm run dev`), set `ARCHITECTO_JWKS_URL` / `ARCHITECTO_ISSUER` here, open <http://localhost:5173/admin/lamma> as an Architecto admin |
| Real AI and speech | Export `ANTHROPIC_API_KEY`, `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION` before starting the API |

Ports are offset from Architecto (API 3100, Postgres 5434, Redis 6380) so both run side by side.

### Scripts

| Command | What it does |
|---|---|
| `npm run start:dev` / `build` / `start:prod` | Run with watch / compile / run the build |
| `npm run lint` / `test` / `test:int` / `test:e2e` / `test:all` | ESLint (with Prettier), Jest unit, integration, e2e, all three |
| `npm run db:migrate:dev` / `db:migrate` / `db:seed` / `db:studio` / `db:reset` | Prisma |
| `npm run gen:jwt-keys` | Generate an RS256 key pair for `.env` |
| `npm run contracts:export` / `contracts:check` | Regenerate / verify `contracts/openapi.json` |
| `npm run ref:play` | Headless reference client that plays the golden fixtures |

## 5. How a request is handled

```mermaid
flowchart LR
    R["HTTP request"] --> H["helmet, CORS,<br/>request id, pino log"]
    H --> T["Rate limiter<br/>10/s · 60/10 s · 300/60 s<br/>counters in Redis"]
    T --> A["JWT guard<br/>(public routes skip)"]
    A --> F["Feature flag guard<br/>@RequireFeature"]
    F --> V["ValidationPipe<br/>whitelist + forbid unknown"]
    V --> C["Controller → Service"]
    C --> OK["JSON response"]
    C -. throws .-> E["AllExceptionsFilter<br/>localized error envelope"]
```

Every error has the same shape. The app switches on `code`, never on `message`:

```json
{
  "statusCode": 403,
  "timestamp": "2026-11-03T12:00:00.000Z",
  "path": "/api/rooms",
  "method": "POST",
  "code": "FEATURE_UNAVAILABLE",
  "message": "This feature is not available right now"
}
```

**Locale** is resolved per request: the user's saved locale, then `Accept-Language`, then `ar-EG`.
Errors, mail, push, host lines and catalogue fields all come out in that locale.

## 6. Authentication

Ways to sign in: email + password with an OTP, Google or Apple token exchange from the app, a
phone number with a code sent by SMS or on WhatsApp, or a guest session that can be upgraded later.
Access tokens are RS256 JWTs (public key at `GET /api/auth/jwks`); refresh tokens rotate on
every use.

```mermaid
sequenceDiagram
    autonumber
    participant App
    participant API
    participant Redis
    participant Mail

    App->>API: GET /auth/pow/challenge (when proof of work is on)
    App->>API: POST /auth/register {email, password, ageConfirmed}
    API->>API: anti-abuse: IP velocity, disposable email, captcha, PoW
    API->>Mail: send OTP
    App->>API: POST /auth/verify-otp {email, code}
    API-->>App: {accessToken, refreshToken}

    Note over App,API: later, when the access token expires
    App->>API: POST /auth/refresh {refreshToken}
    API->>Redis: is jti denied? deny old jti
    API-->>App: new access + refresh pair

    App->>API: POST /auth/logout {everywhere: true}
    API->>Redis: auth:revoked:{userId}
```

Other routes: `POST /auth/login`, `/auth/guest`, `/auth/google/mobile`, `/auth/apple/mobile`,
`/auth/phone/start`, `/auth/phone/verify`, `/auth/resend-otp`, `/auth/forgot-password`,
`/auth/reset-password`, `GET /auth/me`.

Phone sign-in is one flow for a new and a known number: `phone/start` sends a 6-digit code
as a text message through Twilio or as a WhatsApp message through Meta's Cloud API, whichever
is set up (`src/phone-code`, no Firebase; the answer names the `channel`), and `phone/verify`
signs the number in, creating the account when it has none. The code and every counter that
bounds the cost of sending live in Redis under a hash of the number (`src/auth/phone-code.store.ts`):
one code a minute and five a day per number, a daily cap per IP, a ceiling per day for
everyone, and a 15-minute lock after five wrong codes. A phone account has no email: its
`User.email` is a placeholder under `phone.invalid` that no email route accepts, and the API
shows `email: null`. It is off until the `phone_auth` flag is on and a sender is configured
(`docs/GO_LIVE.md`).

Sign-up rules: users must confirm they are 13 or older; new accounts are limited to 20 per IP per
24 hours (`MAX_SIGNUPS_PER_IP_24H`), and guests are not counted.

## 7. Quizzes: content model and lifecycle

A quiz is a `Quiz` row plus `QuizVersion` rows. Each version holds a JSON document validated
against [contracts/schemas/quiz-document.schema.json](contracts/schemas/quiz-document.schema.json).
Every item has three independent axes:

```mermaid
flowchart LR
    Q["Quiz format<br/>(10 kinds)"] --- I["Item"]
    I --- P["Prompt<br/>text · image · audio ·<br/>host-voiced · emoji · video"]
    I --- IN["Input<br/>typed · mcq · true/false ·<br/>handwriting · voice · tap region ·<br/>drag order · drag bucket ·<br/>slider · map point · emoji"]
```

`FORMAT_INPUTS` in the code decides which inputs each format allows.

### Lifecycle

```mermaid
stateDiagram-v2
    [*] --> DRAFT: creator starts in Studio
    DRAFT --> REVIEW: publish (document frozen,<br/>answer keys hashed)
    REVIEW --> LAB: AI pre-review passes
    REVIEW --> REMOVED: moderator rejects
    LAB --> CURATOR_PICK: curator promotes
    CURATOR_PICK --> EDITOR_PICK: editor promotes
    EDITOR_PICK --> FEATURED
    LAB --> REMOVED: reports + moderation
    CURATOR_PICK --> REMOVED
    FEATURED --> REMOVED
    [*] --> UNLISTED: AI pack quiz passes the verifier
    UNLISTED --> REMOVED: 3 reports or admin retract
```

On publish the server stores salted SHA-256 answer keys, so solo play can check answers offline.
Every version is kept and can be restored into the draft.

### Answer matching

Typed, handwritten and spoken answers all go through one normalizer
(`src/answer-match/normalize.ts`). It handles NFKC, Arabic diacritics (tashkeel), tatweel, hamza
forms, taa marbuta, alef maqsura, Arabic/Latin digits, articles, Latin accents and optional fuzzy
matching. The Dart port must pass the same [contracts/vectors.json](contracts/vectors.json).

### Scoring

`src/scoring/scoring.ts` is pure:

```
points = base × difficulty × speed bonus × streak bonus      (+ wager and closeness variants)
```

Solo plays and live matches use the same function.

## 8. Live matches

A room is a persistent group (`Room`, `RoomMember` in Postgres). A match is one game inside a room.
Match state lives in **Redis**; Postgres is written only at **REVEAL** and **PODIUM**.

### Phase machine

```mermaid
stateDiagram-v2
    [*] --> LOBBY
    LOBBY --> STARTING: host starts
    STARTING --> ROUND_INTRO
    ROUND_INTRO --> QUESTION
    QUESTION --> LOCKED: timer ends or everyone answered
    LOCKED --> REVEAL: scores saved to Postgres
    REVEAL --> LEADERBOARD: every 5 items
    REVEAL --> QUESTION: next item
    LEADERBOARD --> QUESTION
    REVEAL --> PODIUM: last item or Bingo line
    PODIUM --> ENDED: standings saved
    QUESTION --> PAUSED: everyone disconnected
    PAUSED --> QUESTION: someone returns within 60 s
    PAUSED --> ABORTED: nobody returns
    ENDED --> [*]
    ABORTED --> [*]
```

How it stays correct across many API tasks:

- **Compare-and-set:** each transition is a Lua script that checks `phaseSeq`, so two tasks can't
  advance the same match twice.
- **Timers:** BullMQ delayed jobs in `match-phase`, with job id `${matchId}-${seq}`. A stale timer
  sees a newer `phaseSeq` and does nothing.
- **Host migration:** if the host drops for 15 s, the earliest connected player becomes host.

### One question, end to end

```mermaid
sequenceDiagram
    autonumber
    participant P as Player app
    participant G as Socket gateway
    participant R as Redis
    participant Q as BullMQ (match-phase)
    participant DB as Postgres

    P->>G: connect /game (JWT in auth.token)
    G-->>P: hello
    P->>G: room:join
    G->>R: CAS phase → QUESTION, phaseSeq++
    G->>Q: delayed job matchId-seq (question timer)
    G-->>P: match:question
    P->>G: answer {answerId, value}
    G->>G: checkAnswer + latency (receive time − question start)
    G->>R: store answer (idempotent on answerId)
    alt everyone answered
        G->>R: CAS → LOCKED (early advance)
    else timer fires
        Q->>G: phase job
        G->>R: CAS → LOCKED
    end
    G->>R: CAS → REVEAL
    G->>DB: Match, MatchPlayer, Answer rows
    G-->>P: match:reveal (scores, correct answer)
```

Mode rules change the flow: Showdown is first-correct-wins, buzzer modes lock you out after a wrong
answer, minefield and sudden death eliminate, team mode sums member scores, and Trivia Bingo deals
each player a seeded card and ends at the first full line.

Every socket event and payload is listed in [contracts/events.md](contracts/events.md).

### Audio and video

The API never carries media. It mints LiveKit tokens and mirrors participant state from LiveKit
webhooks. The LiveKit room name is `room:{roomId}`, so the call survives rematches. Spectators can
only listen and watch; public rooms are audio-only; video height follows the user's plan.

## 9. Showdown 1v1

```mermaid
flowchart LR
    A["Player taps Showdown"] --> Q["Redis sorted set<br/>per quiz / category / lang"]
    Q -->|opponent found| M["Live match<br/>mode: showdown"]
    Q -->|no one within 10 s| B["Scripted bot<br/>bot@system.invalid"]
    B --> M
    M --> W["First correct answer<br/>wins each item"]
```

## 10. AI features

All AI is optional. Without keys, or with the `ai_enabled` kill switch off, each call returns a
503 or is skipped, and the rest of the app keeps working. System prompts are cached for 1 hour and
a circuit breaker protects the provider.

| Feature | Model | Where |
|---|---|---|
| Quiz drafting, image → item suggestion | Sonnet | `studio` |
| Answer aliases, crossword clues | Haiku | `studio` |
| Pre-review of a first publish | Sonnet | `pre-review` queue |
| Report triage (suggested verdict) | Haiku | `curation` |
| Referee: player disputes a typed answer | Haiku | `POST /quizzes/:id/disputes` |
| Image moderation on upload | Haiku with vision | `media-process` queue |
| Handwriting recognition | Haiku with vision | `recognition` |
| Host lines in live rooms | templates + Azure TTS | `match` |
| Match recap after the podium | Haiku | `match-recap` queue |
| AI packs ("surprise me") | Haiku + Sonnet | `ai-pack` queue |

### AI pack pipeline

```mermaid
flowchart TB
    REQ["POST /packs/ai"] --> GATE{"Signed in, quota left,<br/>ai_packs flag on,<br/>model available?"}
    GATE -- no --> RULES["Rules-only pack<br/>(no model call)"]
    GATE -- yes --> THEME["Pick theme (Haiku)<br/>from server-built candidates"]
    THEME --> DENY["Denylist: religion, modern politics<br/>and celebrities stay human-made"]
    DENY --> PICK["Choose quizzes from<br/>catalogue + AI shelf"]
    PICK --> GEN["Generate at most one<br/>text-only quiz (Sonnet)"]
    GEN --> CHECK["Schema + semantics check,<br/>dedupe by contentHash"]
    CHECK --> VERIFY["Independent verifier<br/>(Sonnet, temperature 0)"]
    VERIFY -- pass --> STORE["Stored UNLISTED under lamma_ai,<br/>readable only via the pack grant"]
    VERIFY -- fail --> DROP["Pack ships without it"]
    STORE --> READY["Pack READY"]
    DROP --> READY
    RULES --> READY
```

Generated quizzes never appear in discovery, search, Daily Dose, Showdown or curator picks.

## 11. Background jobs and crons

| Queue | Trigger → work |
|---|---|
| `match-phase` | Engine timers, bot answers, host checks, abort checks, auto-rematch |
| `match-recap` | Podium → Haiku recap → `match:recap` event |
| `showdown` | Matchmaking ticks |
| `media-process` | Upload complete → WebP tiers, thumbnails, hash, normalized audio, moderation |
| `pre-review` | Publish → AI review → `LAB` or stays `REVIEW` |
| `ai-pack` | Pack request → theme → picks → generation → verifier |
| `badge-eval` | Plays, matches, publishes → metrics → `badge:unlocked` |
| `push` | Fan-out to device tokens (skipped when the user is online: they get a socket `notify` instead) |
| `ai-draft` | Reserved; Studio drafts run inline today |

Crons take a Postgres advisory lock, so only one task runs each:

| When | Job |
|---|---|
| Hourly at :07 | Reconcile subscriptions with providers |
| Hourly at :20 | AI pack sweep: stuck `PENDING` → `FAILED` (quota refunded), expired `READY` → `EXPIRED` |
| Daily 04:00 | Clean old sign-up attempts |
| Early Monday | Regenerate streak freezes, finalize leagues |

## 12. Data: what lives where

```mermaid
flowchart LR
    subgraph PG["PostgreSQL — the system of record"]
        U["Users, sessions,<br/>subscriptions"]
        C["Quizzes, versions, modes,<br/>media, categories"]
        PL["Plays, matches,<br/>answers, leaderboards"]
        G["XP, streaks, leagues,<br/>badges, packs"]
        O["Flags, reports,<br/>audit log, analytics"]
    end
    subgraph RD["Redis — short-lived, every key has a TTL"]
        M["match:* running matches"]
        PR["presence:{userId} (60 s)"]
        RM["room:{id}:connected"]
        SD["showdown:* queues"]
        TH["throttle:* rate limits"]
        AU["auth:deny:{jti},<br/>auth:revoked:{userId},<br/>auth:phone:* codes"]
        QT["quota:* AI limits"]
        TT["tts:* voice cache"]
        BQ["bull:* job queues"]
    end
```

The only thing in Redis that isn't reproducible from Postgres is a match that is still running.

Schema: [prisma/schema.prisma](prisma/schema.prisma). Leaderboards, analytics and badge metrics use
raw SQL for speed.

## 13. Feature flags

Flags are `FeatureFlag` rows seeded from `prisma/seed-feature-flags.ts`, cached for 30 s, and
edited in the admin console. Seeding never overwrites a flag an admin has toggled.

| Group | Flags |
|---|---|
| Play and social | `rooms`, `video_rooms`, `public_rooms`, `showdown`, `playlists`, `daily_dose`, `leagues`, `badges`, `push`, `guest_play` |
| Creation | `studio`, `mode_builder`, `handwriting_input`, `voice_input`, `audio_prompts`, `video_prompts` |
| AI (fail-closed) | `ai_enabled`, `ai_drafts`, `ai_host`, `ai_pre_review`, `ai_referee`, `ai_packs` |
| Money (fail-closed) | `subscription`, `payment_revenuecat`, `payment_paymob`, `coins_store`, `gifting` |
| Paid sign-in (fail-closed) | `phone_auth` |
| Anti-abuse | `signup_block_disposable`, `signup_ip_velocity`, `signup_captcha`, `signup_pow` |

Two rules:

- `isEnabled(key)`: a **missing** flag counts as on. Used for ordinary features.
- `isExplicitlyEnabled(key)`: a missing flag counts as **off**. Required for anything that costs
  money or calls a paid provider.

Payment webhooks are always accepted; checkout is refused until `subscription` and the matching
`payment_*` flag are on.

## 14. Contracts with the mobile app

```mermaid
flowchart LR
    SRC["NestJS controllers<br/>+ Swagger decorators"] -->|npm run contracts:export| OAS["contracts/openapi.json"]
    SCH["schemas/*.json"] --> PKG
    EV["events.md"] --> PKG
    AM["answer-match.md<br/>+ vectors.json"] --> PKG
    FX["fixtures/<br/>50 golden quizzes"] --> PKG
    OAS --> PKG["contracts/ package<br/>VERSION + CHANGELOG"]
    PKG -->|vendored by tag| FLUTTER["Flutter app"]
    HAND["docs/MOBILE_HANDOFF.md"] --> FLUTTER
    CI["CI: contracts:check"] -.->|fails on drift or<br/>missing version bump| PKG
```

| File | What it is |
|---|---|
| `openapi.json` | Generated. Never edit by hand. |
| `schemas/quiz-document.schema.json` | The quiz authoring document |
| `schemas/mode-rules.schema.json` | A mode's rule set |
| `schemas/room-settings.schema.json` | Room settings |
| `events.md` | Every socket event and payload |
| `answer-match.md` + `vectors.json` | Normalizer spec and shared test vectors |
| `fixtures/` | Five golden quizzes per format |

**Rule:** any change under `contracts/` needs a `contracts/VERSION` bump and a `CHANGELOG.md`
entry. New endpoints also go into `docs/MOBILE_HANDOFF.md`.

## 15. Testing and verification

Run before handing anything over (Postgres and Redis from `docker compose`; no API process needed):

```bash
npx tsc -p tsconfig.build.json --noEmit && npm run lint && npx jest --coverage && npm run contracts:check
npm run test:int && npm run test:e2e
```

| Layer | Where | Runs against | Command |
|---|---|---|---|
| Unit | `src/**/*.spec.ts`, next to the source | hand mocks (`test/kit/mocks.ts`) | `npx jest` (`--coverage` enforces 80% lines, 90% on pure modules) |
| Integration | `test/integration/*.int-spec.ts` | real Postgres and Redis: Lua compare-and-set, throttler storage, advisory locks, raw-SQL leaderboards, badge metrics, league finalize, BullMQ | `npm run test:int` |
| E2E | `test/e2e/*.e2e-spec.ts` | the whole AppModule in-process on a random port, supertest and socket.io-client; mail, AI and Google/Apple sign-in are fakes | `npm run test:e2e` |

- Integration and e2e use their own database `lamma_test` and Redis DB 1, created, migrated and
  seeded by `test/kit/global-setup.ts` (`LAMMA_TEST_DB` and `LAMMA_TEST_REDIS_DB` override them).
- `createTestApp()` (`test/kit/app.ts`) calls the same `configureApp` as `main.ts`, so the tests
  run the production pipeline. `test/kit/actors.ts` gives each client a unique `X-Forwarded-For`,
  so rate limits and the sign-up limit behave as in production without sleeping.
- Every e2e file exports `COVERS` (`'METHOD /path'`); `route-coverage.e2e-spec.ts` fails when a
  served route has no e2e test or a declared route no longer exists.
- `tools/smoke-real-services.ts` calls the real Claude and Azure endpoints and is run by hand with
  keys. `npm run ref:play -- --studio` is the reference client for the mobile app.

**Load test:** `k6 run tools/load/k6-live.js -e ROOMS=10 -e PLAYERS=8` drives rooms of guests
through full matches. A local run on 2026-11-03 (80 virtual users, 10 matches) passed 570/570
checks with p95 answer ack 18 ms and fan-out 1 ms.

## 16. Configuration

Variables are validated at boot (`src/config/env.validation.ts`). Copy `.env.example` to start;
only the database, Redis and JWT keys are required locally.

| Group | Variables | Without them |
|---|---|---|
| Core | `NODE_ENV`, `PORT`, `API_PUBLIC_URL`, `APP_LINK_BASE`, `DATABASE_URL`, `REDIS_URL` | Required |
| JWT | `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY`, `JWT_KEY_ID`, `JWT_EXPIRATION`, `JWT_REFRESH_EXPIRATION`, `OAUTH_ISSUER` | Required (`npm run gen:jwt-keys`) |
| Social sign-in | `GOOGLE_*_CLIENT_ID`, `APPLE_CLIENT_ID`, `APPLE_BUNDLE_ID` | Google/Apple sign-in refused |
| Anti-abuse | `IDENTITY_HASH_PEPPER`, `TURNSTILE_SECRET`, `SIGNUP_POW_*` | Checks off |
| Mail | `RESEND_API_KEY` (wins) or `SMTP_*`, `MAIL_FROM`, `MAIL_FROM_NAME`, `CONTACT_EMAIL` | Mail logged as `[MAIL-DRY]` |
| Phone codes | SMS: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_SMS_FROM`; WhatsApp: `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_OTP_TEMPLATE`, `WHATSAPP_OTP_LANG_*`, `WHATSAPP_GRAPH_VERSION`; `PHONE_CODE_CHANNEL`, `PHONE_AUTH_COUNTRIES`, `PHONE_CODE_*` | Codes logged as `[PHONE-DRY]`; in production phone sign-in answers 503 |
| AI | `ANTHROPIC_API_KEY`, `AI_MODEL_STANDARD`, `AI_MODEL_LIGHT`, `AI_PACK_*` | 503 or skipped |
| Speech | `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION` | No host voice, no voice answers |
| LiveKit | `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_WEBHOOK_SECRET` | Rooms without audio/video |
| Rooms | `ROOM_PLAYER_CEILING` | A room with no player limit seats 100 |
| Media | `MEDIA_DRIVER` (`local` or `s3`), `LOCAL_MEDIA_DIR`, `MEDIA_PUBLIC_URL`, `S3_*` | Local disk |
| Payments | `REVENUECAT_*`, `RC_PRO_*_PRODUCT_ID`, `PAYMOB_*` | Checkout refused |
| Push | `FIREBASE_SERVICE_ACCOUNT_B64` | Push logged, not sent |
| Errors | `SENTRY_DSN` | Sentry off |

Never commit real keys. `.env` is git-ignored.

## 17. Deployment

```mermaid
flowchart LR
    DEV["git push main"] --> DEP["deploy-backend.yml<br/>image → ECR (git SHA tag)"]
    CI["ci.yml, started by hand<br/>lint · tsc · unit + coverage ·<br/>migrations · contracts · build ·<br/>integration · e2e · admin build"]
    DEP --> ECS["ECS Fargate ARM64<br/>rolling update,<br/>circuit breaker"]
    ECS --- ALB["ALB<br/>no stickiness,<br/>long idle timeout"]
    ECS --- RDS[("RDS Postgres")]
    ECS --- EC[("ElastiCache Redis")]
    ECS --- S3B[("S3 media")]
    ECS --- SM["Secrets Manager<br/>lamma/prod"]
    ECS --- LKC["LiveKit Cloud"]
```

**Status:** the production stack is written in `architecto-infra/live/lamma-prod` (OpenTofu,
`tofu validate` clean) but **not applied yet**. The domain, certificate and LiveKit URL are still
placeholders. Adding a secret means adding the key to the JSON secret and to the task definition.

## 18. Repository layout

```
src/            NestJS modules (section 3)
prisma/         schema.prisma, migrations/, seed*.ts (CommonJS via tsconfig.seed.json)
contracts/      VERSION, CHANGELOG, openapi.json, schemas/, events.md, answer-match.md, vectors.json, fixtures/
docs/           TODO.md, ARCHITECTURE.md, MOBILE_HANDOFF.md, GO_LIVE.md
tools/          smoke-real-services.ts, reference-client/, export-contracts.ts, load/k6-live.js
scripts/        gen-jwt-keys.mjs
test/           kit/ (harness, actors, sockets, mocks, fakes), integration/, e2e/, Jest configs
.github/        ci.yml, deploy-backend.yml
```

## 19. Gotchas

- **Use Node 20.20.2.** Older Node breaks jest and eslint.
- **Node 20 resolves `localhost` to IPv6 first.** Point proxies and tools at `127.0.0.1`. The
  Prisma CLI may need `DATABASE_URL` rewritten to `127.0.0.1` in your shell.
- **Sockets:** wait for the `hello` event before `room:join`; the connect ack arrives before auth
  finishes. Only the websocket transport is allowed.
- **BullMQ job ids must not contain `:`.** Use `-`.
- **Manual local runs use up the sign-up limit** (5 per IP per 24 h). Reset with
  `DELETE FROM "SignupAttempt"` locally, or send a different `X-Forwarded-For` per client.
- **Prettier reflows code.** After a scripted edit, re-check with grep; CI fails on lint.
- **Migrations:** for enum changes, `DROP DEFAULT` → `ALTER TYPE … USING` → `SET DEFAULT`. New array
  columns are backfilled, `NOT NULL`, `DEFAULT ARRAY[]`. Seeds are idempotent upserts.
- **Rate limits key by user for signed-in requests, by IP otherwise.** The throttler guard runs
  before the JWT guard, so it verifies the bearer access token itself (signature, issuer, expiry;
  no DB or Redis lookup) and keys by `user:<sub>`; a missing, refresh, expired or invalid token
  keys by `ip:<address>` (IPv6 grouped by /64). A user rotating IPs shares one bucket; users
  behind one NAT do not.

## 20. Further reading

| Doc | Read it for |
|---|---|
| [docs/TODO.md](docs/TODO.md) | What is done and what is open |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | The detailed design behind every section above |
| [docs/MOBILE_HANDOFF.md](docs/MOBILE_HANDOFF.md) | Everything the Flutter app relies on |
| [docs/GO_LIVE.md](docs/GO_LIVE.md) | What production needs before real players arrive |
| [contracts/events.md](contracts/events.md) | Socket events and payloads |
| [contracts/answer-match.md](contracts/answer-match.md) | Answer normalization rules |
| [contracts/CHANGELOG.md](contracts/CHANGELOG.md) | Contract history |
