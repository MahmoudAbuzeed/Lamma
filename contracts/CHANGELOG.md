# Contracts changelog

Every change to `openapi.json`, `schemas/*.json`, `events.md`, `answer-match.md`
or `fixtures/` must bump `VERSION` (semver) and add an entry here. CI fails otherwise.

## 0.7.1 (2026-11-03)
- Product named **Lamma** (لمّة). `openapi.json` `info.title` is now `Lamma API`; the schema
  `$id`s moved from `https://contracts.trivia/…` to `https://contracts.lamma/…`. No route,
  payload or event changes.

## 0.7.0 (2026-11-03)
- Subscription plumbing (flag-off): `GET /subscription/plans`, `GET /subscription/me`
  (plan, capabilities, limits), `POST /subscription/checkout`, `POST /subscription/cancel`,
  webhooks `POST /subscription/webhook/{revenuecat|paymob}`; admin grant-days and capability
  matrix. `room-settings.maxPlayers` max is now 12 (plan-limited: 8 free, 12 pro).
- Public rooms are audio-only. LiveKit token `policy.maxVideoHeight` follows the plan.
- Auth: `POST /auth/register` requires `ageConfirmed: true`; `google/mobile` and `apple/mobile`
  accept `ageConfirmed`. Refresh tokens are single-use (rotation with a server denylist).
  New `POST /auth/logout {refreshToken?, everywhere?}`.
- Rooms: `room:promote` during a match updates the running match (`match:role_changed`);
  `settings.autoRematch` schedules the next match after the podium (`room:rematch_scheduled`,
  `room:rematch_cancelled`); `POST /rooms/:id/invites {toUserId}` falls back to a push
  notification when the invitee is offline and returns `delivery`.
- Trivia Bingo: solo `GET /quizzes/:id/bingo-card?modeId=` deals a card (`cardSeed`, `size`,
  `cells`); `POST /quizzes/:id/plays` takes `cardSeed` and returns `bingo` (marks, lines,
  `bingoAtItem`, `bonus`); the first full line ends the play. Live: Bingo modes start in rooms,
  `match:bingo_card` / `match:bingo` events, first line ends the match at the next reveal.
  Card size shrinks to what the pool can fill (`BINGO_POOL_TOO_SMALL` below 2x2).
- Studio helpers: `POST /studio/aliases` (rule + AI spelling variants), `POST /studio/grid/slots`
  (crossword numbering), `POST /studio/grid/clues` (AI), `POST /studio/images/:mediaId/suggest`
  (AI vision → answer, aliases, tags, decoys). Quiz drafts: `GET/POST/DELETE
  /studio/quizzes/:id/collaborators[/:userId]`, `GET /studio/quizzes/:id/versions[/:n]`,
  `POST /studio/quizzes/:id/versions/:n/restore`, `GET /studio/quizzes/:id/analytics?days=`.
  Players: `POST /quizzes/:id/disputes { itemId, typed }` (AI referee; an accepted alias is
  added to the live version). Play results now store each answer's `payload`. Uploaded images
  get an AI moderation verdict (`moderation.status` ok | rejected | skipped; rejected assets
  are `REJECTED`).

## 0.6.0 (2026-11-03)
- Media: presign/complete/get/delete, preload manifest on quiz reads, host-voiced prompts.
- Recognition: handwriting and voice fallbacks. Studio: imports (paste, CSV, document,
  photo, voice), AI draft, voices, TTS; AI pre-review (REVIEW status).
- Curation: roles, queue, picks, applications; reports; admin moderation, users, flags,
  review queue, AI usage, audit. Community: comments, ratings, favorites.
- Discovery: search, discover feed, random (`/discover/random`), creator pages, categories,
  maps.
- Live: rooms, invites, matches (REST + socket), LiveKit tokens/controls/webhook, Showdown,
  social (friends, presence, invite links), push devices. `events.md` rewritten as
  implemented.
- Gamification: progress, streak, badges, leagues, daily dose + missions; playlists;
  analytics events + admin summary. Health now reports `sockets`.

## 0.2.0 (2026-11-03)
- Quizzes: browse, public read (sanitized document + hashed answer keys + compatible
  modes + my best), `POST /quizzes/:id/plays`, `POST /quizzes/:id/check`, leaderboards,
  `GET /me/plays`.
- Studio: create draft, read draft with validation problems, save draft, publish
  (trust-level quota), remove.
- Modes: list (official first), get by id or slug, author / update / publish / remove.
- `answer-match.md` + `vectors.json` (50 cases); `fixtures/` with 50 golden quizzes.

## 0.1.0 (2026-11-03)
- Initial: auth endpoints, feature flags, health; `quiz-document`, `mode-rules`
  and `room-settings` schemas; event catalog v0.1 (specification only, not yet
  served).
