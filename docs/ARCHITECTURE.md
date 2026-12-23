# Architecture

Backend for Lamma (لمّة), an ad-free, Arabic-first trivia platform: user-created quizzes in
ten formats, user-created modes, solo play, Showdown 1v1, live rooms with audio/video, an AI
host and creator assistant, gamification and flag-off monetization. The Flutter app lives in
another repository and is built from `docs/MOBILE_HANDOFF.md` plus the versioned `contracts/`
package. This document is the map of the backend itself.

## 1. Runtime shape

| Piece | Choice | Notes |
|---|---|---|
| API | NestJS 11, TypeScript 5, Node 20 | One image; `ROLE` is not split yet, every task serves HTTP, sockets and queue workers |
| Database | PostgreSQL 16 via Prisma 5.22 | Schema in `prisma/schema.prisma`, migrations in `prisma/migrations`, idempotent seeds in `prisma/seed*.ts` |
| Cache / live state / queues | Redis 7 via ioredis, BullMQ, `@socket.io/redis-adapter` | Match state, presence, matchmaking, throttling, refresh-token denylist, delayed phase timers |
| Realtime | Socket.IO 4, namespace `/game`, websocket transport only | JWT in the handshake `auth.token`; rooms `room:{roomId}` and `user:{userId}` |
| Audio/video | LiveKit (server SDK: tokens, RoomServiceClient, webhooks) | Media never passes through the API; the backend mints tokens and mirrors participant state |
| AI | Anthropic SDK, Sonnet for drafting and review, Haiku for host lines, recaps, referee, moderation | 1 h cached system prompts; circuit breaker; `ai_enabled` kill switch; every call degrades to 503 or "skipped" when no key |
| Speech | Azure Speech REST (TTS mp3, STT) | Host voice, host-voiced prompts, voice-answer fallback |
| Media | `sharp` + ffmpeg in a BullMQ worker; local-disk or S3 driver (`MEDIA_DRIVER`) | WebP tiers, thumbnails, average hash, loudness-normalized AAC/Opus, AI moderation |
| Push | Firebase Admin (FCM) | Socket first: a user with a presence key gets the `notify` event instead of a push |
| Phone codes | Twilio Programmable Messaging (a text message) or Meta WhatsApp Cloud API (authentication template), plain `fetch` behind `PhoneCodeTransport` | Sign-in codes on the one channel that is set up (WhatsApp when both are, unless `PHONE_CODE_CHANNEL` pins SMS), named `channel` in the API; logged as `[PHONE-DRY]` without keys outside production; off behind the fail-closed `phone_auth` flag; a request with no answer is never repeated, because an accepted message is charged |
| Payments (flag-off) | RevenueCat (store IAP) and Paymob (EGP) providers behind a registry | Webhooks always accepted; checkout refused until the `subscription` + `payment_*` flags are on |

Local development: `docker compose up -d postgres redis livekit` (ports 5434, 6380, 7880), API on
3100, `s3mock` under the optional `s3` profile. Dev users are seeded with `SEED_DEV_USERS=true`.

## 2. Module map (`src/`)

| Area | Modules | What they own |
|---|---|---|
| Platform | `config`, `prisma`, `redis`, `queue`, `common`, `audit`, `feature-flag`, `mail`, `phone-code`, `sentry.ts` | Env validation (Joi), Prisma client + advisory locks for crons, Redis clients, BullMQ queues/workers, guards, pipes, exceptions, throttler storage, audit log, flags + `@RequireFeature` guard, the mail and WhatsApp code senders |
| Identity | `auth`, `subscription` | Email + OTP, Google/Apple token exchange (Apple bound to a single-use challenge; its refresh token kept sealed and revoked when the account is deleted: `AppleAccountService`), phone number + a code by SMS or WhatsApp (`PhoneAuthService` for the flow, `PhoneCodeStore` for the code and its budgets in Redis, `AuthService.phoneLogin` for the account), guest sessions and upgrade, RS256 JWT with refresh rotation and a Redis `jti` denylist, logout (single/everywhere), 13+ gate, anti-abuse (velocity, tombstones, Turnstile, proof of work); plans, capabilities, entitlements, providers, webhooks, reconcile cron |
| Content | `quiz`, `answer-match`, `mode`, `scoring`, `taxonomy`, `media`, `recognition`, `studio`, `curation`, `community`, `discovery`, `playlist` | Quiz document model and validation, answer normalization/matching, mode rules and official modes, pure scoring, categories and maps, upload pipeline, handwriting/voice fallbacks, creator helpers and imports, publishing pipeline and moderation, comments/ratings/favorites, search and feeds, playlists |
| Live | `room`, `match`, `realtime`, `livekit`, `showdown`, `social`, `push` | Rooms and invites, the home list and join requests, the match engine, the socket gateway, LiveKit tokens/controls/webhooks, matchmaking and the bot, friends/presence/invite links and the record between two players, device tokens and fan-out |
| Safety | `moderation` | Warnings, bans (the account and its identities, every session ended at once), the moderator routes for super admins and Architecto admins (`ModeratorGuard`), and the unseen room watch |
| Engagement | `gamification`, `badge`, `daily`, `pack`, `analytics`, `admin` | Streaks, leagues, XP, 138 badge definitions with a metric engine, Daily Dose and missions, AI packs (themed bundles chosen and partly written by the AI behind guardrails), first-party events, the admin API behind the Lamma pages of the Architecto web app |

Everything that is pure (document validation, normalizer, scoring, mode rules, Bingo cards, grid
numbering, alias rules) lives in plain modules with Jest tests and no I/O, so the same logic can be
ported to Dart from the contracts. `content-policy` (the content rules, section 4) is pure too,
apart from the one file that reads the Quran text; it is not ported: the app reads its findings.

## 3. Request path and cross-cutting rules

- Global prefix `/api`, `ValidationPipe` with whitelist + forbidNonWhitelisted, a uniform error
  envelope `{ statusCode, timestamp, path, method, message, code?, error? }` from
  `AllExceptionsFilter`. `code` is the stable discriminator the app switches on.
- Rate limits: `short` 10/s, `medium` 60/10 s, `long` 300/60 s, keyed per user when
  authenticated and per IP otherwise, counters in Redis (`RedisThrottlerStorage`) so they hold
  across tasks. Sensitive routes add their own `@Throttle` (AI helpers, disputes, checks).
- Feature flags are rows in `FeatureFlag` seeded from `prisma/seed-feature-flags.ts`, cached in
  memory and refreshed; `FeatureFlagGuard` + `@RequireFeature('rooms')` on controllers. Money and AI
  flags are fail-closed (`isExplicitlyEnabled`).
- Locale is a cross-cutting request concern: `localeOf(req)` (`src/i18n/request-locale.ts`)
  resolves `user.locale`, then `Accept-Language`, then `ar-EG`; `@ReqLocale()` gives it to
  controllers, the exception filter uses the same function, sockets keep it in
  `client.data.locale`. Everything a player reads goes through `t()` over the typed catalogues in
  `src/i18n/messages` (errors by `code`, push, mail, host, modes, referee, media); database
  content resolves `*Ar`/`*En` with `localizedField`. Locales are `ar-EG`, `ar` (fusha) and
  `en`; `ar-SA` is folded into `ar`.
- Logging is pino JSON; every request carries an id; audit writes are best effort and never fail
  a request.
- Moderation (`src/moderation`). Every ban goes through `ModerationService.ban`, whichever page
  asks (the moderator routes, `PATCH /admin/users/:id`, a report's `ban_user`): it sets the ban
  and writes a keyed hash of each identity the account signs in with to `BannedIdentity`
  (email unless a placeholder, phone, Google and Apple `sub`; no foreign key, so the row
  outlives a deleted account), sets `auth:revoked:{userId}`, leaves every room as `room:leave`
  does, cancels Showdown and the player's join requests, sends `account:suspended` and closes the
  player's sockets through the Redis adapter. A ban is checked before the sign-out mark
  everywhere (JWT strategy, refresh, socket handshake), so the app is told of the ban rather
  than of a sign-out. Every route that makes an account (email, guest upgrade, Google, Apple,
  phone) refuses a banned identity. Super admins (`User.isSuperAdmin`, set only with a token
  Architecto signed) and Architecto admins pass `ModeratorGuard`; an app admin alone does not.
- Swagger builds `contracts/openapi.json` (`npm run contracts:export`); CI fails when the export
  drifts or when a contract file changes without a `contracts/VERSION` bump and changelog entry.

## 4. Content model

- A quiz is a `Quiz` row plus `QuizVersion` rows holding a JSON document validated by
  `contracts/schemas/quiz-document.schema.json` and `validateDocumentSemantics`. Items carry three
  axes: the quiz `format`, the item `prompt` (text, image, audio, host-voiced, emoji, video) and the
  item `input` (typed, mcq, true/false, handwriting, voice, tap region, drag order, drag bucket,
  slider, point on map, emoji). `FORMAT_INPUTS` says which inputs each format may use.
- Publishing freezes the document, precomputes salted SHA-256 answer keys (`computeAnswerKeys`) so
  solo play can match offline, and routes a first publish through AI pre-review (`pre-review`
  queue) into the Lab. Curators and editors promote (`Pick`), reports open a `Report` with an AI
  verdict suggestion, admins moderate. Collaborators share drafts; every version is kept and can be
  restored into the draft.
- Admin pages live in the Architecto web app (`/admin/lamma`). Architecto signs a 15-minute token
  for its admins (`aud: lamma-admin`); `AdminGuard` verifies it against Architecto's JWKS and acts
  through the admin's own Lamma user (`StaffIdentity`, `src/admin/staff/`), so audit rows and
  picks name a real user. That token opens `/api/admin/*` only. Packs the admins make are
  authored by «لمّة» (`src/admin/content/`) and published with the status they choose. The launch
  catalogue's documents are read-only there because the seed republishes its files on every
  start; its questions are found, rewritten and taken out one at a time instead
  (`/admin/questions`): each change is a `CatalogQuestionEdit` row that publishes the quiz's next
  version and that the seed applies over the files, under one advisory lock per slug
  (`src/catalog/catalog-publish.ts`, `src/catalog/question-edits.ts`).
  `POST /admin/questions/transfer` copies or moves questions between Lamma's own packs
  (`admin-question-transfer.service.ts`), all in one transaction. In a catalogue quiz a question
  that came from elsewhere is a row too (`added`, with where it came from): the seed puts it
  after the file's questions, in the order of its id, and its pictures are named by asset id and
  given a media reference of their own in the published document. A pack made as «لمّة» changes
  in its draft, read under a lock on its row, and is published from the editor.
  Any quiz can be marked premium (`PUT /admin/quizzes/:id/premium`, `Quiz.isPremium`; the seed
  never writes the column). A premium pack is listed like any other and played with the
  `premiumPacks` capability: the quiz read answers `locked` with no document, solo plays and
  checks answer `PREMIUM_REQUIRED` (`QuizService.assertPremiumAccess`), and a room plays it when
  its host holds the capability (`MatchEngine.start`). Whatever picks a quiz for the player
  (Daily, random, AI packs, Showdown) leaves premium packs out.
  `GET /admin/content/stats` counts the content from the published versions (catalogue by
  category, topic, level, language, format and answer type; the quizzes outside it by source and
  status), adding up in `src/admin/content/content-stats.ts` (pure). Both it and the question
  search read `CatalogIndex` (`src/admin/content/catalog-index.ts`): each published catalogue
  question's id, place, level, answer type, picture and folded text, about 15 MB per API
  instance, built on the first read (about 0.6 s) and kept per published version; every read
  checks the versions with one small query and re-reads only documents published since, so an
  admin's change or a deploy shows at once on every instance. Only the shown page's questions are
  read from their documents.
- A question bank ("topic") is a catalogue quiz with `Quiz.drawCount` set: its document is a pool
  of text-only multiple-choice questions (`itemCount`), and a play is one round of `drawCount`
  of them. `bank-draw.ts` (pure) deals a round: questions the player was never dealt first, then
  those dealt once, then twice, with a fixed split by level inside that order, easy first; a
  question is dealt to one player at most 3 times, after which the bank is finished for them.
  `QuizBankService` keeps one `QuizBankProgress` row per (player, bank): the `seen` counts and
  the round the player holds. `GET /quizzes/:id` deals that round and returns it again until a
  play is submitted, because the app reads a quiz several times before it plays and names no
  round in the play; `submitPlay` tells the round by content (the one held, else the one before,
  else none), scores it instead of the pool, and counts the whole round as seen under the row
  lock, so a play sent twice counts once. A live match on a bank draws one round with no history
  and stores only that round in its Redis context. The Daily Dose and AI packs never pick a bank
  (their size filter stops at 30 questions, and a bank holds more).
- AI packs (`pack`): a player asks for a surprise pack; the theme is chosen among server-built
  candidates (affinity, exploration, calendar; a denylist keeps religion, modern politics and
  celebrities human-made), quizzes come from the catalogue and the "AI shelf", and at most one
  text-only quiz is generated, schema- and semantics-checked, deduplicated by `contentHash`,
  then reviewed by an independent verifier pass before it is stored `UNLISTED` under the
  `lamma_ai` system user. Such quizzes open only through an `AiPackItem` grant, never reach
  discovery, search, Daily Dose, Showdown or curator picks, and are pulled after three open
  reports or an admin retract. The `ai_packs` flag is fail-closed; guests, exhausted quotas and
  an unavailable model get a rules-only pack with no model call.
- Content rules (`content-policy`, no Nest module: plain functions every writer of content
  calls). Three rules: religion is Islam only, an ayah of the Quran is written with its tashkil,
  Palestine only. `checkContent({ doc, title, description, tags, quranic }, index)` walks every
  string a player can read (`policy-text.ts`) and answers `blocked` (certain: a word from
  `lexicon.ts`, a flag, a map region from `palestine.ts`), `review` (a sign a person must judge,
  and ayah faults), `changes` (ayahs to vowel) and the document with those ayahs vowelled.
  `ayah.ts` recognises a quote by looking its words up in an index of the mushaf
  (`content/quran`, Tanzil Simple Plain: its marks are exactly those `normalize()` strips, so
  item ids and typed answers do not move) after a cue («قال تعالى»), beside a citation, or in a
  quiz filed under religion; a quote that is not the mushaf's wording is reported, never
  vowelled by guesswork. Words inside a recognised ayah are never a hit («بني إسرائيل», 3:93).
  What each caller does with the answer:
  - the catalogue (`catalogProblems`, so the spec and the seed) fails on a certain hit, on an
    ayah not written as the mushaf writes it, and on a sign no reader kept in
    `content/bank/policy-kept.json`; the bank tool drops, vowels and asks readers the same way;
  - a title, a description or tags (live when saved) are refused with 400 `CONTENT_POLICY`;
  - a publish (`QuizService`) refuses anything naming Israel, refuses a god, feast or scripture
    that is not Islam's where no admin reads the quiz first (private packs, an admin's direct
    publish) and otherwise stores it flagged in `reviewNotes.policy`; it writes the vowelled
    document into the frozen version and the next draft. The AI pre-review merges its notes
    into `reviewNotes` and cannot clear that flag (`policyFlags`);
  - the studio's AI helpers drop refused suggestions and refuse a draft topic before any model
    call; the pack generator (`contentRuleProblems`) treats any finding, doubtful ones too, and
    any wording of the Quran as a failed attempt (one retry that names the reason, then no
    generated quiz); a match recap with a certain hit is not shown;
  - every system prompt that writes or reviews text ends with `CONTENT_RULES_PROMPT`.
  Country codes go through `canonicalCountry` (`IL` is stored and shown as `PS`; phone numbers
  of either calling code of the land belong to `PS`). `contracts/content-rules.json` is written
  from these constants for the app. `prisma/tasks/content-policy-audit.ts` reads a database
  that already holds content (dry run unless `--apply`).
- Typed, handwritten and spoken answers all pass through `answer-match/normalize.ts` (NFKC,
  tashkeel, tatweel, hamza, taa marbuta, alef maqsura, digits, articles, Latin diacritics, optional
  fuzzy). The TypeScript implementation and the Dart port share `contracts/vectors.json`.
- Modes are JSON rule sets (`contracts/schemas/mode-rules.schema.json`): timer, order, minefield,
  hints, scoring, wager, team, buzzer, sudden death, bingo, tolerance. Official modes are seeded,
  users author their own in the Mode Builder, and every leaderboard is keyed by (quiz, mode).
- Scoring is `scoring/scoring.ts`: base points × difficulty × speed × streak, with wager and
  closeness variants; `scorePlay` scores a solo play in item order, the engine scores live answers
  item by item with the same function.

## 5. Live engine

```
LOBBY → STARTING → ROUND_INTRO → QUESTION → LOCKED → REVEAL → (LEADERBOARD every 5) → … → PODIUM → ENDED
party: … → last REVEAL → FINALE_VOTE → FINALE_WAGER → QUESTION(itemIdx = itemCount) → LOCKED → REVEAL → PODIUM
aflam: STARTING → [AFLAM_PICK → AFLAM_ACT → AFLAM_RESULT] per turn → PODIUM (no quiz, no question phases)
teams: the common phases; QUESTION ends when both sides have locked
side states: PAUSED (everyone gone ≤ 60 s), ABORTED
```

- The unseen watch: `mod:watch` puts a super admin's socket in `room:{id}` with
  `client.data.watching` set and `client.data.roomId` not, so the socket hears the room but is no
  member (no `RoomMember` row, no `markConnected`, no presence, nothing broadcast), and every
  handler that needs membership refuses it. Its LiveKit token is `hidden`, subscribe-only, under
  a `watch-` identity that the webhook mirror and host mute skip. Anything new that announces
  members or call participants must skip watchers the same way.
- State lives in Redis under `match:{id}` (hash: phase, `phaseSeq`, timestamps, item index),
  `match:{id}:players` (hash of `PlayerState` JSON), per-item answer hashes, buzz winners, ready
  sets, and a 6 h TTL. Postgres gets `Match`, `MatchPlayer` and `Answer` rows at each REVEAL and
  the final standings at PODIUM.
- Phase transitions are a Lua compare-and-set on `phaseSeq`; timers are BullMQ delayed jobs in the
  `match-phase` queue with job id `${matchId}-${seq}`, so any task can fire them and a stale job is
  a no-op. Early advance fires when every active player has answered. Host migration promotes the
  earliest connected player after 15 s; a match with nobody connected aborts after 60 s.
- Answers are idempotent on the client `answerId`, judged server-side with `checkAnswer`, and
  latency is server receive time minus question start (an RTT credit of up to 150 ms comes from
  `room:ping`). Showdown is first-correct-wins (`beaten`), buzzer modes lock after a wrong answer,
  minefield and sudden death eliminate, team mode sums member scores, Trivia Bingo deals a
  seeded card per player and ends the match at the first full line.
- Party mode (`rules.party`): the host keeps a `PlayerState` with role SPECTATOR (host checks and
  presence still work, nothing scores), picks live in `PlayerState.wager` and the spent values in
  `PlayerState.picks` (keyed by item index, so a replayed reveal cannot spend twice). REVEAL and
  LEADERBOARD are ordinary timed phases whose length is `reviewSeconds`; `match:next` simply runs
  `advance()` for the current `phaseSeq`, so the pending timer job turns stale. Finale candidates
  (one per difficulty: the played quiz's undrawn items, else published quizzes of the same
  category, format and language) are chosen at start
  and kept in `match:{id}:finale`; votes and bets are a hash and a set under the same prefix; the
  chosen item and its trimmed document are loaded when FINALE_WAGER begins and the finale QUESTION
  skips ROUND_INTRO so the bets survive the wager reset. A host override swaps the stored answer
  with a Lua compare-and-set on its JSON string (`match-finale.ts` holds the pure helpers) and
  upserts the `Answer` row by its id; the paused phase is remembered so a reconnect resumes the
  finale where it stopped.
- Aflam (`rules.aflam`, `src/match/aflam/`): film charades for two sides over video, a `Match`
  with no quiz (`Match.quizId` null, `quizVersion` 0, an empty stub document in the context).
  `MatchEngine` keeps the lifecycle (start, pause, abort, host migration, podium hooks) and hands
  the Aflam phases to `AflamEngine`, a plain class it constructs with its own `enter`, `emit`
  and `emitTo`. `itemIdx` is the turn number. Each turn is one JSON record in the hash
  `match:{id}:aflam` (`turn:{n}`), changed only by compare-and-set on its raw value, and stamped
  with the `phaseSeq` it was opened from (`epoch`), so racing callers share one record and a
  turn replayed after a pause gets a fresh one. A turn ends by entering AFLAM_RESULT: that
  transition is the claim, so of a typed guess, the actor's tap and the timer only one scores,
  and a host's correction re-enters AFLAM_RESULT through the same door. The point is `+1` on the
  actor's `PlayerState.score`; a side's points are the sum of its players'. The title goes only
  to the side that named it and the actor (`emitTo`, and the snapshot by part) until the result.
  The rules that decide anything are pure (`aflam-rules.ts`, `aflam-turns.ts`: sides, the next
  actor, the win rule, guesses, hints, XP, awards); titles come from `content/aflam/titles.json`
  (checked by a spec against the content rules) and a typed title or guess passes
  `checkContent`. `AflamTurn` rows are written at each result, `MatchPlayer` ranks and XP at the
  podium. While a player acts, `RoomService.silence` records them in `room:{id}:silenced` and
  `CallRoomsService.silence` makes their LiveKit permission camera-only; the token route reads
  the same key. Sides chosen in the lobby live in `room:{id}:teams`. Behind the fail-closed
  `aflam` flag.
- Teams (`rules.team.answer === 'captain'`, `isTeamPlay`, `src/match/team-play/`): two teams
  answer a quiz together. The phases are the common ones; `MatchEngine` calls `TeamPlayEngine`
  (a plain class with injected `emit`, `emitTo`, `lock`) wherever a team does what a player does
  elsewhere: seats at the start, the captain's lock in `answer()`, the reveal, the table for
  the leaderboard, the podium and the snapshot, and the armband when a player drops, leaves
  the app or changes role. Nothing team-related is in `PlayerState` but `team`: a player's
  `score` stays 0 and the totals are the team's, in the hash `match:{id}:teams` (seat order,
  each side's name and captain, and every total its own field, so a score and a change of
  captain never overwrite each other). A member's proposal is the last write in
  `match:{id}:sug:{itemIdx}`; a side's answer is `HSETNX` into `match:{id}:tanswers:{itemIdx}`,
  so the first lock is the answer and a retry is a `dup`. Entering REVEAL settles the item:
  a side with no stored answer is held to its members' most frequent proposal (`pickTeamAnswer`:
  equal payloads grouped, typed text through the normalizer; ties to the captain, then the
  earliest), stored through the same `HSETNX`, so a reveal replayed after a pause scores
  nothing twice. Proposals and a locked payload leave the server with `emitTo` to that side
  only; the room hears only that a side locked. One `Answer` row per side and item is written
  under whoever locked it; `MatchPlayer` gets the team's score, rank, best streak and XP for
  every member. Sides, captains and names are chosen in the lobby (`room:{id}:teams`, shared
  with Aflam, and `room:{id}:team-info`); the decisions are pure (`team-play.ts`: captains,
  the pick, ranks, awards). Voice is not the server's: each client restricts who may subscribe
  to its microphone while QUESTION is open. Behind the fail-closed `team_play` flag.
- The AI host speaks through `host-lines.ts` (templated lines per locale `ar-EG`/`ar`/`en` and
  moment, in the room `lang`) rendered by
  Azure TTS and cached per text; a Haiku recap job runs after the podium when the AI is on.
- Rooms: `Room` and `RoomMember` in Postgres, connected sets and the current match pointer in
  Redis, invite codes with deep links, public lobby (audio-only), spectators, promote/demote
  mid-match, `autoRematch`, offline invite push. LiveKit room name = `room:{roomId}` so the call
  survives rematches; spectators can only subscribe; video height follows the plan. A dropped
  socket keeps its seat, so only `room:leave` empties a room; `RoomSweepService` (every five
  minutes, one task at a time) closes the rooms everyone dropped from: 30 minutes
  (`ROOM_EMPTY_CLOSE_MS`) after `room:{id}:empty-at`, the time the last connected member went,
  and only while no member socket is in the room. A room with no such record (made before it
  was kept, or after Redis lost it) gets one and waits the same time.
- Pinned rooms: `Room.pinnedById` is the owner and `RoomMember.keptAt` marks who keeps the room
  after leaving it (30 at most). Where any other room is closed (the last `room:leave`, the
  sweep, no host left to take over), `RoomService.rest` empties a pinned one instead: seats,
  sides, countdown and call go, the owner is the host again. `settleHost` gives the room to its
  owner when they come in, or to the earliest player there. `callPlayers` pushes `room_call` to
  the keepers who are away, limited by `room:{id}:called` and `room:{id}:called:{userId}`.
- Matchmaking (`showdown`): Redis sorted sets per quiz/category/lang, pair within 10 s or play the
  scripted bot (`bot@system.invalid`).
- The record between two players (`social/head-to-head.service.ts`) is not stored: it is read
  from `MatchPlayer`, joined to itself on the match, over `FINISHED` matches in which both
  have a `finalRank` and neither is a bot. One SQL `CASE` (`OUTCOME`) says how a match went for
  the one asking: the same team is `TOGETHER`; in Teams and Aflam, where every member carries
  the team's rank, the rank decides; anywhere else the players' own points do, and equal points
  are a draw (the standings break that tie by streak and then by seat, which is no result
  between two people). So every match ever finished counts, and nothing is written at the
  podium. `HeadToHead` holds only what a pair agreed: `resetAt`, from which the record counts,
  and a reset one of them asked for. A pair has one row (`pairOf` orders the ids). A reset
  takes both: each player's yes is the same call, the first stores the request and the second
  moves `resetAt`, and every write is an `updateMany` that names the state it expects, so two
  calls at once reset once. A request lapses after 7 days (`RESET_REQUEST_TTL_MS`), read, never
  swept. `MatchPlayer` is indexed by `userId` for these reads.

## 6. Queues, crons and locks

| Queue | Producer → consumer |
|---|---|
| `match-phase` | engine timers, bot answers, host checks, abort checks, auto-rematch, the check on an Aflam actor who dropped off stage (`aflamcheck`) |
| `match-recap` | podium → Haiku recap → `match:recap` event |
| `showdown` | matchmaking ticks |
| `media-process` | upload complete → image/audio processing + moderation |
| `pre-review` | publish → AI pre-review → LAB or stays REVIEW |
| `ai-draft` | reserved (studio drafts run inline today) |
| `ai-pack` | pack request → theme pick (Haiku) → catalogue picks → one generated quiz (Sonnet) → verifier (Sonnet, temp 0) → READY / degraded |
| `badge-eval` | plays, matches, publishes → metrics → `badge:unlocked` |
| `push` | fan-out to device tokens |

Crons use Postgres advisory locks (`CRON_LOCK`) so only one task runs them: subscription
reconcile hourly at :07, streak freeze regeneration and league finalization early Monday,
signup-attempt cleanup daily at 04:00, AI-pack sweep hourly at :20 (stuck PENDING → FAILED with
the quota refunded, READY past `expiresAt` → EXPIRED).

## 7. Redis key families

`match:*` (engine; `match:{id}:aflam` and `match:{id}:aflam:turns` for an Aflam match;
`match:{id}:teams`, `match:{id}:sug:{itemIdx}` and `match:{id}:tanswers:{itemIdx}` for a Teams
match),
`room:{id}:connected` / `room:{id}:match`, `room:{id}:empty-at` (when the last connected
member went, 24 h), `room:{id}:teams` (sides taken for Aflam and
Teams), `room:{id}:team-info` (each side's name and chosen captain, 24 h),
`room:{id}:silenced` (the Aflam actor on stage, for the length of the turn),
`room:{id}:aflam:used` (titles a room played, 24 h), `presence:{userId}` (60 s TTL),
`showdown:*` (queues), `throttle:*` (rate limits), `auth:deny:{jti}` / `auth:revoked:{userId}`
(refresh rotation and logout-everywhere), `auth:phone:{code,fails,lock,cooldown,sent}:{phoneHash}`
and `auth:phone:ip:{ipHash}` (a phone sign-in code as a peppered digest, its wrong attempts and
lock, and the per-number and per-IP send budgets; never the number itself),
`auth:pow:used:{signature}` (a proof-of-work challenge spent on a phone code),
`dispute:{userId}:{day}`, `quota:*` (AI drafts, AI packs per user and the global daily
generation cap, `quota:phone-code:global:{day}` for phone codes), `pack:inflight:{userId}` (one pack build at a time),
`tts:*` (host line audio cache), `push:room-open:*` (once per friend per room). All keys carry a
TTL; nothing in Redis is a system of record except the running match.

## 8. Contracts and verification

- `contracts/`: `VERSION`, `CHANGELOG.md`, `openapi.json`, `schemas/` (quiz document, mode rules,
  room settings), `events.md` (every socket event with payloads), `answer-match.md` +
  `vectors.json`, `fixtures/` (50 golden quizzes, five per format), `content-rules.json` (the
  content rules' constants, written by `contracts:export`).
- Three Jest layers, run locally before a push (CI runs them only when started by hand):
  - **Unit** (`src/**/*.spec.ts`): every service and pure module against hand mocks
    (`test/kit/mocks.ts`); pure modules use the shared fixtures and `vectors.json`. Coverage gate:
    80% lines overall, 90% on the pure modules.
  - **Integration** (`test/integration/`): the parts whose correctness lives in Redis or SQL —
    the `matchTransition` Lua compare-and-set under concurrency, `putAnswer`/`claimBuzz`,
    throttler storage, advisory locks, leaderboards, badge metrics, league finalize, BullMQ
    delayed jobs, and once-only XP awards.
  - **E2E** (`test/e2e/`): the full AppModule in-process with the production pipeline
    (`configureApp`), real Postgres/Redis and fakes for mail, AI and Google/Apple sign-in. One
    file per controller plus socket suites for rooms, matches (every format) and Showdown; all
    50 fixtures are played end to end. `route-coverage.e2e-spec.ts` reads the OpenAPI document
    and the Express router and fails for any route without a test.
  - Integration and e2e use a separate `lamma_test` database and Redis DB 1. The Socket.IO
    adapter channel is scoped per Redis DB, because pub/sub is global across databases.
- `tools/reference-client` plays every fixture under three modes with score parity and is the
  mobile developer's reference; `smoke-real-services.ts` hits the real Claude and Azure endpoints
  and is run by hand with keys; `tools/load/k6-live.js` drives N rooms × M guests through a full
  match over raw Engine.IO frames and asserts p95 fan-out under 300 ms.

## 9. Deployment

`.github/workflows/ci.yml`, started by hand only, runs lint, type-check, migrations on a fresh
Postgres, unit tests with the coverage gate, the contracts check, the build, and the integration
and e2e suites. `deploy-backend.yml` runs on every push to `main` without waiting for it, and mirrors
the Architecto pattern (ECR image tagged with the git SHA, cloned ECS task definition, rolling
update with circuit breaker). Production infrastructure (ECS Fargate behind an ALB with no
stickiness and a long idle timeout, RDS, ElastiCache, LiveKit Cloud, S3 + CloudFront, Secrets
Manager) is still to be codified in the `architecto-infra` Terragrunt repo; see `docs/TODO.md`.

Environment variables are validated at boot (`src/config/env.validation.ts`); everything external
is optional so a local or CI run works without keys: AI, speech, LiveKit, S3, SMTP, Firebase and
payments all degrade to a 503 or a logged no-op.

## 10. Dependency notes

- **Prisma.** The repo pins 5.22 (same line as Architecto, which is where the copied modules
  came from). Upstream now ships 6.19 (stable), 7.10 (stable, requires Node ^20.19 or ^22.12,
  moves to a Rust-free query compiler and ESM-first client generation with `prisma-client`
  generator, and drops `url` from the schema datasource in favour of `prisma.config.ts`) and an
  8.0 release candidate. The upgrade is worth doing before production, in two steps: 5 → 6
  (mostly mechanical: implicit `m-n` join table rename, `fullTextSearch` preview changes,
  `@prisma/client` import path unchanged) and then 6 → 7 once the seed scripts are moved off
  CommonJS (`tsconfig.seed.json`) and `prisma.config.ts` holds the datasource and seed command.
  Raw SQL used for leaderboards, analytics and badge metrics is unaffected. Do it on a branch with
  `npm run db:migrate` against a fresh database plus `npm run test:all`; nothing in the live
  engine touches the ORM.
- **Azure Speech** has no fusha-specific voice; the `ar` locale maps to the `ar-SA` neural voices
  (`src/tts/voices.ts`), which read Modern Standard Arabic cleanly.
- **NestJS 11 / throttler 6** are current. **Socket.IO 4** and **BullMQ** are current. LiveKit
  server SDK tracks the LiveKit Cloud API; pin to the version the Flutter SDK is tested against.
