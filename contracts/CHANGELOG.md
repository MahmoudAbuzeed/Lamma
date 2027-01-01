# Contracts changelog

Every change to `openapi.json`, `schemas/*.json`, `events.md`, `answer-match.md`
or `fixtures/` must bump `VERSION` (semver) and add an entry here. CI fails otherwise.

## 0.48.0 (2027-01-01)
Everything paid, switched off: extra sets of the games, a kit for an occasion, decorations for
coins, and the store on Android. An app on 0.47 keeps working: every change is an optional field
or a route it never asks for, and nothing is on until its flag is explicitly `true`.

- **Extra sets.** Every card of `GET /games` carries `sets: [{ key, name, quizId?, itemCount,
  isPremium, solo, room }]` (`[]` while `game_sets` is off). A set with a `quizId` is a pack,
  played like any premium pack. One without is asked for by its key:
  `POST /boards/{game}/plays { set }` and `room:start { set }`, or the new room setting
  `nextGameSet`. Both answer `PREMIUM_REQUIRED` without the plan (in a room: the host's).
- **Pins.** An item's `input.tolerance.km` shortens how far a pin scores in `where-is-it`
  (`reach = min(tolerance.km, rules.tolerance.mapReachKm)`); no item had one before.
- **Occasion kit.** `GET /occasions/mine`, `PUT /occasions/{quizId} { occasion, name, photoId? }`.
  `RoomState.occasion` and `room:settings_changed.occasion` dress the room, for the people in it
  only. Behind `occasion_kit`. New codes `OCCASION_KIT_NEEDED`, `OCCASION_PRIVATE_ONLY`.
- **Decorations.** `GET /decor`, `POST /decor/{key}/buy`, `PUT /decor/wearing`. `RoomState.table`,
  and `frame` and `celebration` on each of `RoomState.players`. Behind `coins_store`. New codes
  `DECOR_NOT_FOUND`, `DECOR_NOT_OWNED`, `NOT_ENOUGH_COINS`.
- **Store.** `store` in `GET /subscription/plans` is `{ ios, android }`, and the answer adds
  `kits: [{ slug, name, nameEn, nameAr, price, store }]` (`[]` while `occasion_kit` is off). The day
  passes are worded as gathering passes; their slugs are the same.
- Admin: `POST /admin/billing/users/{id}/grant-kit`.

## 0.47.0 (2027-01-01)
Beat my score, and a night of four games in a room. An app on 0.46 keeps working: it never asks
for a dare, and a room has a night only when a host's app starts one.

- **Dares.** `POST /dares { playId, kind: 'quiz' | 'board' }` keeps the round the player just
  finished for 24 hours behind `<APP_LINK_BASE>/d/<code>`; `GET /dares/{code}` is whose it is and
  both scores; `GET /dares/{code}/round` is its quiz with the same questions, and
  `POST /dares/{code}/plays` deals its game with no quiz again; `GET /dares` is the week's.
  `POST /quizzes/{id}/plays` takes `dare: code`, and its result, like that of
  `boards/plays/{id}/finish`, says `canDare`. Behind `score_dares`, off unless explicitly `true`.
- Push kinds `dare_beaten`, `dare_kept`, `dare_tied` (`data.code`). The link host claims `/d/*`.
- **A night.** `room:start { roomId, modeId: 'evening' }` plays four short games one after
  another. New: `room:evening` both ways, and `RoomState.evening`. Behind `room_evening`, off
  unless explicitly `true`.
- New codes: `DARE_NOT_FOUND`, `DARE_OVER`, `DARE_OWN`, `DARE_ANSWERED`, `DARE_NOT_POSSIBLE`,
  `EVENING_OFF`, `EVENING_OVER`.

## 0.46.0 (2027-01-01)
Draw and guess, alone and in a room. An app on 0.45 keeps working: it does not know the key, so
it leaves the game off its shelf.

- **Shelf.** `boards` on `GET /games` adds `draw-and-guess`, behind `game_draw_guess` (off unless
  explicitly `true`).
- **In a room.** `rules.board.game` may be `draw-and-guess`. Its `board` has `drawer`, `turns`,
  `letters` and `guessed`, the result adds `word`, and the snapshot adds `lines`.
  `match:board_move` takes `text`, answers `close` or `refused` too, and tells the room `guess`,
  `guessed` and `changed`. New: `match:draw`, `match:draw_turn`, `match:drawn`,
  `match:draw_word` (the word, to those who may know it and nobody else).
- **Alone.** `POST /boards/draw-and-guess/plays` deals ten doodles with the salted keys of their
  names; `move { item, text?, pass?, ms? }` names one.
- **Reports.** `POST /reports` takes `drawing: { matchId, round }` with a `USER` target: the server
  keeps the drawing with the report.

## 0.45.0 (2027-01-01)
Three games with no quiz, alone and in a room. An app on 0.44 keeps working: the shelf names
them in a list it does not read, and a room plays one only when a host's app starts it.

- **Shelf.** `GET /games` adds `boards: [{ key, mode: { id, slug }, solo, room }]`, the games
  that are on and have no pack, in the order to show them: `quick-eye`, `spot-the-difference`,
  `memory-pairs`. Each has a flag of its own (`game_quick_eye`, `game_spot_difference`,
  `game_memory_pairs`), off unless explicitly `true`. Their modes are on no list of modes.
- **Alone.** `POST /boards/{game}/plays` deals a game, `POST /boards/plays/{id}/move` is a tap on
  a photo or a card turned over, `POST /boards/plays/{id}/finish` scores it, `GET /boards/best` is
  the player's best in each.
- **In a room.** `room:start { roomId, modeId, length? }` with no `quizId`; the phases
  `BOARD_PLAY` and `BOARD_RESULT`, each with a `board`; `match:board_move` both ways; the
  snapshot's `board` and `myFreezeMs`. Rules: `rules.board = { game, target, playSeconds,
  resultSeconds }`, for official modes only. New room setting `nextBoardLength`.
- Players with the same points share a `rank` in these games.
- New error codes `BOARD_OFF`, `BOARD_PLAYERS`, `BOARD_PLAY_OVER`.

## 0.44.0 (2027-01-01)
A month of nightly riddles. An app on 0.43 keeps working: it never asks for them.

- **Riddles.** `GET /riddles` → `{ season: null }` while there is none, else the season, its
  nights and where the player stands; `GET /riddles/{night}` is one open night as a document of
  one question; `POST /riddles/{night}/answer { payload, latencyMs? }` is the player's one
  answer and returns the result; `GET /riddles/table?roomId=` is the month's table. Behind the
  flag `ramadan_nights`, off unless explicitly `true`.
- New codes: `RIDDLES_OFF`, `RIDDLE_LOCKED`, `RIDDLE_ANSWER_INVALID`, `RIDDLES_STARTED`.
- Admin: `GET /admin/riddles`, `PUT /admin/riddles/{slug} { firstNight }`.

## 0.43.0 (2027-01-01)
A shelf of games, the first two games on it, and things to throw in a room. An app on 0.42
keeps working: it never asks for the shelf, and every other change is an optional field or an
event it ignores.

- **Games shelf.** `GET /games` (public) → `{ games: [{ key, mode: { id, slug }, quizId,
  roundSize, solo, room }] }`, the games that are on, in the order to show them. A client shows
  the keys it knows and skips the rest. Each game has a flag of its own (`game_where_is_it`,
  `game_hidden_picture`), off unless explicitly `true`; with it off the card, the pack and its
  plays are gone (404 `QUIZ_NOT_FOUND`).
- **A game's pack** is a question bank that is on no list of quizzes, and its mode is on no list
  of modes: `GET /quizzes/{quizId}` names that one mode, and a play or a room start that pairs
  either with anything else is 400 `MODE_NOT_APPLICABLE`. It never finishes (`bank.finished` is
  always false: the pool starts again once it has been seen), and it is not in
  `GET /me/bank-progress`.
- **`where-is-it`** (MAP, `point_map` items over a photo): a pin scores by how near it is.
  `rules.tolerance.mapReachKm`: closeness is 1 within 25 km, then
  `((mapReachKm - km) / (mapReachKm - 25))^2`, and 0 from `mapReachKm` on; `tolerance.km` and
  `mapKm` are not read. Speed and streaks add nothing. The place's name is the `explanation`.
- **`hidden-picture`** (MULTIPLE_CHOICE over a photo): `rules.pictureCover: "tiles"` asks the
  client to cover the picture and lift the tiles evenly over the question's time. The speed
  score does the rest (`minFraction` 0.1).
- Both rules are for official modes: a user-made mode that sets one is 400 `INVALID_MODE`.
- **Reactions.** `room:react { roomId?, kind, toUserId? }` → `{ sent }` and the event
  `room:reaction { userId, toUserId, kind, serverNow }`, with `kind` one of `tomato`, `heart`,
  `laugh`, `zaghrouta`. The host turns them off with `settings.reactions` (default true); the
  flag `reactions` is off unless explicitly `true`. New error code `REACTIONS_OFF`.

## 0.42.0 (2026-12-24)
Speed on every quiz of questions, and Teams for the apps that can play it. No field, route or
event changed: an app on 0.41 keeps working.

- **Speed Run** (`speed-run`) also applies to `CLASSIC` and `PICTURE_BOX`, so every quiz a room
  plays has it. In a room it runs at the seconds the host chose (`itemSeconds` /
  `nextItemSeconds`), as every mode with a clock for each question does; its own 5 seconds are
  for a solo play and for a room whose host chose none. Its `description` says so.
- **Teams.** `GET /modes` still leaves `teams` out, for the apps with no captain's screen. An
  app that has one reads `GET /modes/teams` while `team_play` is on and adds it to the modes a
  room may pick (it applies to every format). Creators' own Teams modes are listed as before.

## 0.41.0 (2026-12-23)
Rooms that stay, one way of answering for a whole game, and a shorter list of modes. An app on
0.40 keeps working: everything here is a new optional field, a new route or a new event, and
the modes left out of the list still play by their id or slug.

- **Pinned rooms.** `RoomState.room.ownerUserId` is the player who pinned the room, null for
  any other room. A pinned room is not closed when everyone leaves, and whoever plays in it
  keeps it (up to 30 players) and joins with `room:join { roomId }`, no code needed.
- `POST /rooms/{id}/pin { title? }` → `RoomState` (its host; sent again by the owner it only
  renames; 409 `PINNED_ROOMS_LIMIT` with `params.max` past 3 rooms), `DELETE /rooms/{id}/pin` →
  `{ closed }` (its owner; the room closes at once when nobody is in it),
  `DELETE /rooms/{id}/pin/mine` → `{ removed: true }` (takes another player's room off my home).
- `PATCH /rooms/{id} { title }` → `{ title }`: a new name, from the owner of a pinned room or
  the host of any other. A room's name (here, in `pin` and in `POST /rooms`) is one line of at
  most 80 characters and goes through the content rules (400 `CONTENT_POLICY`).
- `POST /rooms/{id}/call` → `{ notified, away, nextCallAt }`: a player in a pinned room tells
  the ones who are not that they are waiting. Once in 10 minutes for a room (409
  `ROOM_CALL_COOLDOWN` with `params: { minutes, seconds }`), once in 30 for one player.
- New `notify` / push kind `room_call`, `data: { roomId, roomCode }`.
- New socket event `room:info_changed { title, ownerUserId, serverNow }` when a room is
  renamed, pinned or unpinned.
- `GET /rooms/mine` lists the pinned rooms I keep first, in use or not. Every item carries
  `ownerUserId`, `seated` (I hold a seat in it now) and `connected` (players in it now).
- `POST /rooms/{id}/close` on a pinned room is its owner's (403 `NOT_ROOM_OWNER`).
- **One way of answering.** `answerWay: "choices" | "typing"` on `room:start` and
  `POST /rooms/{id}/start`, `nextAnswerWay` in the room settings, `rules.answerWay` in the
  match. With `typing` a client shows no choices for a question whose choices are words: it
  takes text and sends the choice that text names. Missing means `choices`.
- **Fewer modes to pick from.** `GET /modes` (and `GET /modes?format=`) no longer lists
  `minefield`, `forced-order`, `random-order`, `live-5`, `showdown`, nor `teams`.
  `GET /modes/{idOrSlug}` still returns each and they still play.
- **More time for pictures.** `ROUND_INTRO` waits up to 8 seconds, in place of 3, for an item
  that has a picture, a sound or a video. It still ends as soon as every player has sent
  `match:media_ready`.

## 0.40.0 (2026-12-23)
The record between two players, and its reset when both agree. Everything here is new: an app
on 0.39 is not affected. Section 12.2 of the handoff has the types.

- Two players have a record over every live match both finished as ranked players (a room
  match of any size and mode, Showdown). It is read from the matches already stored, so it
  starts with every match played before this version; nothing is recorded by the app.
- `GET /social/head-to-head/{userId}` → `HeadToHead`: `{ user, record: { played, wins, losses,
  draws, together, lastPlayedAt }, since, resets, reset }`, mine against that player. Zeros for
  two players with no match. 400 `BAD_REQUEST` for my own id, 404 `USER_NOT_FOUND`.
- `GET /social/head-to-head?ids=&limit=` → `{ items: HeadToHead[] }`: everyone I have a record
  with, the latest opponent first (`limit` 1 to 100, 50 when absent; `ids` narrows it to those
  players, at most 100, separated by commas).
- `GET /social/head-to-head/{userId}/games?cursor=` → `{ items: HeadToHeadGame[], nextCursor }`,
  the matches behind the record, newest first, 20 a page. A game carries `outcome`: `WIN`,
  `LOSS`, `DRAW` or `TOGETHER` (same team).
- `POST /social/head-to-head/{userId}/reset` → `{ status, headToHead }`. It is one player's
  yes: `PENDING` after the first (the other player is told and has 7 days), `RESET` once the
  other player sends the same call, and the record counts from that moment. Sent again by the
  one who asked it stays `PENDING` and tells nobody. 409 `HEAD_TO_HEAD_EMPTY` with nothing to
  reset, 403 `USER_BLOCKED` when either blocked the other, 30 an hour.
- `DELETE /social/head-to-head/{userId}/reset` → `{ status: "NONE", headToHead }`: takes back
  my request, or declines the other player's. Nothing waiting is not an error.
- New socket event `social:head_to_head_reset { status, headToHead, serverNow }` to the other
  player: `REQUESTED`, `RESET`, `DECLINED` or `WITHDRAWN`, with `headToHead` as the receiver
  sees the pair.
- New `notify` / push kinds `head_to_head_reset_request` and `head_to_head_reset_done`, both
  with `data: { userId }` (the other player).

## 0.39.2 (2026-12-22)
A room everyone went away from is closed by the server. Until now a room closed only when its
last member sent `room:leave`, so a room whose members all closed the app stayed open, in
`GET /rooms/mine` and on the home list, for good. Nothing changes on the wire.

- A dropped socket still keeps its seat (`room:presence`), and the member comes back with
  `room:join { roomId }` as before. A room nobody has been connected to for 30 minutes is
  closed (looked at every five minutes, so 30 to 35 minutes after the last member went; a
  match still running is ended first by its own pause timer). No member is connected to hear
  `room:closed` then: the room is no longer in `rooms/mine`, `rooms/lobby` or `rooms/public`,
  and `room:join` and `GET /rooms/{id}` answer `ROOM_NOT_FOUND`. A lobby screen that comes
  back from the background must read a refused rejoin with that code as the room having
  closed. Keep sending `room:leave` when a player leaves on purpose: it frees the seat at
  once, and the last one closes the room at once.
- `GET /admin/moderation/rooms` and `GET /admin/rooms` items carry `connected`, how many
  members are connected now, beside `members`, the seats held.

## 0.39.1 (2026-12-22)
A room can be watched only after a player has reported it. An app on 0.39.0 keeps working: its
Watch button answers `ROOM_NOT_REPORTED` for every other room.

- `mod:watch`, `POST /admin/moderation/rooms/{id}/watch` and `GET /admin/moderation/rooms/{id}`
  answer 403 `ROOM_NOT_REPORTED` unless the room has an open report by a player (one by an admin
  or a super admin does not count). A report opens its room if it is watched within 2 hours, for
  30 minutes from the first watch. The panel's watch also needs a super admin
  (`SUPER_ADMIN_REQUIRED`). Both watches answer `until`, and the call seat's token ends then.
- New socket event `mod:watch_ended { roomId, serverNow }` to a watcher when the window or the
  last report closes: the socket has left the room and the call seat is taken back.
- `GET /admin/moderation/rooms` items gain `watch: { reports, until } | null` (null: closed to
  moderators). A private room's `code` is null in every moderator and admin answer.
- `POST /reports` for a `ROOM` answers 404 `ROOM_NOT_FOUND` for an unknown one. Any signed-in
  player may report a room, in it or not. The same player may report it again once their last
  report no longer opens it (it was `duplicate: true` while that one stayed open).

## 0.39.0 (2026-12-22)
The admin lists are paged by number, so the admin pages show page numbers in place of "Load
more". Nothing changes for the app: the four admin routes it calls keep their cursor.

- `GET /admin/moderation/rooms`, `/admin/moderation/banned`, `/admin/moderation/warned` and
  `/admin/review-queue` (the routes the app calls) take `?page=` (from 0) and `?pageSize=`
  (1–200) beside `?cursor=`, which still wins when given, and answer `{ items, total, page,
  pageSize, nextCursor }`: `nextCursor` as before, plus how many rows match.
- The admin pages' other lists are paged by number only: `?page=` and `?pageSize=` in place of
  `?cursor=`, answering `{ items, total, page, pageSize }` (`?cursor=` is now refused with 400
  `VALIDATION`): `GET /admin/users`, `/admin/audit`, `/admin/quizzes` (`?pageSize=` in place of
  `?limit=`), `/admin/comments`, `/admin/rooms`, `/admin/billing/subscriptions`,
  `/admin/curation/applications`, `/admin/curation/reports` and `/admin/ai-packs`.
  `/admin/billing/events` (was a bare array, `?limit=`) and `/admin/push/broadcasts` (was the
  latest 50 as a bare array) answer the same page. Default page sizes: 50 for the audit log,
  curation applications, reports and store events; 30 for the rest.

## 0.38.1 (2026-12-22)
A solo round of a question bank follows the level the player picked. An addition: an app that
does not send the parameter is dealt mixed rounds as before.

- `GET /quizzes/{id}` takes `difficulty` (`EASY | MEDIUM | HARD`; anything else is 400). On a
  question bank the round is dealt for that level, filled from the nearest one when the player
  has no unseen question of it left. An unplayed round of another level is swapped. See
  `difficulty.md`, "Topic rounds alone".

## 0.38.0 (2026-12-17)
Moderation (warnings, bans that end every session, a super admin's unseen room watch) and a
"Rooms" list on home where a private room takes join requests. Additions, except that a ban
now reads as a ban everywhere and a private room's code is no longer handed to outsiders. The
home list and requests stay off until `room_lobby` is turned on (`GET /feature-flags`, seeded
off), so an app on 0.37 sees nothing new there.

- Bans. A banned account is signed out at once: every socket gets `account:suspended
  { reason, serverNow }` and is closed, its rooms, match seats and Showdown queue are left
  (the rooms hear `room:player_left { kicked: true }`), and no token is honoured again.
  `POST /auth/refresh` for a banned account answers 403 `ACCOUNT_SUSPENDED` or
  `ACCOUNT_SUSPENDED_REASON` (`params.reason`), where it answered 401 `UNAUTHORIZED`; so does a
  proven code on `POST /auth/verify-otp`. The socket handshake refuses one with `error { code:
  'ACCOUNT_SUSPENDED' | 'ACCOUNT_SUSPENDED_REASON', message, reason: 'banned', banReason }`
  (it was `UNAUTHORIZED` with `reason: 'user unavailable'`). While the ban stands, a new
  account with the same email, phone number, Google or Apple account is refused with 403
  `ACCOUNT_SUSPENDED` (email sign-up, guest upgrade, Google, Apple, phone).
- Warnings. New `moderation:warning { warning: { id, reason, createdAt }, warningCount,
  serverNow }` to a warned player who is online; offline, a push of kind `moderation_warning`
  whose text does not carry the reason. New routes `GET /me/warnings` → `{ items: [{ id,
  reason, createdAt }], warningCount }` (not yet acknowledged, oldest first) and `POST
  /me/warnings/{id}/ack` → `{ id, acknowledgedAt }` (404 `WARNING_NOT_FOUND`).
- `GET /auth/me` gains `isSuperAdmin: boolean`. A super admin (set only from the admin pages)
  may use the moderator routes under `/admin/moderation/*` with their own session: `GET banned`,
  `GET warned`, `GET users/{id}`, `POST users/{id}/warnings { reason, roomId? }`, `POST
  users/{id}/ban { reason, roomId? }`, `POST users/{id}/unban`, `GET rooms`, `GET rooms/{id}`,
  `POST rooms/{id}/watch`. Anyone else gets 403 `SUPER_ADMIN_REQUIRED`; an admin, a super
  admin, staff and Lamma's own accounts cannot be warned or banned (403
  `MODERATION_PROTECTED`). A reason passes the content rules (400 `CONTENT_POLICY`).
- Unseen watch. New socket events `mod:watch { roomId }` → `{ snapshot: RoomState, match:
  MatchSnapshot | null, livekit: { url, token, roomName, identity } | null }` and `mod:unwatch
  { roomId? }`. The watcher hears the room's events as a spectator does, is never a member,
  and nobody in the room is told; `snapshot.me.role` is `OBSERVER`. The call token is
  listen-only and `hidden`. Every watch is audited. Payloads sent to one side only (team
  proposals, the Aflam title) do not reach a watcher.
- Home list. New route `GET /rooms/lobby?lang=&cursor=` → `{ items: [{ id, code, title, lang,
  visibility, status, settings, createdAt, lastActivityAt, host, members, access }],
  nextCursor }`: open public rooms and listed private rooms, newest activity first, 20 a page,
  without rooms of a banned host or of a host blocked either way. `code` is null for a private
  room. `access` is `OPEN` (public: join directly), `MEMBER`, `REQUEST`, `PENDING`, `APPROVED`
  (join without a code) or `REJECTED` (ten minutes, then `REQUEST` again). 403
  `ROOM_LOBBY_OFF` while the flag is off.
- Join requests. `POST /rooms/{id}/requests` → `{ request: { id, status, createdAt, decidedAt
  } }` (10 a minute; asking again while waiting or approved returns the same request). Refusals:
  404 `ROOM_NOT_FOUND`, 409 `ALREADY_IN_ROOM`, 409 `JOIN_REQUEST_NOT_NEEDED` (a public room),
  403 `ROOM_NOT_LISTED`, 403 `ROOM_UNAVAILABLE` (a block), 403 `JOIN_REQUEST_COOLDOWN`
  (`params.minutes`). `DELETE /rooms/{id}/requests/mine` → `{ cancelled }`. The host: `GET
  /rooms/{id}/requests` → `{ items: JoinRequestView[] }`, `POST
  /rooms/{id}/requests/{requestId}/approve` and `/reject` → `{ request, pending }` (404
  `JOIN_REQUEST_NOT_FOUND` once answered or taken back). New socket events to the host:
  `room:join_request { roomId, request: { id, user, createdAt }, pending, serverNow }` and
  `room:join_request_cancelled { roomId, requestId, pending, serverNow }`; to the player:
  `room:join_request_decided { roomId, requestId, status: 'APPROVED' | 'REJECTED', serverNow
  }`. New push kinds `join_request` (to the host) and `join_request_approved`. An approved
  player joins with `room:join { roomId }` and no code; being kicked turns the approval into a
  refusal, and closing the room expires every request.
- `RoomState`: `room.code` is `null` for a private room read by someone not in it (`GET
  /rooms/{id}`); new `joinRequests: JoinRequestView[]` (`{ id, user: { id, name, username,
  avatarUrl }, createdAt }`, waiting requests oldest first, filled for the host only);
  `me.role` may be `OBSERVER` (an unseen watcher).
- Room settings: new `listed: boolean` (default `true`), whether a private room shows on home
  for join requests; ignored for a public room. `schemas/room-settings.schema.json`.
- `notify` kinds gain `moderation_warning`, `join_request` and `join_request_approved`.

## 0.37.0 (2026-12-17)
What testers asked for after parties on iPhone and Android. Shapes are additions only; two
values change: a new room's code is six digits, and the party finale takes only three bets.

- Room codes: a room created from now on gets six digits (`482913`). Rooms made before keep
  their codes; `GET /rooms/code/:code`, `room:join { code }`, invites and the `/r/<code>` page
  still accept them, in any case.
- Party finale (both flows): `rules.party.finale.bets` (new, default `[0, 10, 20]`) lists the
  only bets `match:wager` accepts during FINALE_WAGER; any other value is `accepted: false`
  (it was `0..max(score, itemCount)`). A player who placed a bet and sends no finale answer
  loses it at REVEAL: the silent row of `match:reveal` carries the bet as `wager` and
  `points: −bet` (it was 0 points, and 0 as `wager` in the referee flow), and the standings
  follow. A mode stored without `bets` reads the default.
- `GET /quizzes`: new query `bank` (`true` only question banks, `false` only quizzes played
  whole). `tag=party&bank=false` lists every starter pack for parties without the topics.
- Catalogue: a party pack may be all picture questions (the finale then draws a picture
  question, preloaded when it opens). Two new party packs: Arabic films from emoji and Arabic
  films from photos.

## 0.36.0 (2026-12-15)
Sign in with Apple is bound to a server challenge, the sign-in's authorization code is traded
for Apple's refresh token, and deleting an Apple account revokes it at Apple. Additions only:
an iOS build on 0.35 or older keeps signing in and deleting as before until an admin turns on
`apple_challenge_required`, which is seeded off (`docs/MOBILE_HANDOFF.md` section 3.2).

- New route `POST /auth/apple/challenge` (no body, no bearer) → 201
  `{ challengeId, nonce, expiresInSeconds }`. The app gives `nonce` to Apple unchanged (no
  hashing); the server compares the identity token's `nonce` claim with it. A challenge is
  single-use and lives ten minutes. 5 per 10 s and 60 per hour.
- `POST /auth/apple/mobile`: new optional fields `challengeId` (UUID) and `authorizationCode`
  (1–2048 characters). New codes: 401 `APPLE_CHALLENGE_INVALID` (unknown, used or expired
  challenge), 400 `APPLE_CHALLENGE_REQUIRED` (a field is missing while the flag is on, or a
  token signed over a nonce came without its challenge); a token whose nonce is not the
  challenge's is 401 `APPLE_TOKEN_INVALID`.
- A returning Apple user is signed in by Apple's `sub` when the identity token names no email
  (it was 401 `APPLE_TOKEN_INVALID`). A new user without one is 400 `SOCIAL_NO_EMAIL`. On
  `google/mobile` and `apple/mobile` the provider's id now wins over the email when the two
  point at different accounts.
- `DELETE /auth/account`: new optional field `appleAuthorizationCode`. New codes, each leaving
  the account in place: 409 `APPLE_CONFIRM_REQUIRED` (an Apple account with no kept token while
  the flag is on), 400 `APPLE_CODE_INVALID`, 503 `APPLE_UNAVAILABLE`.
- `GET /feature-flags` lists a new row, `apple_challenge_required` (`anti_abuse`, off).

## 0.35.0 (2026-12-15)
Premium packs, and catalogue questions copied or moved between packs from the admin pages.
Additions only. No pack is premium until an admin marks one, so an app on 0.34 sees two new
keys to ignore (`isPremium` on cards, `locked` on the quiz read) until then; once a pack is
marked, that app gets `doc: null` for it without the capability, as it already does for a quiz
that was never published.

- Quiz cards gain `isPremium: boolean` everywhere a card is returned (lists, search, discover,
  favorites, playlists, pack items, the Daily quiz, `me/plays`).
- `GET /quizzes/{id}` gains `locked: boolean`. A premium pack read without the `premiumPacks`
  capability, or with no token, answers its card with `locked: true`, `doc`, `answerKeys`,
  `myBest` and `bank` null and `preload` empty; with an expired token it answers 401.
- New capability `premiumPacks` in `subscription/me.capabilities` and the plan catalogue (Pro
  holds it; `PUT /admin/billing/capabilities/free/premiumPacks` opens it to everyone, and it
  then appears in `launchPerks`). Pro's `features` list gains a line.
- New error `PREMIUM_REQUIRED` (403): `POST /quizzes/{id}/plays`, `POST /quizzes/{id}/check`,
  `GET /quizzes/{id}/bingo-card` for a caller without the capability, and `room:start` /
  `POST /rooms/{id}/start` for a host without it. The host's plan opens the pack for the room.
- `GET /quizzes?premium=true|false`.
- A premium pack is never the Daily quiz, a random quiz, part of an AI pack or Showdown's own
  choice; a Showdown `quizId` that is premium answers `SHOWDOWN_QUIZ_UNAVAILABLE`.
- Admin: `PUT /admin/quizzes/{id}/premium { premium }` → `{ id, isPremium }` (409
  `QUIZ_IS_DAILY` for the Daily quiz of today or a coming day); `GET /admin/quizzes?premium=`;
  `isPremium` on admin quiz rows; `PUT /admin/daily/{date}/{lang}` answers 400
  `DAILY_NOT_PREMIUM` for a premium pack.
- Admin: `POST /admin/questions/transfer { toQuizId, mode: 'copy' | 'move', questions:
  [{ quizId, itemId }] (1 to 50), reason?, keep? }` → `{ mode, to, from[], questions:
  [{ from: { quizId, itemId }, itemId }] }`, where `to` and each `from` are `{ quizId, title,
  catalogSlug, publishedVersion, draft }`. Both ends are Lamma's own packs (a catalogue quiz or
  a pack made as «لمّة») of a format whose questions stand alone (CLASSIC, MULTIPLE_CHOICE,
  SLIDESHOW, PICTURE_BOX). A catalogue quiz publishes its next version at once
  (`publishedVersion`); a pack made as «لمّة» changes in its draft (`draft: true`,
  `publishedVersion: null`) and is published from its editor. New codes: `NOT_LAMMA_PACK` (409),
  `QUESTION_SAME_PACK`, `QUESTION_FORMAT_FIXED`, `QUESTION_INPUT_NOT_ALLOWED` (400, `details[]`
  names the questions); `QUESTION_NOT_FOUND` carries the missing ids in `details[]`;
  `INVALID_DOCUMENT` errors start with the title of the pack they are about; `CONTENT_POLICY`
  and `CONTENT_NEEDS_READING` (answered by `keep: true`) as for an edit.
- Admin: `GET /admin/questions?state=added`; a question's `edit` gains `added: boolean` and
  `source: { quizId, itemId } | null`; `DELETE /admin/questions/{quizId}/{itemId}` on an added
  question removes it for good and answers `question: null`.

## 0.34.0 (2026-12-14)
Teams: two teams answer a quiz together. Every member proposes an answer that only teammates
see, the captain locks the team's one answer, and a team that did not lock is held to what
most of its members proposed. Additions only, behind the `team_play` flag, which is seeded
off: until it is turned on the mode is not listed and cannot be started. With the flag off an
app on 0.33 still receives three new keys, each to be ignored: `teamInfo` in `RoomState` and
in `room:teams_changed`, and the `team_play` row of `GET /feature-flags`. `room:teams_changed`
is now also sent when a member who held a side leaves, is kicked or becomes a spectator.

- Mode rules: `team.answer?: 'each' | 'captain'` (`schemas/mode-rules.schema.json`). Missing
  or `each` is the team rule as it was (players answer alone, a team's score is the sum of its
  members'). `captain` is a Teams mode: it needs a per-item timer and cannot be combined with
  wager, buzzer, bingo, sudden death, minefield, party or aflam. A creator may build one only
  while `team_play` is on (`INVALID_MODE` otherwise).
- Official mode `teams` (30 seconds per question, every quiz format). `GET /modes` lists Teams
  modes only while the flag is on; a solo play with one answers 400 `MODE_LIVE_ONLY`.
- `room:start` and `POST /rooms/{id}/start` with a Teams mode: new codes `TEAMS_OFF` (403) and
  `TEAM_EMPTY` (400, a side has no connected player); `MODE_NOT_APPLICABLE` for a match that
  is not a room match. `itemCount` and `itemSeconds` apply as for any mode.
- New client events: `room:teams` (`shuffle` / `clear`, host), `room:team_edit` (a side's name
  and captain; new code `NOT_CAPTAIN` 403, and `CONTENT_POLICY` for a name the content rules
  refuse), `match:suggest`.
- `match:answer` in a Teams match is the captain's lock: new ack status `not_captain`.
- New server events: `match:team_suggestion` and `match:team_answer` (to the players of one
  side only), `match:team_locked`, `match:teams`.
- `room:teams_changed` and `RoomState` gain `teamInfo: [{ team, name, color, captainId }]`.
- In a Teams match `match:started` gains `teams: TeamRow[]`; `match:leaderboard.teams`,
  `match:podium.teams` and the snapshot's `teams` are `TeamRow[]`; `standings[]` carry the
  team's score, rank and streak; `match:reveal` gains `perTeam[]` and its `perPlayer[]` rows
  are the members' proposals with no points; `match:answer_count` counts sides;
  `match:player_joined` and `match:role_changed` carry `team`; the podium's award keys are
  `team_brain`, `unheard`, `sharpshooter`; `match:host_line.mood` may be `team_correct`,
  `team_both`, `team_podium` or `draw`. The snapshot gains `myTeam`, `teamsLocked`,
  `teamSuggestions`, `teamAnswer`, `teamReveal`.
- The call: the server moves nobody. While QUESTION is open each client hides its microphone
  from the players of the other side with LiveKit's track subscription permissions.
- `events.md` has the whole flow under "Teams".

## 0.33.0 (2026-12-14)
Aflam («أفلام», film charades over video): a live mode for two sides that plays no quiz.
Additions only, behind the `aflam` flag, which is seeded off: until it is turned on the mode
is not listed and cannot be started. With the flag off an app on 0.32 still receives four new
keys, each to be ignored: `rules.aflam` (`enabled: false`) in every mode's and match's rules,
`teams: {}` in `RoomState`, `policy.stageVideoHeight` in the call token and the `aflam` row of
`GET /feature-flags`. One error code moves, on a request the app does not send (a quiz mode
started over REST without a `quizId`; see the third point).

- Official mode `aflam`: `rules.aflam = { enabled, targetScore, pickSeconds, actSeconds,
  resultSeconds, hints }` (`schemas/mode-rules.schema.json`), `applicableFormats: []`. A
  player-made mode cannot turn it on. `GET /modes` lists it only while the flag is on.
- `GET /feature-flags` gains the computed key `aflam`: on when the server's switch is on and
  its video calls are configured.
- `room:start` and `POST /rooms/{id}/start` take `{ modeId: 'aflam', targetScore?, actSeconds?,
  difficulty? }` with no `quizId`. `quizId` is therefore optional in the body, and every other
  mode started without one answers 400 `BAD_REQUEST` with `details: ['quizId is required']`
  on both routes (the REST route answered 400 `VALIDATION` before). New codes: `AFLAM_OFF`
  (403), `AFLAM_NEEDS_VIDEO` (400), `AFLAM_TEAMS` (400).
- Room settings gain `nextTargetScore` (3..30 or null) and `nextActSeconds` (30..300 or null)
  (`schemas/room-settings.schema.json`). `RoomState` gains `teams: { userId: 0 | 1 }`.
- New client events: `room:team`, `match:aflam_suggest`, `match:aflam_pick`,
  `match:aflam_guess`, `match:aflam_correct`, `match:aflam_pass`, `match:aflam_override`.
- New server events: `room:teams_changed`, `match:aflam_suggestions`, `match:aflam_secret`,
  `match:aflam_guessed`. New phases `AFLAM_PICK`, `AFLAM_ACT`, `AFLAM_RESULT`; `match:phase`,
  `match:started`, `match:podium` and the snapshot carry an `aflam` object in an Aflam match,
  where `quiz` / `quizId` are null. `match:player_joined` and `match:role_changed` gain `team`
  in an Aflam match.
- While a player acts, their call permission and any call token they request are camera-only.
- `POST /rooms/{id}/livekit/token`: `policy` gains `stageVideoHeight` (720, or the plan's
  height when that is more; 0 without video): what the actor of an Aflam turn may publish at.
- `events.md` has the whole flow under "Aflam".

## 0.32.0 (2026-12-14)
Phone sign-in can send its code by SMS, and production starts that way. The two calls are the
same; `channel` now has two values and is named in more places. Additions only: a client that
knows 0.31 keeps working, but words the code as a WhatsApp message until it reads the field.

- `channel` is `sms` or `whatsapp`: where this server sends a code (a server without provider
  keys answers `sms`, or what its `PHONE_CODE_CHANNEL` names). `POST /auth/phone/start`
  already returned it; its `message` now follows it ("We sent you a code by text message." /
  "We sent you a code on WhatsApp.").
- `GET /auth/phone/countries` gains `channel`, so the phone screen can say where the code will
  go before the player asks for one.
- 429 `PHONE_CODE_COOLDOWN` gains `params.channel` (beside `seconds` and `phone`) and 400
  `PHONE_UNREACHABLE` gains `params.channel`. The text of `PHONE_UNREACHABLE` no longer names
  WhatsApp.
- A text message is one line in the language of `locale`, sender first: «لمّة: كود الدخول
  123456. …» / "Lamma: your sign-in code is 123456. …". Its only six-digit run is the code.
- The label of the `phone_auth` flag reads "Phone sign-in (code by SMS or WhatsApp)".

## 0.31.0 (2026-12-13)
Admin routes only; nothing the app calls changes.

- `GET /admin/quizzes` takes `limit` (1 to 200, 30 when absent): the whole catalogue comes in
  one page (`source=catalog&limit=200`).
- `GET /admin/questions` and `GET /admin/content/stats` answer as before, from an in-memory
  index of the published catalogue (a search took about 300 ms of database time, now a few
  milliseconds). Questions are ordered by quiz title as Arabic sorts it, then by their place.
- CORS preflight answers carry `Access-Control-Max-Age: 7200`.

## 0.30.0 (2026-12-13)
Admin routes only: how much content Lamma holds and how it divides. Nothing the app calls
changes; a client that knows 0.29 keeps working.

- `GET /admin/content/stats` counts what players get (published versions, the admins' changes
  included). `catalog`: `quizzes`, `topics` (question banks), `questions`, `levels` (`EASY`,
  `MEDIUM`, `HARD`; expert content counts as hard), `topicBanks` and `fixedQuizzes` (each
  `quizzes`, `questions`), `pictures` (questions that show one), `edited` and `removed` (by an
  admin); `byLanguage`, `byFormat` and `byAnswerType` (`input.kind`), largest first;
  `byCategory`, every category in its order with its `subcategories` (each `quizzes`, `topics`,
  `questions`, `levels`; a last row with a null id for quizzes filed under none); `byQuiz`, each
  catalogue quiz with `slug`, `lang`, `format`, `status`, `topic`, `drawCount`, `categoryId`,
  `subcategoryId`, `questions`, `levels`, `pictures`, `edited`, `removed` and `plays`, most
  questions first. `outsideCatalog`: the published quizzes outside it (`quizzes`, `questions`,
  `aiMade`, `bySource` house / ai / players, `byStatus`).

## 0.29.0 (2026-12-13)
Admin routes only: catalogue questions are found, rewritten and taken out from the admin pages.
Nothing the app calls changes; a client that knows 0.28 keeps working.

- `GET /admin/questions`: catalogue questions (content/catalog) by their words (`q`: the
  question, its choices, answer or explanation, or a question id; tashkil, tatweel and the forms
  of alef, yaa and taa marbuta are ignored), by quiz (`quizId`) and level (`difficulty`), 30 a
  page (`page` from 0). `state=edited` lists the ones an admin rewrote, `state=removed` the ones
  taken out. Each row: `quizId`, `quizTitle`, `slug`, `format`, `bank`, `index`, `item` (as
  players get it), `pictures` (`id`, `assetId`, `url`) and `edit` (`removed`, `reason`,
  `policyKept`, `original`, `editedAt`, `editedBy`, `setAside`) or null; with `total`, `page`
  and `pageSize`.
- `PUT /admin/questions/:quizId/:itemId` `{ item, reason?, keep? }` rewrites a question and
  `DELETE /admin/questions/:quizId/:itemId` `{ reason? }` takes it out; each publishes the quiz's
  next version at once, and the seed applies the change over the files on every start.
  `POST /admin/questions/:quizId/:itemId/restore` gives the question back as the files have it.
  Each answers `{ question, publishedVersion }` (null when nothing was published).
- A question keeps its id and its pictures (`400 QUESTION_PICTURES_FIXED`). What would stop the
  quiz from seeding refuses the change: `400 INVALID_DOCUMENT` with the problems in `errors` (two
  questions alike, a bank left with fewer than 31 questions or too few of a level), `400
  CONTENT_POLICY` for what the content rules refuse, and `400 CONTENT_NEEDS_READING` for a sign
  a reader must judge, which `keep: true` lets stand. A quiz outside the catalogue is `409
  NOT_CATALOG_QUIZ`; an id not in its files is `404 QUESTION_NOT_FOUND`.

## 0.28.0 (2026-12-09)
A block reaches rooms. A client that knows 0.27 keeps working: it meets one new error code and
never calls the new route.

- Joining a room (`room:join`, `POST /rooms/:id/join`) is refused with 403 `ROOM_UNAVAILABLE`
  when the joiner and anyone already in the room have blocked one another, in either direction.
  The code does not say who blocked whom. A member already in the room is never turned away, and
  a block made in a room removes nobody from it (the host still kicks).
- New route: `GET /social/blocked`, the people I blocked, newest first, as a bare array of users
  (`id`, `name`, `username`, `avatarUrl`, `country`, `xp`), for an unblock screen. Unblocking is
  `DELETE /social/block/:userId`, as before.
- `POST /social/block/:userId` with my own id is 400 `BAD_REQUEST`.

## 0.27.0 (2026-12-08)
Topics in party mode, by level. No route, event or schema changes shape: a client that knows 0.26
keeps working, and a room that names no level plays the mixed round it played before.

- A match on a question bank (a topic, `drawCount` set) deals its round **at the level the host
  chose**: `room:start.difficulty` (or `settings.nextDifficulty`) `EASY`, `MEDIUM` or `HARD`, or
  the level `RANDOM` resolved to, puts only questions of that level in the round, easy items first
  as before. When the level runs out of questions nobody in the room has been dealt, the round is
  filled from the nearest level (`HARD` from `MEDIUM`, then `EASY`; `EASY` from `MEDIUM`, then
  `HARD`; `MEDIUM` from `EASY`, then `HARD`) before any question returns. Every item still carries
  its own `difficulty`. A start with no level, and Showdown, deal the mixed round (4 easy,
  4 medium, 2 hard of 10). The level still scales timers and points (`contracts/difficulty.md`).
- A match on a bank skips what its players were dealt: every player's views of the bank count
  (guests are players with an account too), and so do the questions this room was dealt in the
  last 24 hours, so neither a rematch nor a match stopped before its podium repeats them. A live
  match never finds a bank finished: when everything was seen, the least-seen questions come
  back.
- **Live matches count toward the 3 views.** At the podium, the questions a bank match asked
  (the finale item too when it came from the same bank) are added to every player's views, the
  host's included (a referee sees the questions too); bots are left out: `GET /me/bank-progress` and the next solo round show them. The round
  a player holds for solo play is left as it was.
- Topics are offered to parties: every bank carries the tag `party` beside `topic`, so
  `GET /quizzes?tag=party` lists them with the hand-made starter packs. `tag=topic` still lists
  the banks and nothing else.
- A topic's question may show a picture: `prompt.kind: "image"` with `prompt.mediaId` and
  `prompt.text` (the question), and four text options, exactly like a picture question of an
  ordinary quiz. A round's `doc.media` and a match's `preload` hold only the pictures of that
  round's questions. At most 15% of each level of a topic are picture questions.
- A topic's pool may hold more than 500 questions (it never reaches the app: a round is at most
  20). Its `itemCount` is the pool size, as before.

## 0.26.0 (2026-12-07)
The host can stop a running game and take the room back to its lobby. A client that knows 0.25
keeps working: it never sends the new event and reads the extra field as an ordinary ABORTED.

- New client → server event: `match:end { matchId }` (the match's host, any mode, any phase
  before PODIUM). The match enters ABORTED for everyone, final scores are written as for an
  aborted match, and the room goes back to OPEN with every member still in it. Ack `phase`;
  `NOT_HOST`, `MATCH_NOT_FOUND`, `BAD_REQUEST` (`wrong phase`).
- `match:phase` ABORTED carries `endedBy` (the host's userId) when `match:end` caused it. An
  ABORTED without it is still the pause timer's.

## 0.25.0 (2026-12-06)
Lamma's three content rules, enforced by the server on everything written from now on and
applied to what the catalogue already held. Religion is Islam only (nothing about another
religion or another god); an ayah of the Quran is written with its tashkil; Palestine only
(Israel is never named, drawn or flagged). A client that knows 0.24 keeps working: it meets one
new error code and sees text it sent come back vowelled.

- New file: `contracts/content-rules.json`, the rules' constants for the app. `palestine`
  (`country` `PS`, its `names` in `ar` and `en`, `countryAliases` `{ "IL": "PS" }`,
  `blockedRegionIds`, `blockedRegionPrefix`), `ayah` (`marks`: the nine code points an ayah is
  written with, U+064B..U+0652 and U+0670, which the app's fonts must draw; `source`: the Quran
  text's credit, to show in the app's credits with its link), and `error.codes`: every finding
  code with its `rule` and a `label` in `ar-EG`, `ar` and `en` to show beside the field. The file
  is written by `npm run contracts:export` from the server's constants; `contracts:check` fails
  when it is stale. The word lists are not in it: the app shows the server's findings and never
  re-implements them.
- New error code: 400 `CONTENT_POLICY` with `errors: [{ rule, code, path, itemId?, term?, message }]`.
  `rule` is `palestine`, `religion` or `ayah`; `code` is a key of `error.codes`; `path` is where
  (`title`, `description`, `tags[1]`, `items[3].prompt.text`, `items[0].input.options[2].text`,
  `regions[4].id`); `itemId` is the item's id when the place is inside one; `term` the words found;
  `message` one English line for logs. Answered by:
  - `POST /studio/quizzes` and `PUT /studio/quizzes/:id/draft` for a title, a description or a tag
    (these are live the moment they are saved). The draft document itself is never refused on
    save: it is reported (next point) and judged at publish.
  - `POST /studio/quizzes/:id/publish` and `POST /studio/quizzes/:id/visibility`. Naming Israel
    (a word, a flag emoji, a map region `IL` / `ISR` / `IL-*`) always refuses. A god, a feast or a
    scripture that is not Islam's refuses a private pack and an admin's direct publish; in a
    publish that waits for an admin it is not refused but flagged for that admin.
  - `POST /studio/quizzes/:id/ai-draft` for a `topic` or `instructions` the rules refuse
    (`path` is `topic` or `instructions`), before any quota is taken.
  - `POST /studio/images/:mediaId/suggest` when the picture is of something the rules refuse
    (`path` is `subject`, `answer` or `prompt`).
  - `POST /quizzes/:id/disputes` never adds an alias the rules refuse: the answer is
    `accepted: false`.
- `GET /studio/quizzes/:id` gains `policy: { violations: [...], notes: [...], ayahs: [...] }`
  beside `problems[]`. `violations` and `notes` have the shape of `errors` above: `violations`
  are certain (they stop or flag a publish as described), `notes` are for a reviewer's judgement
  and never stop anything (a church named as a landmark). `ayahs` is
  `[{ path, itemId?, before, after }]`: the texts a publish will write with their tashkil.
- Publishing writes every recognised ayah as the mushaf writes it, in the published version and
  in the next draft, so re-read the draft after a publish instead of keeping the text that was
  sent. An ayah is recognised after «قال تعالى» / «قوله تعالى» / «الآية», beside a citation
  like `(البقرة: 255)`, or in a quiz filed under religion. Choices are vowelled all together or
  not at all. A typed answer keeps matching what players type: when the mushaf's spelling
  differs, the vowelled wording goes to `answer.display` and `answer.canonical` stays.
- `POST /studio/quizzes/:id/ai-draft` answers `{ doc, problems, policy, usage }`: the draft comes
  back with its ayahs vowelled already (`policy.ayahs` is empty) and with the same `policy` report.
- `POST /studio/imports/photo` answers `{ items, skipped }`: `skipped` counts the lines of the
  photo the rules left out. `POST /studio/aliases`, `POST /studio/grid/clues` and
  `POST /studio/images/:mediaId/suggest` never return a suggestion the rules refuse.
- Countries: the code `IL` is stored and returned as `PS` everywhere (`country` on register,
  guest, guest upgrade, `PATCH /auth/me`, `GET /discover?country=`); existing rows were converted.
  `GET /auth/phone/countries` never lists `IL`, names `PS` «فلسطين» / "Palestine", and a number
  under either of the land's calling codes (+970, +972) signs in with `country: "PS"`.
- Maps: `GET /maps/world` and `GET /maps/arab-world` gain the region `PS` (فلسطين / Palestine).
  No bundled map has a region `IL`, and a map quiz that names one cannot be published.
- Images: `moderation.categories` may hold `policy` (the flag or a map carrying the name, a
  depiction of a god, another religion's worship or feast); such an image is `REJECTED`.
- Catalogue: the bank `topic-greek-mythology` is removed (its quiz is `REMOVED`: 404 on read,
  gone from every list); 58 banks have a new version (questions against the rules left, about
  350 new ones came, every quoted ayah carries its tashkil) and two banks are new
  (`topic-euro-copa`, `topic-european-clubs`). The catalogue holds 123 quizzes and 24,511
  questions.
- Badges: `coptic-christmas` and `valentine` are switched off (`GET /me/badges` no longer lists
  them); 138 are seeded.
- Admin API: a quiz's `reviewNotes` gains `policy: { violations, notes, checkedAt }`, written at
  publish and kept by the AI pre-review; `reviewNotes.verdict` is `flag` whenever `violations` is
  not empty or an ayah is misquoted.
- AI packs: a generated quiz with any finding, or any wording of the Quran, is thrown away
  (one retry, then the pack is built from the catalogue alone). No shape changes.
- OpenAPI: no route or request body changed.

## 0.24.0 (2026-12-05)
Sign-in with a phone number: the server sends a 6-digit code to the number on WhatsApp and
checks it itself (no Firebase Auth, no SMS). Additions only: a client that knows 0.23 keeps
working and simply never shows the phone entry point.

- New: `GET /auth/phone/countries` → 200 `{ defaultCountry, countries: [{ code, dialCode, name }] }`,
  the countries a number may be from, for the app's country picker: ISO code, `+` and the
  calling code, and the name in the caller's language (`Accept-Language`), sorted by that name.
  Every country when the server opens them all (production does), a short list otherwise.
  `defaultCountry` is where a number typed without its code is read.
- New: `POST /auth/phone/start { phone, country?, locale?, powSolution?, turnstileToken? }` →
  201 `{ message, phone, channel, expiresInSeconds, resendInSeconds }`. `phone` in the answer is
  E.164; `channel` is `whatsapp`. The answer is the same whether or not the number has an
  account. The same call is the resend. `country` is the picked country's `code`.
- New: `POST /auth/phone/verify { phone, otp, ageConfirmed: true, name?, signupSource?, guestUserId? }`
  → 201 `{ user, accessToken, refreshToken, isNewUser }`. A number with no account gets one; a
  known number signs into its account. With a guest's bearer and `guestUserId` a new number
  upgrades that guest in place, as `google/mobile` and `apple/mobile` do.
- The session user and `GET /auth/me` gain `phone` (E.164 or `null`). For an account that signed
  up with a phone number `email` is `null`, as it already is for a guest, and `isEmailVerified`
  is `true`.
- `GET /feature-flags` gains `phone_auth` (off unless `true`). It is worked out on every read:
  `true` only when an admin turned it on and the server can send a code.
- New error codes: 403 `PHONE_AUTH_OFF`, 503 `PHONE_AUTH_UNAVAILABLE`, 400 `PHONE_INVALID`,
  400 `PHONE_COUNTRY_UNSUPPORTED` (`params.countries`), 400 `PHONE_UNREACHABLE`,
  429 `PHONE_CODE_COOLDOWN` (`params.seconds`, and `params.phone`, the number in E.164, so the
  code screen can open: the code already sent still works), 429 `PHONE_CODE_LIMIT`.
  `PHONE_COUNTRY_UNSUPPORTED` comes only from a server that opens a short list of countries. The two routes also
  answer the existing `OTP_INVALID`, `OTP_LOCKED`, `POW_FAILED`, `CAPTCHA_FAILED`,
  `SIGNUP_VELOCITY`, `ACCOUNT_SUSPENDED` and `ACCOUNT_SUSPENDED_REASON`.
- Limits: one code per number per 60 s and 5 per 24 h, 30 codes per address per 24 h, a code
  lives 10 minutes and works once, five wrong codes lock the number for 15 minutes.
  `phone/start` is 3 per minute and 10 per hour, `phone/verify` 5 per minute and 40 per hour.
- A solved `pow/challenge` is now accepted exactly as issued: a solution whose `salt` or `number`
  was rewritten is 400 `POW_FAILED`. An app that sends back what it solved sees no change.
- Admin (not used by the app): `GET /admin/users` and `/admin/users/{id}` add `phone`, the
  search also matches a phone number, and `GET /admin/analytics/monetization` adds
  `signIn.phoneCodesSent`.

## 0.23.0 (2026-12-02)
Question banks ("topics"): a quiz that holds a large pool of questions and is played one round
at a time. Additions only: a client that knows 0.22 keeps working, and plays rounds without
knowing it.

- A quiz card gains `drawCount`: `null` for an ordinary quiz, the number of questions in a
  round for a question bank. On a bank `itemCount` is the size of the pool. Banks carry the tag
  `topic`: `GET /quizzes?tag=topic&lang=` lists them, and only them.
- `GET /quizzes/{id}` on a bank returns one round, not the pool: `doc.items` holds `drawCount`
  questions (easy first, then medium, then hard) and `answerKeys.items` only their keys. The
  response gains `bank: { drawId, drawCount, total, seen, roundsLeft, finished }` (`null` on an
  ordinary quiz). A signed-in player gets the same round on every read until a play is submitted
  for it; the next read deals another. Questions the player has not been dealt come first, and
  no question is dealt to one player more than 3 times. When nothing is left the response is
  200 with `doc: null`, `answerKeys: null`, `preload: []` and `bank.finished: true`. A read
  without a token gets a round that is not kept (`bank.drawId: null`); a read of a bank with an
  **expired** token is 401 `UNAUTHORIZED`, so the app refreshes and reads again. The route now
  answers `Cache-Control: private, no-store`.
- `POST /quizzes/{id}/plays` on a bank scores the round the play answers: `total`, `maxScore`
  and the time limit cover that round, and its unanswered questions count as wrong. The body is
  unchanged. The response gains `bank: { drawCount, total, seen, roundsLeft, finished }` (`null`
  on an ordinary quiz). A play is never refused for naming another round's questions: a second
  send of a play is scored against its round again, and a play of questions the server did not
  deal counts as a whole round; neither ranks (`rank: null`). Only a play with more answers than
  a round holds is 400 `BANK_ROUND_MISMATCH`.
- New: `GET /me/bank-progress` → `{ items: [{ quizId, seen, total, rounds, roundsLeft, finished }] }`,
  the caller's progress through every bank they opened.
- A room match or a Showdown on a bank plays one round: the host's `itemCount`, else the bank's
  `drawCount` (`match:started.quiz.itemCount` says which). Live matches do not count toward the
  3 views.
- Catalogue files (`content/catalog/<slug>/quiz.json`) take a top-level `drawCount`.

## 0.22.0 (2026-12-02)
Admin routes for the Lamma pages of the Architecto admin area. The app uses none of them; no
shape the app reads changes.

- Admins of the Architecto web app act as Lamma admins: `/api/admin/*` accepts, besides a Lamma
  admin's own access token, a token Architecto signs for its admins (`aud: lamma-admin`,
  `typ: lamma_admin`), checked against Architecto's JWKS. Each such admin gets a Lamma user of
  its own that never signs into the app. `GET /admin/me` says who is acting.
- Quizzes: `GET /admin/quizzes` (every status; filters `status`, `format`, `lang`, `categoryId`,
  `source=house|catalog|community|ai`, `authorId`, `q`), `GET /admin/quizzes/{id}`, packs made by
  the admins as «لمّة» (`POST /admin/quizzes`, `GET|PUT /admin/quizzes/{id}/draft` with
  `coverMediaId`, `POST /admin/quizzes/{id}/publish` with a status and no review), versions,
  picks. Catalogue quizzes refuse edits (`409 CATALOG_QUIZ_READONLY`).
- The studio's helpers and uploads under `/admin/studio/*` and `/admin/media/*`, with the
  bodies of `/studio/*` and `/media/*`; an upload belongs to the quiz's author.
- Comments, curator and editor assignments, audit actions, the daily quiz per day and language,
  badges and missions, subscriptions, live rooms (and closing one), signing a player out
  everywhere, deleting a player's account, and a push to every player (`dryRun` counts them).
- `GET /admin/users` and `/admin/users/{id}` add `kind` (`player|guest|staff|house`); the
  detail adds `paymentsPreview`, `signupSource`, `_count.deviceTokens` and `quizzesByStatus`.
  `GET /admin/curation/reports` adds `target` (what each report points at).

## 0.21.2 (2026-11-30)
Where the party finale question comes from. No shape changes.

- The finale item is one of the played quiz's own items that the match did not draw. Only when
  the match played them all does it come from another published quiz, and then only one of the
  same category, format and language (before, any quiz of the same format and language, so a
  party on a TV series could end on a grammar question). With neither, `match:started.finale`
  is false and the last reveal goes to the podium.
- `GET /daily` (no shape change): the three missions, their progress and their rewards are one
  set a day whatever `lang` is asked for, and `played` is the player's Daily Dose of the day in
  any language. Only the first `context: "DAILY"` play of a UTC day is stored as Daily; a later
  one is stored as `SOLO`.

## 0.21.1 (2026-11-29)
Google and Apple sign-in. No shape changes; two behaviours change.

- `POST /auth/google/mobile` and `/auth/apple/mobile` carry a guest over (`guestUserId`) only
  when the request's bearer is that guest's valid access token. Otherwise `guestUserId` is
  ignored and the sign-in makes a new account, as if it had not been sent. Send the guest's
  bearer on these two calls; refresh it first when it has expired.
- When the provider's email matches an email sign-up whose code was never confirmed, that
  account is marked verified and its password is replaced with a random one: whoever typed it
  may not own the address. The owner signs in with the provider or resets the password.

## 0.21.0 (2026-11-29)
What testers asked for after a party around a table. Additions only: a client that knows 0.20.0
keeps working. Two answers change value, not shape: a wrong answer on a party question (not the
finale) now scores 0 instead of `−pick`, and a guest created without a name is called
`ضيف NNNN` or `Guest NNNN` instead of `Guest`.

- Party scoring, both flows: a right answer scores `+pick`, a wrong one 0, and the value is spent
  either way. The finale keeps `±bet`, so a score can still go negative there. `match:override`
  scores the row again by the same rule (`points` is the stake or 0, `±bet` on the finale), and
  `match:reveal.perPlayer[].points`, `match:answer_corrected` and the standings follow.
- Table flow: `match:wager` after answering, while QUESTION is open, moves the answer to another
  unspent value. The answer keeps its verdict and is scored against the new value; the ack is
  `accepted: true` with `wager` and `remaining` (the new value counted as spent), and
  `match:peer_answer` is sent again with the new `wager` to the players who hold that answer
  (those who have answered, and a refereeing host; nobody above 12 players). The value the
  answer already carries is accepted and changes nothing. A spent or out-of-range value, the
  finale item and anything from LOCKED on are `accepted: false`. The referee flow still refuses
  a pick after answering.
- `GET /feature-flags` gains `voice_calls` (category `modules`), worked out on every read: `false`
  when the server has no LiveKit. Hide the call UI when it is `false`.
- `POST /auth/guest` without a `name` (or with a blank one): `ضيف` plus four random digits when
  the guest's locale (`locale`, else `Accept-Language`, else `ar-EG`) is Arabic, `Guest` plus
  four digits otherwise. Ask the player for a name and send it.
- `events.md`: `match:left_app` goes to the whole room; in a party, show the mark to everyone.

## 0.20.0 (2026-11-28)
Buying a pass or Pro through the store, still behind the flags. Additions only: a client that
knows 0.19.0 keeps working. Two answers change value, not shape: `price` and `annualPrice` in
`subscription/plans` are now EGP amounts equal to what the web checkout charges (Pro 79 / 790,
passes 25 / 45 / 79), and Pro's `features` list names only what is enforced (four lines).

- `GET /subscription/plans` gains `currency` (`EGP`, the currency of `price`), and on every plan
  and pass `store: { ios: { monthly?, annual?, oneTime? } }`: the App Store product ids it is sold
  as; a product that is not configured is left out. A store sets its own price per country: show
  the store's price for these products, never `price`.
- `GET /subscription/me`: `providers` is now decided per account (an account an admin put on the
  payments preview is offered `REVENUECAT` while the flags are off for everyone else), and
  `subscription` gains `passUntil` (pass or granted days held beside a store subscription, or
  `null`) and `accessUntil` (when paid access ends as far as the server knows, or `null`).
- `POST /subscription/sync` (bearer, 6 a minute): the server reads the caller's subscription from
  the store and answers as `subscription/me`. Call it after a store purchase, so access does not
  wait for the webhook, and for "Restore purchases". It changes nothing when the store cannot be
  read, and passes are applied by their webhook alone.
- Socket `subscription:changed { planSlug, status, until?, serverNow }` is documented in
  `events.md`. It is now also sent when a subscription is updated, transferred or expired by the
  hourly check.
- Store events: an event is applied once by its id; a failed renewal keeps access to the end of
  the store's billing grace period (`PAST_DUE`); turning auto-renew off is `CANCELLED` with
  `cancelledAt` and access to the period end; a transfer moves the subscription to the account
  that holds it now; a refunded pass gives its days back; pass days bought beside a subscription
  are kept apart from its period (`passUntil`) and outlive it. A pass ends on its end, not up to
  seven hours later.
- `POST /subscription/webhook/{provider}` answers `{ received, type, outcome }`; `outcome` is
  `applied`, `duplicate`, `ignored` or `skipped:<why>` (a user or product this server does not
  know: answered 200 and kept in the log).
- Admin: `PUT /admin/billing/users/:id/preview { enabled }`; `GET /admin/billing/events?userId&limit`
  (every payment event as it arrived and what was done with it, newest first);
  `POST /admin/billing/users/:id/grant-days` records its `reason`.

## 0.19.0 (2026-11-28)
Launch perks, and what the server measures before anything is sold. Additions only: a client that
knows 0.18.0 keeps working.

- `GET /subscription/me` gains `launchPerks`: the capability keys the free plan holds only because
  an admin opened them to everyone for now (for example `biggerRooms`, `creatorAnalytics`). They
  are already counted in `capabilities` and in the numbers: with `biggerRooms` open, `maxPlayers`
  is `null` for a free user. Empty for a subscriber and when nothing is open. Use it only for
  wording ("free for now"); never to decide what the user may do.
- The numbers follow the capabilities: `maxPlayers` is `null` whenever the plan holds
  `biggerRooms` and `maxVideoHeight` is 720 whenever it holds `videoHd`, in `subscription/me` and
  in the `limits` of `subscription/plans`. Before, an admin override of a capability left the
  number unchanged.
- `POST /analytics/events`: a name that starts with `srv.` is reserved for the server. Such an
  event is dropped and not counted in `accepted`.
- Admin: `GET /admin/analytics/monetization?days=28` (1 to 90): hosting habits, table sizes, AI
  use and cost by purpose, players' packs, calls, streaks and players by country.
- Creator analytics stay open to everyone while the `subscription` flag is not explicitly on (a
  missing flag row no longer locks them), and after it is on for whoever holds `creatorAnalytics`.

## 0.18.0 (2026-11-28)
Players' packs to browse, and an admin approves every one first. A client that knows 0.17.0 keeps
working; what changes for it is that a player's public quiz now waits in `REVIEW` until an admin
approves it, AI or not.

- `GET /quizzes?source=community`: only quizzes players made and an admin approved, never the
  launch catalogue (`lamma`) or AI-pack quizzes (`lamma_ai`). With `sort=popular` the most played
  come first; every card already carries `plays`, `itemCount` and `author`. A quiz's `plays`
  counts solo plays and every scored player of a finished match.
- Review by the admins: a player's first public publish, `visibility: 'public'`, and a new version
  of a `LAB` quiz all go to `REVIEW`. The AI pre-review, when on, only writes `reviewNotes`
  (`verdict: 'pass'|'flag'`, `ai`, `duplicateOf`, `aiError`) and never lists a quiz. An admin's own
  quiz goes straight to `LAB`. Curated statuses are kept on a re-publish.
- A quiz in `REVIEW` plays in any room its author is in (as a `PRIVATE` pack does).
- Admin: `GET /admin/review-queue/:id` returns the quiz waiting for review with its published
  document (answers included) and `reviewNotes`; the queue's rows gain `itemCount` and
  `coverMediaId`. `POST /admin/curation/quizzes/:id/status` takes `PRIVATE` too, to decline a
  player's quiz back to its author's rooms (400 `QUIZ_CURATED` from a curated status), and an
  optional `reason`.
- `notify` / push kinds `quiz_approved` and `quiz_declined` to the author when a quiz leaves
  `REVIEW` (`data.quizId`, `data.status`, `data.reason?`; the reason is the body of a decline).

## 0.17.0 (2026-11-27)
Leaving the app during a question, and sign-up that works on a shared network. Additions only: a
client that knows 0.16.0 keeps working (it never sends `match:focus` or `leftApp`, so nothing
changes for it, and it may ignore `match:left_app` and the snapshot's `leftApp`).

- Socket `match:focus { matchId, focused, awayMs? }`: the app went to the background
  (`focused: false`) or came back (`focused: true`, with `awayMs` it was away). Ack
  `{ leftApp, forfeited }`. A player who leaves while the current question is open and they have
  not answered it loses that question in a scored match (they are locked out of it, a buzzer they
  held is released, and the question closes early when nobody else may still answer). In a party
  nothing is taken: the table is told and the host judges. Leaving at any other moment, or after
  answering, changes nothing. When only the return reaches the server, the absence counts if it
  began after the question opened.
- Server `match:left_app { itemIdx, userId, forfeited }` to the room, once per player and item.
- `MatchSnapshot.leftApp`: the players who left the app during the current item (`[]` outside an
  item).
- `POST quizzes/:id/plays` takes `leftApp?: boolean`: the app went to the background while a
  question was open. Under a per-item timer the app has already taken that question away and the
  play ranks as usual; under any other timer the play is saved and earns XP but stays off the
  leaderboard (`rank: null`).
- Auth: every `email` (register, verify-otp, resend-otp, login, forgot and reset password, guest
  upgrade, and the address from Google or Apple) is trimmed and lowercased by the server, so
  `Ahmed@Example.com` and `ahmed@example.com` are one account. Responses carry the lowercase form.
- Sign-up limits: guests are no longer counted per IP and `POST auth/guest` allows 20 a minute and
  100 an hour per client, so a table of friends on one Wi-Fi can all open the app. The per-IP limit
  (`MAX_SIGNUPS_PER_IP_24H`, now 20 by default) counts accounts: email sign-up, a guest's email
  upgrade (checked when asked, counted when the code is confirmed) and a first Google or Apple
  sign-in, a guest's included.

## 0.16.0 (2026-11-26)
A launch catalogue, player-made private packs, and picture credits. Additions only: a client that
knows 0.15.0 keeps working (it sees one more quiz status it may not name, `PRIVATE`, only on the
author's own quizzes).

- Quiz status `PRIVATE`: a player's own pack, published for the rooms its author is in and never
  listed (browse, search, discover, daily, showdown, playlists and packs leave it out). Only its
  author opens it or plays it solo; a room may start it while the author is a member, so a rematch
  after the author handed over the host still works.
- `POST studio/quizzes/:id/publish` takes an optional body `{ visibility: 'private' | 'public' }`.
  `private` on a draft publishes it as `PRIVATE`: no AI pre-review, no monthly quota, and no
  `publishedAt` (that date marks going public). A player keeps at most 50 private quizzes (403
  `PRIVATE_QUIZ_CAP`). Re-publishing a private quiz keeps it private.
- `POST studio/quizzes/:id/visibility { visibility }`: `public` moves a private quiz into review
  (or straight to `LAB`), counted against the monthly quota like a first publish; `private` works
  from `LAB` or `REVIEW` only (403 `QUIZ_CURATED` for picked quizzes, `QUIZ_MODERATED` for
  `UNLISTED` or `REMOVED`); 400 `NOTHING_TO_PUBLISH` for a quiz never published.
- Quiz document `settings.layout` (`list` by default, or `paged`): a CLASSIC quiz of questions
  rather than a list asks them one at a time, and a typed answer matches only the question shown.
  The catalogue's question quizzes and players' packs are `paged`.
- `PUT studio/quizzes/:id/draft` takes `lang`, the language the questions are written in.
- `GET quizzes` takes `tag` (one tag; `party` lists the starter packs for parties) and `formats`
  (a comma list, replacing `format`); `GET search` takes `formats` too.
- `GET media/:id/cover`: a public link that redirects (302) to a quiz cover's 800 px image and
  never expires, like `media/:id/avatar`; build a card's cover from its `coverMediaId` with it.
- `PreloadEntry.attribution`: the credit a picture's licence asks for (string or null), in quiz
  reads and `match:item.preload`. Show it with the picture.
- The daily quiz of a language with under a month of quizzes repeats the one shown longest ago
  instead of being `null`.
- Seeding: every database gets the launch catalogue (`content/catalog`, authored by the system
  account `lamma`). The 50 golden fixtures are seeded only with `SEED_FIXTURES=true` (CI does;
  `npm run db:seed:fixtures` adds them to a dev database, `npm run db:clean-test-content` takes
  test quizzes out again).

## 0.15.0 (2026-11-25)
A host can choose how many questions a match plays and how long each one lasts, and a party can be
played as a table game: the host answers too, everyone sees the answers once they have sent their
own, and the host shows the answer, judges, and moves on from the scores after every question.
Additions only, and every one is opt-in per match: a match that sends none of the new options plays
exactly as in 0.14.0, the `party` mode included.

Start options (`room:start`, `POST /rooms/:id/start`, mirrored in the room settings):
- `itemCount` (1–100): play that many of the quiz's items, drawn at start; the authored order is
  kept unless the mode or the quiz shuffles, and a count above the quiz plays it whole.
  `match:started.quiz.itemCount`, `match:phase.itemCount` and the party values `1..itemCount` follow.
- `itemSeconds` (5–120): replaces the seconds of a per-item timer; other timers ignore it.
- `partyFlow: 'referee' | 'table'` and `hostPlays: boolean`: set `rules.party.flow` and
  `rules.party.hostPlays` for this match; modes that are not a party ignore them.
- Room settings `nextItemCount`, `nextItemSeconds`, `nextPartyFlow`, `nextHostPlays` (each nullable)
  are the fallback when `room:start` names none, so the lobby can show them and an auto-rematch
  plays the same game again. `ROOM` matches only; LIVE5 and Showdown play their mode as written.
- `mode-rules` schema: optional `party.flow`. It is never written into a stored mode by the server.

For every party match:
- `match:answer` takes an optional `wager`: the confidence value, sent with the answer instead of a
  `match:wager` before it (the two-step way still works). New ack status `bad_wager` with
  `remaining`; an answer that carried `wager` is acked with `wager` and `remaining` too.
- `match:next` takes an optional `phaseSeq`; a tap meant for a phase that is already over does
  nothing and acks the current phase.
- `room:leave` by the host hands a running match to the new room host at once instead of after
  the 15 s host check (the room already changed host at once; the match now follows).

Only when `rules.party.flow === 'table'`:
- `match:answer_count` adds `userId`. New `match:peer_answer` (to players who have answered, in
  rooms of up to 12 players) and `peers` in the `match:answer` ack. New `match:answers` to the room
  when LOCKED begins.
- LOCKED is host-paced (`match:next` is accepted there) and stops taking answers 250 ms in.
- LEADERBOARD follows every item, the last one included, before the finale vote.
- The host may `match:override` their own row.
- `match:finale_vote` adds `userId` and `difficulty`. New `match:finale_wagers`: a count after each
  bet, then every bet beside its player's score; FINALE_WAGER is entered a second time, host-paced,
  with the bets closed, before the finale question.
- `match:reveal.perPlayer[].wager` of a silent finale row is the bet (it was 0).
- Snapshot: `answeredIds`, `total`, `peerAnswers`, `lastReveal`, `myPicks`, `finale.votes`,
  `finale.wagered`, `finale.wagers`; `myAnswer` has no verdict before REVEAL.
- A pause taken in LOCKED, REVEAL or LEADERBOARD resumes in that phase.

## 0.14.0 (2026-11-20)
The auto-rematch countdown reacts the moment something changes, survives a rejoin, and the host
can leave during it. Plus a few accepted synonyms for event and route names. Additions only: every
existing name and payload keeps working.

Countdown:
- `RoomState` (the `room:join` ack `snapshot`, `GET /rooms/:id`) gains `scheduledRematch`:
  `{ afterMatchId, quizId, modeId, difficulty, startsAt } | null`, the same values as the
  `room:rematch_scheduled` that started it, until the rematch starts or is cancelled. A client that
  rejoins during the countdown counts down to `startsAt` instead of waiting blind.
- `room:rematch_cancelled` now comes as soon as its cause happens instead of when the countdown
  ends: `disabled` when the host turns `autoRematch` off, `not_enough_players` when fewer than two
  connected players remain (a socket drop, `room:leave` or a kick), `host_away` when the host goes
  away and no connected player can take over.
- A host who goes away during the countdown hands the room to the earliest-joined connected player
  at once (`room:host_changed`), and the countdown goes on; the new host can cancel it. Outside a
  countdown host migration is unchanged (15 s).

Synonyms (the canonical names stay the documented ones):
- `match:sync` is `match:resync`; `match:ping` is `room:ping`.
- `room:settings` also takes the patch keys flat on the body (`{ roomId, autoRematch, modeId }`),
  with `roomId` defaulting to the room the socket joined, and reads `modeId`/`quizId` as
  `nextModeId`/`nextQuizId` (also inside `patch`). Without a room it answers `BAD_REQUEST`.
- `GET /game/modes` is `GET /modes` (same query, same response).

## 0.13.0 (2026-11-19)
A room can have no player limit. Pro goes from 12 players to no limit; the free plan stays at 8.
One field changes type, in three places: `maxPlayers` may be `null`.

- `room-settings.maxPlayers` is `2`–`12` or **`null`** (no limit). Send `maxPlayers: null` in
  `POST /rooms { settings }` or the `room:settings` patch to ask for it; leaving the key out of a
  patch still means "unchanged". `RoomState.room.settings.maxPlayers` and `room:settings_changed`
  carry `null` for such a room, so a client that reads it as a number must accept `null`.
- `GET /subscription/me` → `maxPlayers` is a number (the largest room the plan allows) or `null`
  (the plan has no limit). `GET /subscription/plans` → `limits.maxPlayers` likewise. Pro is `null`.
- 400 `ROOM_SIZE_PLAN` (`params.max` = the plan's limit) also answers `maxPlayers: null` from a
  host whose plan has a limit.
- A room with no limit is audio-only: `videoEnabled` is stored and returned as `false` whatever
  the request says, and the LiveKit token answers `videoAllowed: false`. Switching a room to no
  limit turns its video off; set a limit of 12 or fewer to turn it back on.
- The server still stops seating players at a ceiling it does not publish (100 unless the
  operator changes it). Past it a newcomer joins as a spectator, and `room:promote` to `PLAYER`
  answers `ROOM_FULL`, exactly as in a room that is full today. Show the room as having no limit.
- The `biggerRooms` capability text and Pro's feature list now say "no player limit".

## 0.12.0 (2026-11-19)
A guest can become an email account without losing anything, and a profile picture is an
uploaded image behind a link that does not expire. Three new routes, one new route in media,
and one request rule that is stricter than before.

Guest → email account (all three need the guest's bearer token):
- `POST /auth/guest/upgrade { name, email, password, ageConfirmed: true, locale?, country?,
  signupSource? }` → `{ requiresVerification: true, email, message }` and a 6-digit code by email.
  The same rules as `register` for the name, the password and the age gate; no Turnstile or
  proof-of-work fields. 403 `NOT_A_GUEST` for an account that is not a guest, 409
  `EMAIL_ALREADY_REGISTERED`, 400 `DISPOSABLE_EMAIL`. Nothing is created under the email and the
  guest keeps playing; a second call replaces the first (a corrected address). It does not count
  toward the per-IP signup limit.
- `POST /auth/guest/upgrade/verify { otp }` → a session for the **same `user.id`** with
  `isGuest: false`, the email set, and XP, plays, rooms and friends untouched. Tokens issued to
  the guest stay valid. 400 `OTP_INVALID` (wrong, expired after 10 minutes, or never requested),
  403 `OTP_LOCKED` after five wrong codes, 409 `EMAIL_ALREADY_REGISTERED` when the email was
  registered while the code was in the inbox.
- `POST /auth/guest/upgrade/resend` (empty body) mails a new code for the pending request.
- `POST /auth/verify-otp` now answers `OTP_INVALID` for a guest's placeholder email without
  counting an attempt.

Profile picture:
- `PATCH /auth/me` takes `avatarMediaId`: the id of a `READY` image asset the caller uploaded
  through `/media/presign` (404 `MEDIA_NOT_FOUND`, 403 `NOT_MEDIA_OWNER`, 400 `NOT_AN_IMAGE`,
  400 `MEDIA_NOT_READY` for one still processing, failed or rejected by moderation). The response
  and every other payload keep showing the picture as `avatarUrl`, now
  `<API>/api/media/<id>/avatar`. `avatarMediaId: null` removes the picture. Setting a new one
  deletes the asset it replaces, so keep avatar assets for avatars.
- `GET /media/:id/avatar` (no token, not rate limited) answers `302` to the 200 px WebP
  thumbnail with `cache-control: public, max-age=300`; 404 `MEDIA_NOT_FOUND` when the asset is
  gone or not a `READY` image. Unlike asset URLs this link never expires: cache by it. A new
  picture has a new id, so the link changes when the picture does.
- **Breaking:** `PATCH /auth/me { avatarUrl }` accepts only `null` (remove the picture). Any
  other value is 400 `VALIDATION`; before, any string up to 2048 characters was stored and shown
  to other players. `DELETE /media/:id` of the asset in use also removes the picture.

## 0.11.0 (2026-11-18)
Two additions to response payloads, so the app no longer joins cards to the taxonomy or works out
a level by itself. New response fields only: no request changed and `openapi.json` is untouched.

Category on every quiz card: wherever a quiz card appears it carries
`category: { id, slug, nameAr, nameEn, icon } | null` next to `categoryId`. `category` is `null`
exactly when `categoryId` is, `category.id` equals `categoryId`, and `icon` is the category's
emoji or `null`.
- `GET /quizzes`, `GET /quizzes/:id` and the studio cards already had the object; it gains `icon`.
- `GET /search`, every `GET /discover` section, `GET /discover/random` and the `quizzes[]` of
  `GET /creators/:username` gain `category` (they had `categoryId` only).
- The `quiz` of an AI pack item gains `category`.
- The `quiz` of `GET /daily`, of a playlist item, of a `GET /me/favorites` item and of a
  `GET /me/plays` item gain both `categoryId` and `category`.

Player level: the server computes the level from lifetime `xp`. The app shows it and must never
derive a level from `xp`, so the curve can change without an app release.
- `GET /me/progress` gains top-level `level` (1 for a new account), `xpIntoLevel` (XP earned
  since the level started) and `xpForNextLevel` (the size of the current level): the bar is
  `xpIntoLevel / xpForNextLevel`.
- The `progress` block of a finished `POST /quizzes/:id/plays` gains
  `level: { level, xpIntoLevel, xpForNextLevel, previousLevel }`: the level once this play's XP
  and the rewards of the missions it completed are in, and the level before them
  (`level > previousLevel` is a level-up). `progress` stays `null` for an unfinished play.
- Today's curve: leaving level L costs 50 × L XP, so level L starts at 25 × L × (L − 1) total XP
  (level 2 at 50, 3 at 150, 4 at 300, 5 at 500, 10 at 2,250).
- The socket `progress` event after live matches is unchanged (`streak`, `missions`, `xp`): read
  `GET /me/progress` for the level.

## 0.10.0 (2026-11-17)
Personal lists take an optional `q` filter so the app can search them on the server (no payload
changed):
- `GET /me/plays?q=`, `GET /me/favorites?q=` and `GET /studio/quizzes?q=` filter by quiz title
  (trimmed, case-insensitive substring, at most 100 characters; blank means no filter). Order and
  paging are unchanged, so `cursor` combines with `q`.
- `GET /social/friends?q=` filters by name (substring) or `@username` (prefix, the `@` is
  optional), the same rule as `GET /social/users`; presence and the online-first order are unchanged.

Difficulty levels: the player picks EASY / MEDIUM / HARD / RANDOM for any mode. The level is a
rules overlay (`contracts/difficulty.md`, vectors in `contracts/difficulty-vectors.json`) applied
by the server and mirrored by the app; MEDIUM is today's behaviour, so clients that send nothing
see no change. New optional fields only, hence the minor bump.
- **Overlay** `applyDifficulty(rules, level)`: EASY timers ×1.5 (at most 3600 s), minefield lives
  +2 (at most 10), wrong penalty 0, speed exponent ×0.5 (at least 0.25), base points ×0.8; HARD
  timers ×0.7 (at least 3 s per item, 30 s per quiz), 1 life, no hints, wrong penalty at least
  25 % of the base points, speed exponent ×1.5 (at most 4), base points ×1.3. `timer.kind: none`,
  every `enabled` flag, the wager / buzzer / team / bingo / party blocks, `difficultyMult` and
  the streak settings are untouched, so effective rules always pass the schema and the
  combination rules. Rounding is `Math.round`. EXPERT content counts as HARD. RANDOM draws one
  level per play or match, never per item.
- **Solo**: `POST /quizzes/:id/plays` takes optional `difficulty: 'EASY' | 'MEDIUM' | 'HARD'`
  (default MEDIUM; the app resolves RANDOM itself, `RANDOM` is 400 `VALIDATION`). The play is
  scored with the effective rules and stores the level; `GET /me/plays` items carry `difficulty`.
  `GET /quizzes/:id/bingo-card?difficulty=` returns the `lineBonus` of that level.
- **Rooms**: settings gain optional nullable `nextDifficulty` (`EASY | MEDIUM | HARD | RANDOM`,
  broadcast through `room:settings_changed`); `room:start` and `POST /rooms/:id/start` take
  optional `difficulty` (falls back to `settings.nextDifficulty`, then MEDIUM; an auto-rematch
  draws RANDOM again). `match:started` and `MatchSnapshot` carry the resolved `difficulty`; their
  `rules` and `itemTimeMs` are already the effective ones. `room:rematch_scheduled` carries the
  room's choice. Showdown and the Daily Dose always play MEDIUM.
- **Content preference**: `GET /quizzes?difficulty=` and `GET /discover/random?difficulty=` prefer
  quizzes tagged with the level (HARD also matches EXPERT; `discover/random` falls back to any
  quiz when none match); `POST /packs/ai { difficulty? }` overrides the adaptive pick.
- Leaderboards stay keyed by (quiz, mode); harder levels score more through the base-points factor.

## 0.9.2 (2026-11-16)
Additive contract improvements for Buzzer and Minefield state recovery and resynchronization.
- **`MatchSnapshot`** gains:
  - `buzzWinner: string | null` (active buzz winner user ID during Buzzer `QUESTION` phase; `null` if unclaimed or outside Buzzer `QUESTION`).
  - `myLockedOut: boolean` (whether the requesting user is currently locked out in Buzzer mode; defaults to `false`).
  - `players[].lives: number | null` (persisted integer remaining lives when `rules.minefield.enabled` is `true`; `null` for non-minefield matches, eliminating the internal 999 sentinel).
- **New sequenced server → client event**:
  - `match:buzz_released { matchId, itemIdx, lockedOutUserId, seq, serverNow }`: emitted in Buzzer mode when a winner answers incorrectly and `lockoutAfterWrong` is enabled. Emitted strictly after player lockout and buzzer claim release in Redis, and before `match:answer_count`.

## 0.9.1 (2026-11-08)
Documentation only: `events.md` now describes what the server already does. No payload changed.
- Events without `seq`: `match:pending`, `match:bingo_card` and `match:recap`. A strict seq
  filter must let them through. `match:resync` does not replay missed events; `lastSeq` is ignored.
- `match:bingo.marked` is a count (the card's `marked` in `match:bingo_card` stays an id array).
- `MatchSnapshot` lists every field it carries: `seq`, `startedAt`, `roundIdx`, `itemCount`, `kind`,
  `quizId`, `modeId`, `answered`, `teams` and `bingo` were missing from the list.
- Socket error codes: `ERROR` for an unexpected server failure; missing records answer their
  specific `*_NOT_FOUND` code rather than `HTTP_404`.

## 0.9.0 (2026-11-06)
Party mode: a hosted, host-refereed live match with confidence points and a voted finale.
The `Phase` set grows and the mode-rules schema gains a required block, hence the minor bump.
- **Mode rules** gain a `party` block (`contracts/schemas/mode-rules.schema.json`; optional in the
  schema so rules stored before 0.9.0 stay valid, a missing block means the defaults, the server
  always writes it):
  `{ enabled, hostPlays, uniquePicks, reviewSeconds (10–600), finale: { enabled, voteSeconds
  (5–60), wagerSeconds (5–60) } }`, defaults `false / false / true / 120 / true, 15, 20`.
  `party.enabled` requires a per-item timer and excludes `wager`, `buzzer`, `bingo`, `team`,
  `suddenDeath` and `minefield` (`INVALID_MODE` errors "party requires a per-item timer",
  "party is incompatible with <rule>"). New official mode `party` (all formats, 30 s per item).
- **Solo play refuses party modes**: `POST /quizzes/:id/plays` with such a mode is 400 `MODE_LIVE_ONLY`.
- **Phases** `FINALE_VOTE` and `FINALE_WAGER` (party only). Party flow: `STARTING → ROUND_INTRO →
  QUESTION → LOCKED → REVEAL (waits for the host, `reviewSeconds` timeout) → [LEADERBOARD, also
  host-paced] → … → FINALE_VOTE → FINALE_WAGER → QUESTION (the finale item, `itemIdx = itemCount`,
  no ROUND_INTRO) → LOCKED → REVEAL → PODIUM`. Without a finale item the last REVEAL goes to PODIUM.
- **The host referees** when `party.hostPlays` is false: they are absent from `match:started.players`
  and the standings, cannot answer (`not_player`), and keep host control. `match:started` gains
  `hostUserId` and `finale: boolean`.
- **New client → server events**: `match:next { matchId }` (host; closes QUESTION early or leaves
  REVEAL / LEADERBOARD / FINALE_VOTE / FINALE_WAGER; ack `{ phase }`), `match:override { matchId,
  itemIdx, userId, isCorrect }` (host, during REVEAL; ack `{ points, score }`), `match:vote
  { matchId, difficulty }` (players, FINALE_VOTE; ack `{ accepted }`). `match:wager` in party mode
  is the confidence pick during QUESTION (integer 1..itemCount, each spent once; ack adds
  `remaining: number[]`) and the free bet during FINALE_WAGER (`0..max(score, itemCount)`).
- **New server → client events**: `match:answer_corrected { itemIdx, userId, isCorrect, points,
  score, byUserId }`, `match:finale_vote { tally, voted, total }` (when the vote opens and after
  every vote), `match:finale { difficulty, tally }` (when FINALE_WAGER begins). The finale
  `match:item` carries `finale: true` and `difficulty`. In party matches `match:reveal.perPlayer[]`
  carries `wager` (the stake, also for players who did not answer: silence still spends the
  lowest unused value for 0 points).
- **Scoring in party mode**: correct `+stake`, wrong `−stake`, no answer `0`; streaks stay 0;
  scores may go negative.
- **`MatchSnapshot`** gains `picksUsed: number[]`, `myWager`, `myVote`, `finale: { tally, voted,
  total, difficulty } | null`; the finale item is the snapshot `item` when `itemIdx === itemCount`.
- **Room settings** gain optional nullable `nextQuizId` and `nextModeId` (lobby preview of what
  the host will start; `room:start` is still authoritative).
- Members of a room who are not connected when the host starts a match now receive the push
  `match_starting` (kind already in the catalogue; `data: { roomId, roomCode, matchId }`).

## 0.8.2 (2026-11-04)
Hardening, second pass. No new routes. Changes the app must act on come first.
- **The player document no longer carries `item.explanation`.** `GET /quizzes/:id` (and the live
  `match:item`) drop it because it usually states the answer. It arrives with the answer
  instead: `POST /quizzes/:id/check` → `explanation`, each `perItem[]` entry of the play
  response → `explanation` (string or `null`, new), and `match:reveal.explanation` as before.
- **PICTURE_BOX:** `reveal` (check, play `perItem[]`, `match:reveal.correct`, snapshot `reveal`)
  now includes the item's `mediaId`, the picture to uncover. The sanitized document's `media[]`
  is no longer in item order; look pictures up by id, never by position. In live PICTURE_BOX
  matches every `match:item.preload` carries the quiz's whole picture set (it used to carry only
  the current item's picture, which gave the answer away).
- **Flag-gated routes:** with the flag off, `GET /me/badges` (`badges`), `GET /leagues/me` and
  `POST /leagues/preference` (`leagues`), `GET /daily` (`daily_dose`) and every `/playlists`
  route (`playlists`) answer 403 `FEATURE_UNAVAILABLE` (admins keep access for preview).
  `PATCH /modes/:id`, `POST /modes/:id/publish` and `DELETE /modes/:id` now also answer 403
  `MODE_BUILDER_OFF` when `mode_builder` is off (create already did).
- **Wager:** a bet counts as `min ≤ bet ≤ min(max, max(score, min))`, where `score` is the
  player's score before the item, in solo plays as well as live matches (solo used to ignore the
  score). With wager on, `wager.min` must be at least 1 (`INVALID_MODE` "wager.min must be at
  least 1"). The official
  `wager-party` mode now has `min: 100`, so a player at zero can still bet and climb back;
  existing user-made wager modes with `min: 0` were raised to `min(100, max)`.
- Play response `rank` is the caller's place on the (quiz, mode) leaderboard from their best
  entry, with the leaderboard's tie-breaks (score desc, time asc, earlier first); it used to
  count only strictly higher scores. Still `null` for guests, unfinished plays and give-ups.
- Rate limits now really are per user for requests with a valid access token (they were
  falling back to the IP); a refresh, expired or invalid token counts as anonymous (per IP).
- Validation: request bodies that were untyped now have DTOs and reject unknown fields with 400
  `VALIDATION`: `POST /rooms/:id/invites { toUserId? }`, `POST /rooms/:id/livekit/mute
  { userId? }`, `POST /rooms/:id/livekit/kick { userId }` (required),
  `POST /studio/imports/document { items?, format? }` (items as returned by the parse, photo
  and voice imports; `format` a `QuizFormat`), `PUT /admin/billing/capabilities/:planSlug/:key
  { enabled: boolean }`. An unknown enum in `GET /modes?format=`, `GET /admin/curation/reports?status=`
  or `GET /admin/ai-packs?status=` is 400 `VALIDATION` (it was a 500). Comment bodies
  are trimmed, so a whitespace-only comment is 400 `VALIDATION`.
- Studio: publishing a quiz whose items are all `extra` is 400 `QUIZ_HAS_NO_ITEMS`. An AI draft
  whose `defaultInput` falls outside `allowedInputs` gets the first allowed kind. A failed AI
  draft call (503) no longer uses up a unit of the daily `ai-draft` quota.
- Ratings and favorites keep correct counts under concurrent taps (no 500 on a double tap).
- `GET /discover` sections and `GET /creators/:username` list quizzes without a `publishedAt`
  last.

## 0.8.1 (2026-11-03)
Hardening found by the new test suite. No new routes and no response-shape changes.
- `POST /leagues/preference` validates its body (`{ enabled?: boolean }`); an unknown field or a
  non-boolean `enabled` is 400 `VALIDATION` (previously `"no"` switched leagues on).
- Auth: `POST /auth/reset-password` locks after 5 wrong codes for 15 min (403 `OTP_LOCKED`,
  shared with the sign-up code counter). `login`, `google/mobile` and `apple/mobile` refuse a
  banned account with 403 `ACCOUNT_SUSPENDED` / `ACCOUNT_SUSPENDED_REASON`. After `logout
  { everywhere: true }`, access tokens issued before it are rejected with 401
  `SESSION_SIGNED_OUT` on every route and at the socket handshake (they used to live until
  expiry). `GET /auth/jwks` and the provider webhooks are no longer rate-limited.
- Socket handshake: an email account that has not verified its address is refused like on
  REST; the `error` event `reason` can now be `email not verified` or `session signed out`.
- `POST /quizzes/:id/plays` is limited to 10 per 10 s and 300 per hour per client (429
  `RATE_LIMITED`). Each answer's `latencyMs` counts as at least 250 ms and at most the item
  timer; the stored `durationMs` (and leaderboard `bestTimeMs`) is clamped server-side.
- Answer checking: an mcq / true_false / drag_bucket item answered without the expected field
  (`optionId`, boolean `value`, bucket) is wrong, and `drag_order` requires an array. ORDER_UP
  documents must use contiguous `orderIndex` values `0..n-1`; anything else is an
  `INVALID_DOCUMENT` problem.
- Invites: an invite addressed to one user (`toUserId`) only admits that user; a single-use
  invite or invite link can be consumed once even under concurrent accepts. Accepting your own
  link is 409 `OWN_INVITE_LINK` and a blocked user gets 403 `USER_BLOCKED` before the
  expiry check.
- `DELETE /push/devices/:token` only removes the caller's own device.
- Payments: a replayed one-time purchase webhook (day pass or one-time plan) is acknowledged
  with 200 and grants nothing more.
- Live: a match that stays PAUSED for 60 s now aborts, as documented. A Showdown player who
  loses a race for the same opponent stays queued and gets a bot after 10 s.
- LiveKit tokens for audio-only participants (spectators, public rooms, video off) no longer
  fail with 500.
- Admin and curation 404s instead of 500: `PATCH /admin/users/:id` (`USER_NOT_FOUND`),
  `PUT /admin/feature-flags/:key` (`NOT_FOUND`), `POST /admin/billing/users/:id/grant-days`
  (`USER_NOT_FOUND`), `PUT /admin/billing/capabilities/:planSlug/:key` (`PLAN_NOT_FOUND`),
  `POST /admin/curation/curators` and `/editors` (`USER_NOT_FOUND`, `SUBCATEGORY_NOT_FOUND`,
  `CATEGORY_NOT_FOUND`). `DELETE /curation/quizzes/:id/pick/:type` with an unknown type is 400
  `VALIDATION`. `GET /search` treats a bad `limit` as 20 (max 50).

## 0.8.0 (2026-11-03)
- AI packs ("surprise me"): `POST /packs/ai { lang?, categoryId? }` builds a themed bundle of
  3–5 quizzes for the caller (`status` READY right away for the rules fallback, PENDING while
  the AI builds it), `GET /packs/ai/:id`, `GET /packs/ai/mine`, `POST /packs/ai/:id/feedback
  { reaction, quizId?, reason? }`. Admin: `GET /admin/ai-packs`, `POST /admin/ai-packs/:id/retract`.
  Errors `AI_PACKS_OFF` (403, flag `ai_packs` is off unless explicitly true), `AI_PACK_PENDING`
  (409). `POST /quizzes/:id/plays` accepts `context: "PACK"` and `packId`; creator analytics
  `byContext` can now contain `PACK`. The `notify` event / push `data.kind` gains `pack_ready` and
  `pack_failed` with `data.packId` and `data.status`. Quizzes generated for a pack are authored by `lamma_ai`,
  carry `isAiGenerated: true`, and open through `GET /quizzes/:id` only for players who received
  them in a pack.
- Locales: `ar` (Modern Standard Arabic) replaces `ar-SA` everywhere (`user.locale`, `quiz.lang`,
  room `lang` / `settings.lang`, `showdown:queue.lang`, every `?lang=`). Legacy `ar-SA` input is
  accepted and stored as `ar`; existing rows were migrated. `room-settings.lang` enum is now
  `ar-EG | ar | en`. Nine fixtures moved from `ar-SA` to `ar` (content unchanged).
- Localization: every server-written text follows the request locale (explicit `?lang=` >
  `user.locale` > `Accept-Language` > `ar-EG`; `Accept-Language` is documented as a global
  header). Error bodies always carry `code` and a localized, displayable `message`, plus
  `locale`, `params?` (the values used in the message), `details?` (validation lines, code
  `VALIDATION`) and `errors?` (structured problems, previously dropped); socket acks and the
  `error` event use the same shape. Every string-only exception now has a specific code
  (`QUIZ_NOT_FOUND`-style); `HTTP_<status>` only appears for bodies without one.
- Catalogue responses add resolved display fields next to the `*Ar`/`*En` pairs: `name` on
  categories, subcategories and maps, `name` + `description` on badges (`GET /me/badges`,
  `badge:unlocked`) and on official modes (`GET /modes`, `match:started.mode`), `title` on daily
  missions, `name`/`description`/`features` on plans. `GET /daily` defaults `lang` to the
  user's locale and mission progress lands on the user's locale.
- Push: `notify` and FCM titles/bodies are rendered in the recipient's `user.locale`. The AI host
  (`match:host_line`, recap) speaks the room `lang`; `settings.hostVoice` is validated against
  `GET /studio/voices` for that `lang` and is used for host audio. The referee `reason` is written
  in the caller's locale. `lang` query parameters are optional enums in the OpenAPI export.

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
