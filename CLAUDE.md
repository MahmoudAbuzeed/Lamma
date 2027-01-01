# CLAUDE.md — Lamma backend (`lamma-backend`)

Backend-only repo for **Lamma** (لمّة), an ad-free, Arabic-first social trivia platform (Sporcle
parity: ten quiz formats, user-created quizzes and modes, Showdown 1v1, live audio/video rooms
with an AI host, Aflam film charades over video, gamification, flag-off monetization). The Flutter app lives in a separate repo
owned by a teammate and is built only from `docs/MOBILE_HANDOFF.md` + the versioned `contracts/`
package.

Read in this order when starting a session: `docs/TODO.md` (what is done and what is open),
`docs/ARCHITECTURE.md` (how it fits together), `docs/MOBILE_HANDOFF.md` (what the app relies on).
The question-bank growth run (phases of 500 per level) has its state and runbook in
`docs/BANK_RUN.md`.

## Stack

| Layer | Choice |
|---|---|
| Runtime | Node 20 (`nvm use 20.20.2` — the shell default is older and breaks jest/eslint), NestJS 11, TypeScript 5 |
| Data | PostgreSQL 16 via Prisma 5.22 (`prisma/schema.prisma`, migrations, idempotent seeds); raw SQL for leaderboards, analytics, badge metrics |
| Live state | Redis 7: ioredis, BullMQ queues, `@socket.io/redis-adapter`, throttler counters, refresh-token denylist |
| Realtime | Socket.IO 4, namespace `/game`, websocket transport only, JWT in handshake `auth.token` or `Authorization` header |
| Audio/video | LiveKit (tokens, RoomServiceClient, webhooks); dev server in docker compose |
| AI / speech | Anthropic SDK (Sonnet 5.5 standard, Haiku 5.5 light, vision), Azure Speech TTS/STT; everything degrades to 503 / "skipped" without keys |
| Media | `sharp` + ffmpeg in a BullMQ worker; `MEDIA_DRIVER=local` (default locally) or S3 |
| Apple sign-in | Apple's JWKS for the identity token (`jose`); the team's `.p8` key for the token and revoke endpoints, off without it |
| Phone codes | Twilio SMS or Meta WhatsApp Cloud API (authentication template) behind `PhoneCodeTransport`, whichever has its keys; logged without keys, 503 in production |
| Payments | RevenueCat + Paymob providers behind a registry, fail-closed flags |

## Run and verify

```bash
nvm use 20.20.2
docker compose up -d postgres redis livekit      # ports 5434, 6380, 7880; s3mock only under `--profile s3`
cp .env.example .env && npm run gen:jwt-keys >> .env && echo SEED_DEV_USERS=true >> .env
set -a && . ./.env && set +a
npx prisma migrate dev && npm run db:seed        # seeds taxonomy, modes, 138 badges, the launch catalogue, dev users
npx nest start                                   # http://localhost:3100/api, Swagger at /api/docs
```

Dev users (password `Passw0rd!`): `admin@dev.local`, `tester1@dev.local`, `tester2@dev.local`,
`tester3@dev.local`. OTP and reset codes are logged (`[MAIL-DRY]`) when neither `RESEND_API_KEY`
nor `SMTP_HOST` is set, and always for addresses that cannot receive mail (`*.local`, `*.test`, …).
Phone sign-in codes are logged (`[PHONE-DRY] … code=`) when neither the three `TWILIO_*` keys nor
the three `WHATSAPP_*` keys are set; the `phone_auth` flag is seeded off (`PUT /api/admin/feature-flags/phone_auth { "enabled": true }`).

Checks before handing anything over (all green as of 2026-11-03):

```bash
npx tsc -p tsconfig.build.json --noEmit && npm run lint && npx jest --coverage && npm run contracts:check
npm run test:int && npm run test:e2e        # need postgres + redis from docker compose; no API process
```

Tests, three layers (CI runs them only when started by hand, so the checks above are the gate):
- **Unit** `src/**/*.spec.ts` next to the source; hand mocks from `test/kit/mocks.ts`
  (`makePrisma`, `makeRedis`, `makeFlags`, `makeConfig`, `makeQueue`, `makeRealtime`).
  `--coverage` enforces 80% lines overall and 90% on the pure modules (package.json `jest`).
- **Integration** `test/integration/*.int-spec.ts`: Lua compare-and-set, throttler storage,
  advisory locks, raw-SQL leaderboards, badge metrics, league finalize, BullMQ.
- **E2E** `test/e2e/*.e2e-spec.ts`: the full AppModule in-process (`createTestApp` in
  `test/kit/app.ts`, same `configureApp` pipeline as `main.ts`) with supertest and socket.io-client;
  mail, phone codes, AI and Google/Apple verifiers are fakes (`test/kit/fakes/`; a phone code is
  read with `t.phoneCodes.lastCode(phone)`, and `phoneSignIn` in `test/kit/actors.ts` does both calls). Every file exports `COVERS`
  (`'METHOD /path'`), and `route-coverage.e2e-spec.ts` fails when a served route has no test, so
  a new endpoint needs an e2e test in the same change.
- Integration and e2e run against a separate database `lamma_test` and Redis DB 1, created,
  migrated and seeded by `test/kit/global-setup.ts`; `LAMMA_TEST_DB` / `LAMMA_TEST_REDIS_DB`
  pick others for parallel runs. Actors get a unique `X-Forwarded-For`, so throttles and the
  signup limit behave as in production without sleeps.
- The e2e suites run one after another in a single Jest worker that is restarted above 800 MB
  (`workerIdleMemoryLimit` in `test/jest-e2e.json`). In one process every suite's app stays in
  memory (45 to 70 MB each), and the whole run passes the 2 GB heap of the CI runner, so
  `npm run test:e2e` must not get `--runInBand` back; a single file may still be run with it.
- **Nothing runs them on a push.** CI is started by hand only (`gh workflow run CI`), and
  every push to `main` deploys at once (`deploy-backend.yml`), so the checks above run before
  a push. A question-bank commit is checked by the bank run before it commits and by
  `verify-catalog` at the release (the deploy turns red; the API keeps serving the catalogue
  it had). A run started by hand still skips everything when the changes since the last green
  push run are all under `content/` or in `docs/BANK_RUN.md` (the `scope` step in `ci.yml`).

`tools/smoke-real-services.ts` needs real keys in the API's environment and is run by the user.
`npm run ref:play` is the mobile developer's reference client (not run in CI; the e2e suite
covers its checks). Load: `k6 run tools/load/k6-live.js`.
Admin pages: the Lamma section of the Architecto web app (`../architecto/frontend`, `/admin/lamma/*`).
Every Architecto admin is a Lamma admin there: Architecto's `POST /api/admin/lamma/token` signs a
15-minute token (`aud: lamma-admin`) that `AdminGuard` verifies against `ARCHITECTO_JWKS_URL` /
`ARCHITECTO_ISSUER` (`src/admin/staff/`); each such admin acts through its own Lamma user
(`StaffIdentity`, never loginable). Locally: `ARCHITECTO_JWKS_URL=http://localhost:3000/api/auth/jwks`
and `ARCHITECTO_ISSUER` equal to Architecto's `OAUTH_ISSUER`; its Vite dev server proxies
`/lamma-api` to :3100.

Restart pattern used in this repo (foreground `sleep` and `timeout` are not available here):
`pkill -f "nest start"; lsof -ti tcp:3100 | xargs kill -9` → `until ! lsof -ti tcp:3100; do sleep 1; done`
→ start in the background → `until curl -sf localhost:3100/api/health; do sleep 1; done`.

## Layout

```
src/            NestJS modules (see docs/ARCHITECTURE.md §2): auth, subscription, quiz, answer-match,
                mode, scoring, studio, media, recognition, curation, community, discovery, playlist,
                room, match, realtime, livekit, showdown, social, push, gamification, badge, daily,
                analytics, admin, feature-flag, phone-code, queue, redis, prisma, common,
                content-policy (the content rules; plain functions, no Nest module)
prisma/         schema, migrations, seed*.ts (CommonJS via tsconfig.seed.json)
contracts/      VERSION, CHANGELOG, openapi.json, schemas/, events.md, answer-match.md, vectors.json, fixtures/,
                content-rules.json
docs/           TODO.md, ARCHITECTURE.md, MOBILE_HANDOFF.md
test/           kit/ (harness, actors, sockets, mocks, fakes), integration/, e2e/
tools/          smoke-real-services.ts, smoke-mail.ts, smoke-phone-code.ts, reference client, contracts export, load/k6-live.js,
                landing/ and mail/ (preview, asset build)
site/           the landing page's static files and the emails' pictures (site/mail), served at /site/ on the link host (site/README.md)
.github/        ci.yml (by hand: lint, tsc, unit+coverage, migrations, contracts, build, integration, e2e), deploy-backend.yml (every push to main)
```

## Rules that bite

- **Contracts discipline.** Any change to `contracts/openapi.json`, `schemas/*`, `events.md`,
  `answer-match.md`, `vectors.json` or `fixtures/` needs a `contracts/VERSION` bump and a
  `CHANGELOG.md` entry; `npm run contracts:export` regenerates OpenAPI and
  `npm run contracts:check` verifies both. New endpoints also go into `docs/MOBILE_HANDOFF.md`.
- **Content rules.** Three rules hold for the catalogue, for what players publish and for what
  the AI writes (`src/content-policy`, pure; `content/README.md` has them in full): religion is
  Islam only (no other religion, god, mythology or feast as a subject; a church or temple only
  as a place), an ayah of the Quran is written with its tashkil exactly as `content/quran` has it
  (never paraphrased as a quote, never beside invented verse-like choices), and Palestine only
  (Israel is never named, flagged or drawn; `IL` is stored as `PS`). Every new place that takes
  or writes text shown to players calls `checkContent`; every new system prompt ends with
  `CONTENT_RULES_PROMPT`; a country code goes through `canonicalCountry`. `npx jest src/catalog`
  and the seed fail on a certain hit, an unvowelled or misquoted ayah, or a doubtful word no
  reader kept in `content/bank/policy-kept.json` (`npm run content:policy` lists them, `--fix`
  writes tashkil). Never use `normalize()` to look for words (it folds «آلة» and «إله» together)
  and never edit the Quran text. `contracts/content-rules.json` is written by
  `contracts:export`. `npm run db:content-audit` reads a live database (dry run unless `--apply`).
- **Catalogue edits from the admin pages.** Admins rewrite and remove catalogue questions as
  `CatalogQuestionEdit` rows (slug + item id); the seed applies them over content/catalog on
  every start (`chooseSeedEntry`), under the per-slug advisory lock the admin routes take
  (`lockCatalogSlug`). A database can therefore publish a bank that differs from its file: look at
  the rows before reading a seeded document as the file's. A row with `added` is a question that
  came from another pack (`POST /admin/questions/transfer`, between Lamma's own packs only): the
  files have no such id, the seed puts it after the file's questions, and its pictures are named
  by asset id. A pack made as «لمّة» takes a transfer in its draft, read under a lock on its row.
- **Premium packs.** `Quiz.isPremium` (set by `PUT /admin/quizzes/:id/premium`, never by the
  seed) keeps a pack listed for everyone and played with the `premiumPacks` capability. Anything
  new that hands out a quiz's questions or scores an answer calls
  `QuizService.assertPremiumAccess` (a room asks its host's plan, `RoomService.hostHasPremiumPacks`);
  anything new that picks a quiz for a player (as Daily, random, AI packs and Showdown do) adds
  `NOT "isPremium"`; every card select carries `isPremium`.
- **Games shelf.** `src/games/games.ts` is the one list of games: a key, a mode of its own, a flag
  read with `isExplicitlyEnabled`, and the pack tagged `game:<key>` (`game` in its `quiz.json`). A
  game's mode and pack are on no list (`UNLISTED_MODE_SLUGS`, status `UNLISTED`), play only with each
  other (`MODE_NOT_APPLICABLE` otherwise), and the pool never finishes. Anything new that lists or
  picks modes or quizzes must leave them out. Its pictures are kept in git (`inRepo: true`,
  `content/media/<assetId>`), and the seed puts them in the bucket.
- **Games with no quiz.** `BOARD_GAMES` in `mode-rules.ts` names them, `src/boards` holds each game's
  rules and its solo plays, `src/match/board` the room's (`rules.board`, flags in `BOARD_FLAGS`,
  fail-closed). One board is one record (`match:{id}:board`, or `board-play:{id}` alone) and changes
  only through its compare-and-set, so of two taps one is first. What is not found yet never
  leaves the server: the places of a photo's changes, the face of a closed card. They are on no
  list of modes, and `GET /games` names them under `boards`, never under `games`, whose readers
  need a `quizId`. A photo pair is in git twice (`content/media`), its second copy the same as the
  first but for exactly five places (`content/boards/spot-the-difference.json`).
- **Draw and guess** (`src/boards/draw.ts`, `content/boards/draw-words.json` and `doodles.json`). The word
  being drawn goes to its player and to whoever has guessed it, by `emitTo`, and to the room only with
  BOARD_RESULT; a near miss is told to its sender alone. The sheet is a list of ops per turn in Redis
  (`match:{id}:ink:{round}`), kept a few hours so a drawing can still be reported; the report keeps its own
  copy (`Report.evidence`). A word or a doodle is added only after it has been looked at: nothing religious
  but Islam's own, no weapons, nothing that reads as something else.
- **Dares** (`src/dares`, flag `score_dares`, fail-closed): a finished round kept for a day behind
  `/d/<code>`. `DareStore` is what the plays use: `QuizService.submitPlay` and `BoardsService.finish`
  write the answer in the play's own transaction (one a player, the first), and announce it only
  when that row was really written. A late or mistaken `dare` on a play never refuses the play. A
  dare is made only of what everyone with the link may open (`QuizService.mayDare`): never a
  premium or a private pack, and it closes when its quiz stops being that. A new game with no
  quiz needs its deal in `BoardDeal`, or it cannot be dared on.
- **A night of four games** (`src/match/evening`, flag `room_evening`, fail-closed): `evening` is a
  word `room:start` knows, not a mode, and no mode row has it. Its games are ordinary matches;
  the night is one Redis record changed only by compare-and-set, so the timer and the host's
  button start one game. A match engine that ends a match must tell `EveningEngine.finished`, and
  one that returned true must not start a rematch.
- **Extra sets of the games** (`src/games/sets.ts`, flag `game_sets`, fail-closed) are premium content of
  a game that is already there, never a card of their own. One of a game with a pack is a pack too
  (`"set"` in its `quiz.json`, tag `set:<key>`); one of a game with no quiz is the items of
  `content/boards` that name it. Whatever deals a game's own content must leave them out.
- **Occasion kit** (`src/occasion`, flag `occasion_kit`, fail-closed): one purchase is one
  `OccasionKit` row, spent on one private pack. Its pictures are of somebody who never asked to be in
  the app: `MediaAsset.isPrivate` keeps them from every link but the one the room is given
  (`MediaService.linkFor`), a dressed pack can never be published (`OccasionStore`), and they go with
  the pack. Anything new that shows, copies or publishes a pack asks the store first.
- **Decorations** (`src/decor`, flag `coins_store`, fail-closed) are bought with coins that are earned,
  have a shown price, and change how something is drawn and nothing else. A key needs its drawing in
  the app before it is added here.
- **Nightly riddles.** `src/riddles`: a season is a file (`content/riddles/<slug>.json`) in the image,
  played by everyone on the same night, which opens at 19:00 in Cairo (`cairoInstant`, never a fixed
  offset). `RiddleSeason` holds only the real first night, set by an admin before anyone has
  answered; `RiddleAnswer` is one row a night a player. A night is checked as a quiz of one question
  (`riddleDocument`), and its answer leaves only with the result. Its pictures are the catalogue's.
- **Reactions.** `room:react` (`src/room/reactions.ts`) reaches everyone in the room through a limit
  of its own and is stored nowhere; the host's `settings.reactions` and the `reactions` flag both
  have to be on.
- **Feature flags.** `isEnabled(key)` treats a missing flag as on; anything that charges money or
  calls a paid provider uses `isExplicitlyEnabled` (fail-closed). Flags cache for 30 s per task.
- **Payments.** A store event is applied once: by the provider's event id, and a purchase by its
  order too (`ProcessedPaymentEvent`); the claim is given back unless the outcome is `applied`.
  Every event is written to `PaymentEventLog` with its outcome, and an event that names an unknown
  user or product is answered 200 as `skipped:<why>`, never thrown. A store subscription belongs
  to one account: `putStoreSubscription` releases the row that held its id, so a transfer or a
  purchase under a second account moves it. Pass and granted days beside a store subscription
  live in `Subscription.passUntil` (renewals rewrite `currentPeriodEnd`); paid access is
  `EntitlementService.subscriptionEntitlesPaid`, and a pass (`DAYS`) ends on its end. A failed
  renewal is `PAST_DUE` until the store's grace period ends. `subscription/sync` reads RevenueCat
  itself and only ends what the store shows ended. The numeric limits follow the capabilities
  (`numberFor`): a perk opened to the free plan (`LAUNCH_PERKS`, `launchPerks`) moves the number.
  `price` in `plans.config.ts` is EGP and equals the Paymob amount (a spec holds them together).
  A hosted checkout ends on the link host's `/billing/return`, which words the outcome from
  Paymob's signed redirect (`paymobReturn`) and grants nothing: only the webhook does.
- **Emails.** `src/mail/mail-layout.ts` draws every email in the app's look; copy is in
  `src/i18n/messages/mail.ts`. Styles are inline first (Gmail may read no `<style>`), nothing is
  hidden until an animation shows it, and the moving banner is a GIF from `site/mail/` on the link
  host (`npm run mail:assets`, `npm run mail:preview`). Links go only to pages the link host
  serves; a password is reset in the app. A sent email keeps its picture URLs for good.
- **Phone sign-in.** `phone/start` and `phone/verify` are one flow for a new and a known number
  (`PhoneAuthService`); the account side is `AuthService.phoneLogin`. `User.email` stays
  required, so a phone account holds a placeholder (`<uuid>@phone.invalid`): any address under
  `.invalid` is no mailbox (`isPlaceholderEmail`, `realEmail`), the open email routes refuse it
  and the API shows `email: null`. A code goes by SMS (Twilio) or WhatsApp (Meta), whichever
  provider has its three keys (WhatsApp when both, `PHONE_CODE_CHANNEL` pins one), and the API
  names it as `channel`, which the app words its screens from. An SMS text must fit one part
  (`smsParts`, 70 characters in Arabic) and name the sender. Every code is a paid message: the
  flag is fail-closed, nothing about an account is said before the code is proven, each limit is
  reserved before sending and given back only for a refusal the provider confirmed (a request
  with no answer keeps its code and its place in the budgets, and is never retried), and the
  number never appears in a Redis key, an event, an audit row or a production log (`phoneHash`,
  `maskPhone`).
- **Sign in with Apple** (`AppleAccountService`). `apple/challenge` issues a single-use nonce
  (Redis, ten minutes) that the app gives Apple unhashed; `apple/mobile` spends the challenge
  before it looks at the token, and a token signed over a nonce is refused without its
  challenge whatever `apple_challenge_required` says. The sign-in's authorization code is
  traded for Apple's refresh token (`AppleTokenClient`: `APPLE_TEAM_ID`, `APPLE_KEY_ID`,
  `APPLE_PRIVATE_KEY`), kept sealed in `AppleCredential` (`sealSecret`, keyed from
  `IDENTITY_HASH_PEPPER`), and `DELETE auth/account` revokes it before the user row goes. That
  table has no foreign key on purpose: a revocation Apple did not confirm outlives the account
  and the hourly sweep retries it. A failed exchange never fails a sign-in; codes and tokens
  never reach a log. The user is Apple's `sub`, never the email. Apple's endpoints cannot be
  asked whether the key is good (`docs/GO_LIVE.md`).
- **Server events.** `recordServerEvent(prisma, name, userId, props)` writes a `srv.` row to
  `ClientEvent` for what no table keeps (a refused quota, a freeze spent, an AI call and its
  tokens); the client ingest drops that prefix. `GET /admin/analytics/monetization` reads them.
- **Pure logic stays pure.** Document validation, the normalizer, scoring, mode rules, Bingo cards,
  grid numbering and alias rules have no I/O and Jest tests; the Dart port mirrors them, so keep
  the shared vectors and fixtures authoritative.
- **Live engine.** Match state lives in Redis; Postgres is written at REVEAL and PODIUM only.
  Phase transitions are Lua compare-and-set on `phaseSeq`; timers are BullMQ delayed jobs.
  **BullMQ job ids must not contain `:`** (use `-`). Socket clients must wait for the `hello`
  event before `room:join` (the connect ack arrives before auth finishes).
- **Anti-abuse in dev.** New accounts (email, Google, Apple, phone, a guest's upgrade; never
  guest sessions) count toward `MAX_SIGNUPS_PER_IP_24H` per IP per 24 h (20 by default, 5 in the
  test environment); manual local runs burn it (`DELETE FROM "SignupAttempt"` locally, or send
  `X-Forwarded-For` per client as k6 and the e2e kit do). Rate limits: 10/s, 60/10 s, 300/60 s per user when the request carries a
  valid access token (the global guard verifies it itself, since it runs before JWT auth; a
  refresh, expired or bad token counts as anonymous), per IP otherwise, plus per-route
  `@Throttle`. A bare `@SkipThrottle()` skips nothing because the throttlers are named: use
  `@SkipThrottle(SKIP_ALL_THROTTLERS)`.
- **Empty rooms.** A dropped socket keeps its seat (the player may come back), so only
  `room:leave` empties a room. `RoomSweepService` closes a room 30 minutes after the last
  connected member went (`room:{id}:empty-at`, written by `RoomService.markConnected`), and only
  while no member socket is in it. Anything new that marks a member connected or gone goes
  through `markConnected`; `Room.lastActivityAt` moves when a new member joins or a match
  starts or ends, not when a socket drops, so it does not say when a room emptied.
- **Aflam** (`src/match/aflam`, flag `aflam`, fail-closed): a match with no quiz, so
  `Match.quizId` and `match.quiz` may be null wherever a match is read. A turn ends only by
  entering `AFLAM_RESULT` (the `phaseSeq` compare-and-set is what scores once; a host
  correction re-enters it), and a turn's record changes only through `AflamState.casTurn`. The
  title on stage is sent with `emitTo` to the side that named it and the actor, never to the
  room before the result; anything new that carries it must keep that. Typed titles and
  guesses pass `checkContent`; `content/aflam/titles.json` is checked by `aflam-titles.spec.ts`.
- **Teams** (`src/match/team-play`, flag `team_play`, fail-closed; a mode is one when
  `isTeamPlay(rules)`, `team.answer: 'captain'`): the teams score, not the players, so
  `PlayerState.score` stays 0 and anything that ranks or pays reads `TeamPlayEngine.table`. A
  side has one answer per question (`HSETNX`; the captain's lock, else what `settle` picks at
  REVEAL), and one `Answer` row under whoever sent it. A proposal and a locked payload go
  with `emitTo` to that side only until the reveal; anything new that carries one must keep
  that. Sides, captains and names are Redis only (`room:{id}:teams`, shared with Aflam, and
  `room:{id}:team-info`). Team names pass `checkContent`. Private team voice is the app's
  (LiveKit track subscription permissions); the server moves nobody.
- **Moderation** (`src/moderation`). A ban goes only through `ModerationService.ban`: it also
  hashes the account's identities into `BannedIdentity`, ends every token, socket, room seat and
  join request, and sends `account:suspended`. Anywhere that refuses a banned account checks the
  ban before the sign-out mark the ban sets, so the app hears the ban. Anything new that makes an
  account calls `isIdentityBanned`. A super admin (`isSuperAdmin`, set only with an Architecto
  token) may watch a room unseen only while a player's report opens it (`RoomWatchService`: within
  2 hours of the report, 30 minutes from the first watch, never by a report from the team), and
  no admin answer carries a private room's code: the socket has `client.data.watching`, never `roomId`, and the
  LiveKit identity starts with `watch-`. Anything new that announces members, presence or call
  participants must skip both. A private room's code goes only to its members
  (`RoomState.room.code` is null for an outsider).
- **The record between two players** (`src/social/head-to-head.service.ts`) is read from
  `MatchPlayer` of `FINISHED` matches, never stored, so anything new that ends a match must
  leave `finalScore`, `finalRank` and `team` on every ranked player as the podium does, and a
  new mode whose winner is a team's has to be named in the `OUTCOME` SQL (it compares ranks
  for Teams and Aflam, points elsewhere). `HeadToHead` keeps only the pair's reset
  (`pairOf` orders the two ids); a reset needs both players' `POST …/reset`.
- **Socket.IO adapter channels are scoped per Redis DB** (`redis-io.adapter.ts`); pub/sub is
  global across DBs, so without it a test app shutting down disconnects a dev server's sockets.
- **Prettier reflows code**, so after any scripted/exact-string edit re-verify with grep; `npm run lint`
  runs eslint with the prettier rule.
- **Migrations** follow the Architecto rules: enum changes `DROP DEFAULT` → `ALTER TYPE … USING` →
  `SET DEFAULT`; array columns backfilled + `NOT NULL` + `DEFAULT ARRAY[]`; FKs cascade unless a row
  must survive; seeds are idempotent upserts and never overwrite admin-toggled flags.
- **Node 20 resolves `localhost` to IPv6 first**: point proxies and tools at `127.0.0.1`.
- **No secrets in the repo or in this file.** Real provider keys are never read by the assistant;
  the user exports them into the API process when running real-service checks.
- **Commit only when asked.** Remote `origin` is `git@github.com:MahmoudAbuzeed/Lamma.git`
  (SSH; HTTPS git has no credentials in this shell), branch `main`. Never add AI attribution
  anywhere (see the global rules).

## Production (planned, not applied)

Target topology mirrors Architecto: ECS Fargate (ARM64) behind an ALB with no stickiness and a
long idle timeout, RDS Postgres, ElastiCache Redis, S3 media bucket, Secrets Manager `lamma/prod`,
GitHub OIDC deploy role `lamma-backend-deploy`, LiveKit Cloud. The stack is written in
`~/workspace/personal/architecto-infra/live/lamma-prod` (nine new modules, `tofu validate` clean)
with placeholders for the domain, certificate and LiveKit URL; applying it needs the user's
go-ahead. `.github/workflows/deploy-backend.yml` already expects those names. Secrets are injected
by name from the JSON secret; adding a key means adding it to the task definition too.
