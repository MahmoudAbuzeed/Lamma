# Backend TODO (remaining work after the first full implementation, 2026-11-03)

Order is by value and risk. Each item is checked off when implemented and verified locally.

## 1. Payments plumbing (flag-off, from the plan)
- [x] Port provider registry + RevenueCat (store IAP) + Paymob (EGP) providers from Architecto, trimmed
- [x] Plans config (free / pro) + entitlements service (`PlanCapabilityService`) + `GET /subscription/me`
- [x] Webhooks → `Subscription` upsert; all checkout surfaces behind `subscription` + `payment_*` flags
- [x] Launch perks (2026-11-28, contracts 0.19.0): numbers follow capabilities, `launchPerks` on `subscription/me`, `LAUNCH_PERKS` seed, server events (`srv.*`) and `GET /admin/analytics/monetization`
- [x] Before selling (2026-11-28, contracts 0.20.0): one price table in EGP, RevenueCat `BILLING_ISSUE` / `TRANSFER` / refund / auto-renew handling, events applied once by id, `PaymentEventLog`, `subscription/sync`, pass days kept apart from the subscription period (`passUntil`), a per-account payments preview
- [ ] Owed with real keys: a sandbox purchase end to end on a phone (buy a pass, buy Pro, renew, failed renewal, expiry, restore on a second account, refund); the fields RevenueCat really sends for a repeated pass purchase and for a pass refund

## 2. Auth hardening
- [x] Refresh-token rotation with a Redis denylist (`jti`) + `POST /auth/logout` (single token or `everywhere`)
- [x] Age confirmation (13+) on sign-up (`ageConfirmed`, stored as `User.ageConfirmedAt`)
- [x] Redis-backed throttler storage (limits hold across ECS tasks)

## 3. Rooms policy and gaps
- [x] Public rooms are audio-only until moderation tooling matures
- [x] Promoting a spectator mid-match updates the running match (`match:role_changed` / late `match:player_joined`)
- [x] Push notification for a direct room invite when the invitee is offline (`delivery` in the invite response)
- [x] Auto-rematch setting (`settings.autoRematch`; `room:rematch_scheduled` / `room:rematch_cancelled`)
- [x] Rooms with no player limit on Pro (2026-11-19, contracts 0.13.0): `maxPlayers: null` in plan limits and room settings, audio-only, seats stop at `ROOM_PLAYER_CEILING` (default 100)
- [ ] Load-test one room at the ceiling before Pro is sold: `tools/load/k6-live.js` still caps a room at 12 players, so 100 is a chosen number, not a measured one

## 4. Modes not yet live
- [x] Trivia Bingo scoring (solo `GET /quizzes/:id/bingo-card` + `cardSeed`; live `match:bingo_card`/`match:bingo`, first line ends the match)
- [x] Team mode verified live (`test/e2e/socket-match.e2e-spec.ts`)

## 5. Studio and AI helpers from the plan
- [x] Auto-aliases for typed answers (rule-based + AI) — `POST /studio/aliases`
- [x] Crossword clue helper — `POST /studio/grid/slots` (numbering) + `POST /studio/grid/clues` (AI)
- [x] Image → item suggestion (answer, tags, decoys) — `POST /studio/images/:mediaId/suggest`
- [x] AI referee: dispute a typed answer; accepted aliases apply to everyone — `POST /quizzes/:id/disputes`
- [x] Creator analytics: per-item correct rate, popular wrong answers, completion — `GET /studio/quizzes/:id/analytics`
- [x] Collaborators and version history endpoints (`/studio/quizzes/:id/collaborators`, `/versions`, `/versions/:n/restore`)
- [x] AI image moderation in the media pipeline (`moderation.status`, unsafe → `REJECTED`)

## 6. Content
- [x] Badge definitions expanded toward the launch target (140 seeded: categories, formats, habits, creation, live, Gregorian + Hijri dates; new metrics incl. Ramadan/Eid, Cairo-local time of day)
- [x] Question banks (2026-12-02, contracts 0.23.0): `Quiz.drawCount`, `QuizBankProgress`, a round per read of `GET /quizzes/:id`, plays scored per round, at most 3 views of a question per player, `GET /me/bank-progress`, a round per live match, `drawCount` in catalogue files with the `bankProblems` rules
- [x] Topics in party mode by level (2026-12-07, contracts 0.27.0): a match on a bank deals the level the host picks (nearest level when it runs short), skips what the room's players and the room were dealt, counts the round toward every player's 3 views at the podium; banks tagged `party`; picture questions in a bank (records in `media.json`, files in the media bucket via `npm run content:media`); pools past 500; the bank tool's per-level top-up, level calibration, repeat reading, picture track and backups
- [ ] Topics to 500 / 500 / 500 (phase 1, approved, in progress: `docs/BANK_RUN.md` has the state and the runbook): shipped questions re-levelled; general-knowledge and world-landmarks (pilot) at 500/500/500, world-cup and european-football close; every other live topic and the picture track to go; phases 2–10 raise each level by 500, each after approval, and before phase 3 a bank's questions move out of its single document
- [ ] Question banks, still left out: a `drawId` and the list of questions really shown in the play body (a round given up on counts whole), a level filter for solo topic plays, authoring a bank in the studio or the admin pages, an in-process cache of bank documents (each read and play of a bank loads its whole document), and carrying a guest's progress into an existing account they sign into

## 7. Real-service verification
- [ ] AI paths (draft, pre-review, referee, aliases, clues, image suggestion, moderation, handwriting) against real Claude — **needs you**: the assistant is not allowed to read key values. Run:
  `export ANTHROPIC_API_KEY=… AZURE_SPEECH_KEY=… AZURE_SPEECH_REGION=…` (from Architecto `backend/.env`), start the API (`npx nest start`), then `npx ts-node -P tsconfig.seed.json tools/smoke-real-services.ts` (≈ $0.10 of Claude + a few seconds of Azure). For live recaps and host voice, also drive a room match with the keys set (`k6 run tools/load/k6-live.js -e ROOMS=1 -e PLAYERS=2`) and grep the log for `match:recap` / `tts`.
- [ ] Azure TTS/STT paths — covered by the same script (TTS → ffmpeg → STT loop)
- [ ] Firebase push — needs a Firebase project + `FIREBASE_SERVICE_ACCOUNT_B64`; none exists yet

## 8. Ops and docs
- [x] k6 load script for sockets and REST — `tools/load/k6-live.js` (`k6 run tools/load/k6-live.js -e ROOMS=10 -e PLAYERS=8`); local run 2026-11-03: 80 VUs, 10 matches to podium, 570/570 checks, p95 join 15 ms / answer ack 18 ms / fan-out 1 ms, 0 errors
- [x] `docs/ARCHITECTURE.md`; handoff v0.7; contracts 0.7.1 (CHANGELOG + openapi 134 paths)
- [x] Product named Lamma (لمّة): Swagger title, mail sender and templates, admin console, package names, docs; contracts 0.7.1
- [x] Identifiers renamed trivia → lamma (2026-11-03): repo folder `lamma-backend`, compose containers/volumes/Postgres credentials, CI and `deploy-backend.yml` names, infra stack `live/lamma-prod`, JWT kid defaults, temp-dir prefix. The `trivia-bingo` mode slug and the generic noun stay
- [x] Localization (2026-11-03): locales `ar-EG` (default) / `ar` (fusha, replaces `ar-SA`) / `en`; `src/i18n` catalogues; errors localized by `code`; mail (RTL), push, host lines, AI prompts, catalogue fields, plans; `ar-SA` data migration; contracts 0.8.0; `test/e2e/i18n.e2e-spec.ts`
- [x] Prisma upgrade evaluation (5.22 → latest) — see `docs/ARCHITECTURE.md` §10: go 5→6→7 before production; 8 is still an RC; seeds must leave CommonJS first

## 9. Infrastructure as code
- [x] Terragrunt/OpenTofu stack in `architecto-infra` — `live/lamma-prod/` (14 units) + 9 new parameterised modules (`sg-app`, `alb-ws`, `ecs-service-ws`, `iam-task-role`, `elasticache-redis`, `rds-postgres`, `s3-private-bucket`, `dns-alb-records`, `github-deploy-role`); all `tofu validate` clean, HCL formatted, **not applied** (domain/cert/LiveKit placeholders in `env.hcl`; bootstrap order in its README)

## 10. Optional
- [x] ~~Minimal admin web console in `admin/`~~ replaced on 2026-12-02 by the Lamma section of the Architecto web app (`/admin/lamma`): Architecto admins sign in there and act on Lamma through `src/admin/staff/` (contracts 0.22.0). It covers the old console (overview, users, flags, review queue, reports, AI packs, audit) plus every quiz, packs made as «لمّة» in all ten formats, comments, curators, the daily quiz, badges and missions, subscriptions, live rooms and push to every player.
- [x] Catalogue questions in the admin pages (2026-12-13, contracts 0.29.0): `GET /admin/questions` finds any catalogue question by its words (Arabic folded: tashkil, alef forms), quiz, level, edited or removed; `PUT` rewrites one, `DELETE` takes it out, `POST …/restore` undoes either. A change is a `CatalogQuestionEdit` row: the quiz's next version is published at once and the seed applies the rows over content/catalog on every start (an edit the files have since overtaken is set aside, a removal always stays); the Architecto page is `/admin/lamma/questions`
- [x] Content statistics in the admin pages (2026-12-13, contracts 0.30.0): `GET /admin/content/stats` counts the questions players get, in total and by category and subcategory, topic bank and quiz, level, language, format, answer type, pictures and admin changes, and the published quizzes outside the catalogue by source and status; the Architecto page is `/admin/lamma/statistics`
- [x] Faster admin pages (2026-12-13, contracts 0.31.0): question search and content statistics read an in-memory index of the published catalogue (search 290 ms → about 20 ms, statistics 80 → about 30 ms locally; the first read after a start builds it in about 0.6 s); `GET /admin/quizzes?limit=` up to 200, so the Questions page gets every catalogue quiz in one call; CORS preflights are cached 2 h. In Architecto the Lamma token survives a reload (sessionStorage) and the list pages show their last answer at once while they refresh
- [ ] A catalogue version is published per admin change, and a bank's version is a whole copy of its pool (1.6 MB for 3000 questions): old versions no match or bank progress still points at could be pruned
- [ ] Walk the Lamma admin pages end to end against a local Architecto and Lamma, then in production after `ARCHITECTO_JWKS_URL` / `ARCHITECTO_ISSUER` / `CORS_ORIGINS` are deployed (`deploy/box/env.prod`).

## 11. AI packs ("surprise me", 2026-11-03)
- [x] `pack` module: `POST /packs/ai`, `GET /packs/ai/:id`, `GET /packs/ai/mine`, feedback, admin list + retract, console page; `ai_packs` flag (fail-closed, seeded off); `lamma_ai` system author; two migrations (`PlayContext.PACK`, `AiPack`/`AiPackItem`); worker on `ai-pack`; hourly sweep; `test/e2e/packs.e2e-spec.ts` in CI; contracts 0.8.0; handoff v0.8
- [ ] Real-service check of an AI pack (theme pick, generation, verifier) — **needs you**: with `ANTHROPIC_API_KEY` exported, turn `ai_packs` on in the admin pages (`/admin/lamma/flags`), request a pack as a signed-in dev user, confirm a `GENERATED` item appears, is readable only by that user and absent from discover/search/daily; `tools/smoke-real-services.ts` covers it when run with keys
- [ ] Roadmap candidates (see the plan): live host that reacts, group packs for rooms, explanations on every item, shareable recap cards, smarter Showdown bot

## 12. Test suite (2026-11-04)
- [x] Unit (`src/**/*.spec.ts`), integration (`test/integration/`), e2e (`test/e2e/`) layers with a shared kit in `test/kit/`; `npm run test:int`, `test:e2e`, `test:all`; coverage gate 80% lines overall, 90% on the pure modules; all in CI
- [x] Every served route has an e2e test (`route-coverage.e2e-spec.ts` reads OpenAPI and the Express router); socket suites for rooms, every format live, Bingo, teams and Showdown; all 50 fixtures scored end to end
- [x] The 11 CI smokes were ported assertion by assertion into the e2e suite and deleted; `smoke-real-services.ts`, the reference client and k6 stay
- [x] Bugs fixed with failing tests first (contracts 0.8.1): PAUSED matches never aborted; Showdown race loser stuck; mcq/true_false/drag answers without the field scored correct, ORDER_UP gaps accepted; webhook replays re-granted day passes, non-constant-time Paymob HMAC; mission and badge XP paid twice under concurrency; reset code had no lockout, social login ignored bans, access tokens outlived logout-everywhere (REST and socket), unverified accounts could open a socket; `LocalDriver` sibling-directory escape, invites not bound to their addressee and not atomic; client-sent play timing trusted, no throttle on plays; LiveKit audio-only tokens 500; bare `@SkipThrottle()` skipped nothing; AI packs built from the wrong theme; several admin/curation 500s now 404/400; `POST /leagues/preference` unvalidated; push device delete not owner-scoped; Socket.IO adapter channels shared across Redis DBs
- [x] Second pass (contracts 0.8.2, 2026-11-04): rate limits are per user for a verified access token and per IP otherwise; official `wager-party` scores (shared live/solo bet clamp, `min` 100 with a migration that also lifts user-made wager modes off `min: 0`, `wager.min ≥ 1` validated); leaderboard `me.rank`, play `rank` and `entries` agree on ties; `explanation` and PICTURE_BOX picture order no longer leak (the live PICTURE_BOX preload sends the whole set); DTOs for the remaining untyped bodies and enum query params (500 → 400); failed AI drafts refund their quota unit; `coerceDraft` keeps `defaultInput` inside `allowedInputs`; all-`extra` drafts cannot publish (`QUIZ_HAS_NO_ITEMS`); blank comments rejected; favorites and ratings race-safe; `mode_builder` gates edit/publish/delete; `leagues`/`badges`/`daily_dose`/`playlists` flags enforced by the API (admins keep preview); discovery lists quizzes without `publishedAt` last. MAP region labels were reviewed and are not a leak (already public via `GET /maps/:ref`; every small answer space can be matched against `answerKeys`)
- [ ] Decide whether `POST /quizzes/:id/check` should reveal the answer for a wrong attempt (today it always returns `reveal`/`explanation`, documented as practice feedback; combined with 10/s it works as an answer oracle)
- [ ] Studio: give PICTURE_BOX media refs random ids (author-chosen ids like `img40, img41…` still sort in item order)

## 13. Party mode (2026-11-06, contracts 0.9.0)
- [x] Official `party` mode: referee host (match role SPECTATOR, no `MatchPlayer` row), confidence picks 1..N spent once each (`match:wager` + `remaining`), host-paced REVEAL/LEADERBOARD (`match:next`, `reviewSeconds` timeout), host override during REVEAL (`match:override` → `match:answer_corrected`, Lua CAS on the stored answer + `Answer` upsert), finale vote (`match:vote`, `match:finale_vote`, majority with MEDIUM/HARD tie rules) and bet (`0..max(score, N)`), finale item from another published quiz of the same format and language, resume targets for pauses inside the finale, room settings `nextQuizId`/`nextModeId`, `match_starting` push to members who are not connected, solo plays refuse party modes (`MODE_LIVE_ONLY`); unit, integration and e2e (`socket-party.e2e-spec.ts`) coverage
- [ ] Decide whether a party finale should also draw from the main quiz's `extra` items when no other quiz of the same format and language exists (today the finale is skipped)
- [ ] The finale item is only in Redis (`Match.itemOrder` keeps the main order; its `Answer` rows sit at `itemIdx = itemCount`); a durable record would need a column
- [x] After testers played around a table (2026-11-29, contracts 0.21.0): a wrong answer on a main item scores 0 (the finale keeps `±bet`, overrides follow the same rule); table flow `match:wager` after answering moves the answer to another unspent value while QUESTION is open (CAS on the stored answer, `match:peer_answer` again); computed `voice_calls` flag; unnamed guests are `ضيف NNNN` / `Guest NNNN`
- [ ] Run the e2e suites changed for 0.21.0 (`socket-party-table`, `socket-party`, `auth`): written but not run, Docker was not responding

## 14. Going live (2026-11-23)
- [x] Production refuses to start on development values (`API_PUBLIC_URL`, `OAUTH_ISSUER`, `APP_LINK_BASE`, SMTP, `IDENTITY_HASH_PEPPER`, `S3_BUCKET`); S3 works from the ECS task role without static keys; see `docs/GO_LIVE.md`
- [x] The link host is served by the API: `/.well-known/apple-app-site-association`, `/.well-known/assetlinks.json`, and the `/r/<code>` and `/f/<code>` pages (`src/app-link`, `test/e2e/app-link.e2e-spec.ts`)
- [x] CI: the gamification e2e test no longer races the badge worker
- [x] The link host's root is the landing page (2026-12-03): `src/app-link/landing`, static files in `site/` served at `/site/`, store buttons that are placeholders until `APP_STORE_URL` / `PLAY_STORE_URL` are set; `npm run landing:preview` shows it without a database
- [x] Emails redrawn in the app's look (2026-12-03): one layout (`src/mail/mail-layout.ts`) with an animated banner of Nour per email (GIFs in `site/mail/`, `npm run mail:assets`), code tiles, ledge buttons, a dark theme, and copy in Nour's voice; `site/mail/` and `site/fonts/` are served to every origin; the reset, sign-up and admin buttons that led to pages the link host does not serve are gone; `npm run mail:preview` shows every email
- [ ] Look at the new emails in real mail apps after the next deploy (`tools/smoke-mail.ts <to> <locale> all`): Gmail on Android and iOS in both themes, Apple Mail, Outlook
- [ ] Apply the infrastructure and deploy (needs the domain, certificate and secrets; steps in `docs/GO_LIVE.md`)
- [ ] Node 20 → 22 and Prisma 5 → 7 on a branch

## 15. Phone sign-in (2026-12-05, contracts 0.24.0)
- [x] `POST /auth/phone/start` and `/auth/phone/verify`: a 6-digit code over Meta's WhatsApp Cloud API, checked by this server (no Firebase Auth, no SMS); one flow for a new and a known number; `User.phone` (E.164, unique) with a placeholder email under `phone.invalid`; guests carried over in place; code, lock and send budgets in Redis under a hash of the number (Lua, one round trip each); fail-closed `phone_auth` flag, also computed in `GET /feature-flags`; `srv.phone_code_sent` and `signIn.phoneCodesSent`; admin list, detail and search by number; Paymob gets the real number; unit, integration (`phone-code-store.int-spec.ts`) and e2e (`phone-auth.e2e-spec.ts`) coverage
- [x] Fixed on the way: a solved proof-of-work challenge could be replayed past its expiry by moving a digit from `number` onto `salt` (`PowService.verify` now takes both only in the form it issued); the open email routes (`login`, `verify-otp`, `resend-otp`, `forgot-password`, `reset-password`) refuse every placeholder address, the `system.invalid` and `staff.invalid` accounts included
- [x] The code by SMS (2026-12-14, contracts 0.32.0): a Twilio text message beside the WhatsApp template (`src/phone-code/transports/twilio-sms.transport.ts`), because there is no WhatsApp business number yet; the channel is the one provider that is set up (WhatsApp when both are, `PHONE_CODE_CHANNEL` pins one) and the API names it as `channel` in `phone/countries`, `phone/start` and the params of `PHONE_CODE_COOLDOWN` and `PHONE_UNREACHABLE`; each language's text fits one part (`src/phone-code/sms-text.ts`); `deploy/box/env.prod` opens Egypt only with 100 codes a day while codes cost a text
- [ ] Owed with real keys: the Twilio setup in `docs/GO_LIVE.md` (account, Geo permissions, the sender name and its registration with Egypt's operators), then `tools/smoke-phone-code.ts` in each language on each operator, then the flag. Later the Meta setup, which moves the codes to WhatsApp. Both transports have only run against a mocked `fetch`
- [ ] Delivery reports: Twilio's status callback and Meta's webhook are the only way to learn that a text was dropped or a number has no WhatsApp (today both get a 201 and no message), and the base for falling back from one channel to the other
- [ ] Linking: add a phone to an email, Google or Apple account and the reverse, and change a number. Needs merge rules; until then a lost number is a lost account, and a recycled number opens the account that was on it
- [ ] The Architecto admin pages do not show `phone` yet (the API returns it)
- [ ] Paymob with a phone account sends the placeholder email as `billing_data.email`: try it in the sandbox before `payment_paymob` is turned on
- [ ] Autofill on Android: the SMS Retriever hash at the end of the text, and the one-tap WhatsApp template (both need the app's signing hash)

## 16. Content rules (2026-12-06, contracts 0.25.0)
- [x] Three rules in code (`src/content-policy`): religion is Islam only, an ayah of the Quran is written with its tashkil (Tanzil Simple Plain text in `content/quran`), Palestine only. Enforced by the catalogue check and the seed, the bank tool, studio saves and publishes (400 `CONTENT_POLICY`, `policy` on the draft read, `reviewNotes.policy` for the admins), the studio's AI helpers, the pack generator, the match recap, image moderation and every system prompt
- [x] Catalogue cleaned: the Greek mythology bank retired, every question naming or implying Israel, another religion's belief, another god or a feast that is not Islamic removed, about 350 new questions written and checked, every quoted ayah vowelled and three misquotes fixed. Two banks written after it (`topic-euro-copa` 338, `topic-european-clubs` 391). 123 quizzes, 24,511 questions; `npm run content:policy` shows no certain hit, no ayah without tashkil and nothing open; 714 doubtful signs (36 of them a choice that is the Quran's own wording among plain answers) are each kept by a reader in `content/bank/policy-kept.json`
- [x] Database: migration `20261206090000_content_rules` (the retired bank `REMOVED`, badges `coptic-christmas` and `valentine` off, country `IL` → `PS`); 138 badges seeded; `IL` is stored and shown as `PS`, the phone country list has one row for Palestine and reads +972 numbers under it; `PS` on the `world` and `arab-world` maps
- [x] `contracts/content-rules.json` for the app, written by `contracts:export`; section 11.6 of the mobile handoff
- [ ] Production: after the deploy (the migration and the seed run by themselves), `npm run db:content-audit` there as a dry run, then with `--apply` once its report is read. It covers what no file does: players' quizzes, the AI shelf, map drawings in storage
- [ ] The Flutter app's side (section 11.6): fonts that draw the nine marks, maps with one `PS` region and no `IL` path or label, country pickers without the aliased codes, the Quran text's credit
- [ ] The Architecto admin pages do not show `reviewNotes.policy` yet (the API returns it)
- [ ] Not covered by the word lists: comments, usernames, bios, room and playlist titles (reports and moderation cover them; `checkContent` can be called there the same way)

## 17. Aflam (2026-12-14, contracts 0.33.0)
- [x] Official mode `aflam` («أفلام», film charades over video): a match with no quiz (`Match.quizId` nullable, `AflamTurn` rows), sides taken in the lobby (`room:team`, `RoomState.teams`), turns `AFLAM_PICK → AFLAM_ACT → AFLAM_RESULT` in `src/match/aflam/`, the title named by the other side from six suggestions or typed (the server picks after 45 s), kept from everyone but that side and the actor, guessed aloud (the actor confirms) or in writing (the server checks), a host correction during the result, the win at the target after equal turns, the actor's microphone taken in LiveKit for the turn and `policy.stageVideoHeight` for the stage stream, 587 titles in `content/aflam/titles.json`, the fail-closed `aflam` flag (seeded off, computed in `GET /feature-flags`); unit, integration (`aflam-state.int-spec.ts`) and e2e (`socket-aflam.e2e-spec.ts`) coverage
- [ ] Before the flag is turned on: the Live rooms page of the Architecto admin reads `match.quiz.id` and `match.quiz.title` (`LammaLiveRoomsPage.tsx`, type `LiveRoom` in `types/lamma-ops.ts`); an Aflam match has `quiz: null` there, so the page needs a guard (and could show the mode instead)
- [ ] By hand with a real call: two phones, checking that the actor's microphone track really stops during `AFLAM_ACT` and can be published again after it. Checked so far: the local LiveKit server takes the permission `CallRoomsService.silence` sends (a participant on the signal connection alone read back `canPublishSources: [CAMERA]` on stage and no restriction after), and the token minted during a turn is camera-only (e2e)
- [ ] The Flutter app's side (handoff section 8.1): the lobby's two sides, the screens per part, the stage layout with the actor's tile large and wide, the picking side's audio not played to the acting side during `AFLAM_PICK`
- [ ] Left out on purpose: auto-rematch for Aflam, an AI recap, titles edited from the admin pages (the list is a file), server-side audio isolation while a side discusses its pick, names for the sides, more than two sides
- [ ] Titles: 587 to start; grow the list and review the levels once real games show which titles nobody gets

## 18. Teams (2026-12-14, contracts 0.34.0)
- [x] Official mode `teams` («فريقين»): two teams answer a quiz together (`rules.team.answer: 'captain'`, `isTeamPlay`, `src/match/team-play/`). Sides, captains and names in the lobby (`room:team`, `room:teams` shuffle / clear, `room:team_edit`, `RoomState.teamInfo`, stored in Redis beside Aflam's sides, no migration); every member proposes to their own side (`match:suggest` → `match:team_suggestion`), the captain's `match:answer` is the team's one answer (`match:team_locked` to the room, `match:team_answer` to the side), a side that did not lock is held to its most proposed answer at the slowest speed, the question closes when both sides have locked; `perTeam[]` in the reveal, `TeamRow[]` in the table, the team's score, rank, streak and XP for every member, awards from the proposals; the armband moves when the captain drops, leaves the app or stops playing; late players join the smaller side; the fail-closed `team_play` flag (seeded off); unit (`team-play.spec.ts`, `team-play.engine.spec.ts`), integration (`team-play-state.int-spec.ts`) and e2e (`socket-teams.e2e-spec.ts`) coverage
- [ ] Before the flag is turned on: the Flutter app's side (handoff section 8.2): the lobby's two panels and bench, the huddle, the captain's lock, the reveal with `perTeam`, the team table, and each team's microphone private while QUESTION is open (`setTrackSubscriptionPermissions`, done by the app and enforced by LiveKit; the server makes no call for it)
- [ ] By hand with a real call: two phones on each side, checking that the other side's microphone really cannot be subscribed during a question and comes back at LOCKED. Not checked from here: no server code is involved, and the e2e suite has no LiveKit client
- [ ] `Answer` rows: a Teams match writes one row per side and question, under whoever locked it, and no row for a proposal. Nothing but the engine's own awards reads that table today (and a Teams match takes its awards from the proposals in Redis); anything added later that counts answers per player has to know this
- [ ] The Architecto admin pages do not show a match's teams (nothing in Postgres names the sides after the match; `MatchPlayer.team` has each player's side)
- [ ] Left out on purpose: turns with a steal, teams with buzzer, wager or party rules, a host who referees, more than two teams, moving a player during a match, team badges

## Local environment note (2026-11-03, later)
- Docker Desktop had wedged (VM stopped, backend hung): force-killed and relaunched; `postgres`, `redis`, `livekit` are up again. The dev database on 5434 is migrated and seeded (7 migrations incl. `play_context_pack`, `ai_packs`, `locale_ar_sa_to_ar`), the API on 3100 runs the current tree, and every smoke passed against it before the smokes were replaced by the e2e suite (section 12). Prisma CLI needs the host rewritten to `127.0.0.1` in this shell.
- Rate limits key by user for a verified access token and by IP otherwise (`UserThrottlerGuard` verifies the bearer itself because it runs before `JwtAuthGuard`).
