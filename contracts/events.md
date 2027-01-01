# Realtime event catalog (v0.21, as implemented)

Namespace `/game`, WebSocket transport only. Auth: `handshake.auth.token` = access JWT
(refresh tokens are rejected; a banned user is refused with `error { reason: 'banned' }`, and
one banned while connected gets `account:suspended` and is disconnected). On connect the server emits
`hello { userId, serverNow, recovered }`. Socket.IO connection-state recovery is on
(2 minutes): a quick reconnect restores room membership; afterwards call `room:join` again
and use the `match` snapshot in its ack.

Every client → server event takes an ack `(res) => void`:
`{ ok: true, ...data }` or `{ ok: false, error: { code, message, params?, details?, errors? } }`.
`message` is in the socket user's locale (read once at connect; reconnect after changing it);
switch on `code`.
Codes you will meet: `UNAUTHORIZED`, `RATE_LIMITED` (20 events/s, 5 answers/s per socket),
`BAD_REQUEST`, `NOT_HOST`, `ROOM_PRIVATE`, `ROOM_UNAVAILABLE`, `ROOM_FULL`, `MATCH_RUNNING`, `NO_PLAYERS`,
`MODE_NOT_APPLICABLE`, `SHOWDOWN_OFF`, `ROOMS_OFF`, `AFLAM_OFF`, `AFLAM_TEAMS`, `AFLAM_NEEDS_VIDEO`,
`TEAMS_OFF`, `TEAM_EMPTY`, `NOT_CAPTAIN`, `CONTENT_POLICY`, `SUPER_ADMIN_REQUIRED`, `ROOM_NOT_REPORTED`, `ALREADY_IN_ROOM`,
the specific `*_NOT_FOUND` codes, and
`ERROR` for an unexpected server failure.

Match events carry `matchId`, `seq` (monotonic per match) and `serverNow`. Drop any match
event whose `seq` is not greater than the last one you applied; after a reconnect, request
`match:resync` and continue from the snapshot (missed events are not replayed). Exceptions
without `seq`: `match:pending`, `match:bingo_card` and `match:recap`; apply them as they come.

## Client → server

| Event | Payload | Ack data |
|---|---|---|
| `room:join` | `{ roomId }` or `{ code }`, plus `inviteCode?` for private rooms (a player whose join request the host approved joins a private room with `{ roomId }` alone) | `snapshot: RoomState`, `match: MatchSnapshot \| null` (`RoomState.table`, `RoomState.occasion` and each player's `frame` and `celebration` (0.48.0) are how the room is dressed: see "How a room is dressed" below; `RoomState.scheduledRematch` is the auto-rematch countdown in progress, `{ afterMatchId, quizId, modeId, difficulty, startsAt } \| null`: rejoining during it, count down to `startsAt`) |
| `room:leave` | `{ roomId }` | — |
| `room:settings` | `{ roomId, patch: Partial<RoomSettings> }` (host; also accepted: the patch keys flat on the body, `roomId` defaulting to the joined room, and `modeId`/`quizId` for `nextModeId`/`nextQuizId`; turning `autoRematch` off during a countdown cancels it at once with `room:rematch_cancelled` `disabled`; the patch may carry `nextDifficulty: 'EASY' \| 'MEDIUM' \| 'HARD' \| 'RANDOM' \| null`, the start options of the next match `nextItemCount: 1..100 \| null`, `nextItemSeconds: 5..120 \| null`, `nextPartyFlow: 'referee' \| 'table' \| null`, `nextHostPlays: boolean \| null` and `nextAnswerWay: 'choices' \| 'typing' \| null` (0.41.0), and `maxPlayers: null` for no player limit on a plan that allows it) | `settings` |
| `room:kick` | `{ roomId, userId }` (host) | — |
| `room:promote` | `{ roomId, userId, role: 'PLAYER' \| 'SPECTATOR' }` (host) | `role` |
| `room:team` | `{ roomId, team: 0 \| 1 \| null, userId? }` in the lobby: a player takes a side for the next match played in two teams (Aflam, Teams), or leaves it with `null`. `userId` names another player and is the host's only. The room hears `room:teams_changed` | `teams: { userId: 0 \| 1 }` (the room's players who have a side); `BAD_REQUEST` (a side that is not 0, 1 or null; a spectator), `NOT_HOST`, `MATCH_RUNNING`, `JOIN_ROOM_FIRST`, `ROOM_NOT_FOUND` |
| `room:teams` | `{ roomId, action: 'shuffle' \| 'clear' }` (host, in the lobby). `shuffle` deals every player a side at random, the sides level or one apart; `clear` takes everyone off their side. The room hears `room:teams_changed` | `teams`, `teamInfo` (as in `room:teams_changed`); `BAD_REQUEST`, `NOT_HOST`, `MATCH_RUNNING`, `ROOM_NOT_FOUND` |
| `room:team_edit` | `{ roomId, team: 0 \| 1, name?: string \| null, captainId?: userId }` in the lobby, from that side's captain or the host; at least one of `name` and `captainId`. `name` (at most 24 characters after trimming; `null` or empty goes back to the default) names the side; `captainId` (a player of that side) hands the armband over. The room hears `room:teams_changed` | `teams`, `teamInfo`; `NOT_CAPTAIN` (neither that side's captain nor the host), `CONTENT_POLICY` (the name breaks `contracts/content-rules.json`; `errors: [{ rule, code, path: 'name', term?, message }]`), `BAD_REQUEST` (`details`: a name too long, a `captainId` who is not a player of that side, a `team` that is not 0 or 1), `MATCH_RUNNING`, `ROOM_NOT_FOUND` |
| `room:start` | `{ roomId, quizId, modeId, kind?: 'ROOM' \| 'LIVE5', difficulty?: 'EASY' \| 'MEDIUM' \| 'HARD' \| 'RANDOM', itemCount?, itemSeconds?, partyFlow?: 'referee' \| 'table', hostPlays?, answerWay?: 'choices' \| 'typing' }` (host; `difficulty` falls back to `settings.nextDifficulty`, then MEDIUM; see `contracts/difficulty.md`. On a question bank a named level also chooses the round's questions ("Topic rounds in a match" there); with none the round is mixed. The five start options each fall back to their `settings.next…` key, then to the quiz and the mode as written; see "Start options" below. A malformed one answers `BAD_REQUEST` with `details`. **Aflam**: `{ roomId, modeId: 'aflam', targetScore?: 3..30, actSeconds?: 30..300, difficulty? }` with no `quizId`; see "Aflam" below. **Games with no quiz**: `{ roomId, modeId, length?: 'SHORT' \| 'NORMAL' \| 'LONG', set? }` with no `quizId` (`set`, 0.48.0: an extra set of the game, else `settings.nextGameSet`; it needs the host's plan, `PREMIUM_REQUIRED`); see "Games with no quiz" below. **A night** (0.47.0): `{ roomId, modeId: 'evening' }` and nothing else; see "A night of four games" below. Every other mode answers `BAD_REQUEST` (`details: ['quizId is required']`) without one) | `matchId` |
| `room:evening` | `{ roomId, action: 'next' \| 'stop' }` (0.47.0, host). `next`: the next game of the night now, without waiting for its time; `stop`: the night ends here | `matchId` (for `next`); `EVENING_OVER` (there is no next game to start), `NOT_HOST`, `MATCH_RUNNING` |
| `room:ping` | `{ t?, rtt? }` — send your measured RTT so the server credits up to 150 ms on answers (`match:ping` is the same event) | `t, serverNow` |
| `media:state` | `{ roomId, mic, cam }` (UI mirror only) | — |
| `room:react` | `{ roomId?, kind: 'tomato' \| 'heart' \| 'laugh' \| 'zaghrouta', toUserId?: userId \| null }` (0.43.0; any member, spectators too, in the lobby and in every phase of a match; `toUserId` is one other member, `null` or absent the whole room). Six at once, then two a second per connection | `sent`: false when the other player has left or cannot be reached; `REACTIONS_OFF` (the host's `settings.reactions` or the `reactions` flag is off), `RATE_LIMITED`, `BAD_REQUEST`, `ROOM_UNAVAILABLE`, `ROOM_NOT_FOUND` |
| `match:answer` | `{ matchId, itemIdx, seq, answerId: uuid, payload, wager? }` — `seq` is the `phaseSeq` of the QUESTION phase. Party: `wager` is the confidence value for this item (integer 1..itemCount, not yet spent), sent with the answer instead of a `match:wager` before it; ignored on the finale item | `status: 'accepted' \| 'dup' \| 'late' \| 'wrong_phase' \| 'locked' \| 'not_player' \| 'beaten' \| 'bad_wager' \| 'not_captain'`, `serverMs`. Teams: this is the captain locking the team's one answer; anyone else gets `not_captain` and nothing is stored, and a second lock for the same question is a `dup` (see "Teams" below). `bad_wager` (the value is out of range or spent; nothing was stored, send again) comes with `remaining: number[]`. A party answer that carried `wager`, and every answer in the table flow, also returns `wager` (the stake it was scored against) and, on a main item, `remaining` (the values still unspent). Table flow: `peers: [{ userId, payload, wager }]`, the answers already in (absent in a room of more than 12 players). A `dup` returns the same extras for the answer that was stored first |
| `match:suggest` | `{ matchId, itemIdx, seq, payload }` (Teams, during QUESTION; `seq` and `payload` as in `match:answer`; `payload: null` takes the caller's proposal back). A member proposes an answer to their own side; a later proposal replaces the earlier one. Counts in the answer rate limit; a payload over 2048 characters of JSON is `BAD_REQUEST` | `status: 'accepted' \| 'wrong_phase' \| 'not_player' \| 'locked' \| 'team_locked'`. `team_locked`: the side has already answered this question. `locked`: the caller left the app on this question. `wrong_phase` also in a match that is not a Teams match |
| `match:board_move` | `{ matchId, round, symbol }` (Quick Eye), `{ matchId, round, x, y }` (Spot the difference, both 0 to 1 of the photo) `{ matchId, round, card }` (Memory) or `{ matchId, round, text }` (Draw and guess, 0.46.0: a guess, at most 40 characters), during BOARD_PLAY; `round` is the board the move is meant for. See "Games with no quiz" below | `status: 'right' \| 'wrong' \| 'frozen' \| 'taken' \| 'open' \| 'late' \| 'not_player' \| 'not_your_turn' \| 'not_allowed' \| 'close' \| 'refused'`, with `freezeMs` on `wrong` and `frozen`, `spot` on a change found, `pair: boolean \| null` on `open` |
| `match:draw` | `{ matchId, round, lines: InkLine[] }`, `{ matchId, round, undo: true }` or `{ matchId, round, clear: true }` (Draw and guess, 0.46.0; the player who draws, during BOARD_PLAY). Send one at a time, about nine a second, and wait for the ack before the next. See "Draw and guess" below | `status: 'ok' \| 'late' \| 'not_your_turn' \| 'full'` (`full`: the sheet holds no more until a `clear`); `BAD_REQUEST`, `RATE_LIMITED` |
| `match:draw_turn` | `{ matchId, round, action: 'change' \| 'skip' }` (Draw and guess, 0.46.0). `change`: another word, once, for the player who draws and only before the first line. `skip`: that player or the host ends the turn | `status: 'ok' \| 'late' \| 'not_your_turn' \| 'not_allowed'` |
| `match:focus` | `{ matchId, focused: boolean, awayMs? }`: the app went to the background (`focused: false`; send it on the move to hidden, not on inactive, which a call banner or Control Center also causes) or came back (`focused: true`, `awayMs` = how long it was away). See "Leaving the app" below | `leftApp, forfeited`: what the server holds for the caller on the current item (`forfeited` is never true in a party) |
| `match:buzz` | `{ matchId, itemIdx }` (buzzer modes) | `status: 'won' \| 'lost' \| 'wrong_phase' \| 'locked'` |
| `match:wager` | `{ matchId, itemIdx, points }` during ROUND_INTRO/QUESTION before answering (party table flow: also after answering, while QUESTION is open) | `accepted, wager` (the bet as clamped to `min ≤ wager ≤ min(max, max(score, min))`). Party: during QUESTION the confidence pick, an integer 1..itemCount not yet spent (ack adds `remaining: number[]`); during FINALE_WAGER the finale bet, one of `rules.party.finale.bets` (`[0, 10, 20]`; anything else is `accepted: false`). Table flow: after answering, while QUESTION is open, a new unspent value replaces the one sent with the answer; the answer keeps its verdict and is rescored, `remaining` counts the new value as spent, and `match:peer_answer` is sent again with the new `wager`. The value the answer already carries is accepted and changes nothing. From LOCKED on, on the finale item, and for a spent or out-of-range value it is `accepted: false` and the answer keeps its value |
| `match:next` | `{ matchId, phaseSeq? }` (party host) in QUESTION (closes the answers), REVEAL, LEADERBOARD, FINALE_VOTE or FINALE_WAGER, and in the table flow also LOCKED (shows the answer). Send the `phaseSeq` of the phase the button belongs to: when that phase is already over the call does nothing and acks the current phase, so a repeated tap cannot skip a step | `phase` (the phase entered, or the current one for a stale `phaseSeq`); `NOT_HOST`, `BAD_REQUEST` (`details: ['wrong phase']` or `['not a party match']`) |
| `match:end` | `{ matchId }` (host, any mode, in any phase before PODIUM) — stops the match for everyone: it enters ABORTED with `endedBy` set, the scores so far are kept as for an aborted match, and the room goes back to OPEN with every member still in it, so the lobby shows again and the host can start another game | `phase` (`ABORTED`); `NOT_HOST`, `MATCH_NOT_FOUND`, `BAD_REQUEST` (`details: ['wrong phase']` once the match is at PODIUM, ENDED or ABORTED) |
| `match:override` | `{ matchId, itemIdx, userId, isCorrect }` (party host, during that item's REVEAL) — flips a verdict and rescores it: the stake when correct, 0 when wrong, `±bet` on the finale item. In the table flow the host may flip their own row | `points, score` (the player's new values); `NOT_HOST`, `BAD_REQUEST` (`wrong phase`, `no such answer`, and outside the table flow `cannot override your own answer`) |
| `match:aflam_suggest` | `{ matchId, turnIdx }` (Aflam, a player of the side that names the title, during AFLAM_PICK): six other titles, at most three times a turn. The whole side gets the new `match:aflam_suggestions` | `status: 'ok' \| 'limit' \| 'late' \| 'not_picker'`; `ok` comes with `titles` and `reshufflesLeft` |
| `match:aflam_pick` | `{ matchId, turnIdx, titleId }` (one of the titles on offer) or `{ matchId, turnIdx, title, kind?: 'film' \| 'play' \| 'series', origin?: 'arab' \| 'foreign' }` (a title of their own, 2 to 60 characters; `kind` is `film` when absent). The first pick of the side stands | `status: 'picked' \| 'taken' \| 'late' \| 'not_picker' \| 'refused'`; `refused` comes with `reason: 'length' \| 'policy' \| 'unknown_title'`. `taken`: a teammate picked first. `BAD_REQUEST` (`details: ['titleId or title required']`) |
| `match:aflam_guess` | `{ matchId, turnIdx, text }` (a teammate of the actor, during AFLAM_ACT; at most 80 characters; counts in the answer rate limit) | `status: 'correct' \| 'wrong' \| 'late' \| 'not_guesser' \| 'refused'` (`refused` with `reason: 'length' \| 'policy'`). `correct` ends the turn; a `wrong` guess is shown to the room with `match:aflam_guessed` |
| `match:aflam_correct` | `{ matchId, turnIdx, userId? }` (the actor, during AFLAM_ACT): their side said the title aloud. `userId` credits the teammate who said it | `status: 'ok' \| 'late' \| 'not_actor'` |
| `match:aflam_pass` | `{ matchId, turnIdx }` (the actor, during AFLAM_ACT): gives the turn up for no point | `status: 'ok' \| 'late' \| 'not_actor'` |
| `match:aflam_override` | `{ matchId, turnIdx, guessed: boolean }` (host, during that turn's AFLAM_RESULT): puts the result right. The room gets AFLAM_RESULT again with a new `phaseSeq`, `corrected: true` and a full result time | `status: 'ok' \| 'unchanged' \| 'late'`, `scores: [number, number]`; `NOT_HOST`, `BAD_REQUEST` (`guessed` is not a boolean; the turn was a forfeit) |
| `match:vote` | `{ matchId, difficulty: 'EASY' \| 'MEDIUM' \| 'HARD' }` (players, during FINALE_VOTE; a second vote replaces the first) | `accepted` |
| `match:resync` | `{ matchId, lastSeq? }` (`match:sync` is the same event) | `snapshot: MatchSnapshot` |
| `match:media_ready` | `{ matchId, itemIdx }` after preloading the item's media | — |
| `showdown:queue` | `{ lang?: 'ar-EG' \| 'ar' \| 'en', quizId? }` (`lang` defaults to the user's locale; legacy `ar-SA` is read as `ar`) | `queued: true`, `matched?: { roomId, matchId }` |
| `showdown:cancel` | `{}` | `cancelled` |
| `mod:watch` | `{ roomId }` (a super admin only, in a reported room; see "Unseen watch" below) | `snapshot: RoomState` (`me.role: 'OBSERVER'`; a private room's `code` is null), `match: MatchSnapshot \| null`, `until` (ISO time the watch ends), `livekit: { url, token, roomName, identity } \| null` (a hidden, listen-only seat; null without LiveKit); `SUPER_ADMIN_REQUIRED`, `ROOM_NOT_REPORTED`, `ALREADY_IN_ROOM` (the caller plays in that room), `ROOM_NOT_FOUND` |
| `mod:unwatch` | `{ roomId? }` (the room watched now when absent) | — |

`payload` by `input.kind`: typed/handwriting/voice `{ text }`; mcq `{ optionId }`;
true_false `{ value }`; tap_region `{ regionId }` (pool option id for CLICKABLE); drag_order
`{ order: itemId[] }`; drag_bucket `{ assignments: { itemId: bucketId } }`; slider `{ value }`;
point_map `{ lat, lng }`; emoji `{ emoji }`.

## Server → client

| Event | Payload |
|---|---|
| `hello` | `{ userId, serverNow, recovered }` |
| `room:player_joined` | `{ player: RoomPlayer, serverNow }` |
| `room:player_left` | `{ userId, kicked?, serverNow }` |
| `room:presence` | `{ userId, connected: false, serverNow }` (socket dropped; the member stays) |
| `room:host_changed` | `{ hostUserId, serverNow }` |
| `room:info_changed` | `{ title: string \| null, ownerUserId: userId \| null, serverNow }` (0.41.0: the room was renamed, pinned or unpinned. Replace both in `RoomState.room`; `ownerUserId` is null in a room that is not pinned) |
| `room:settings_changed` | `{ settings, occasion, serverNow }` (`occasion`, 0.48.0: what the pack in `nextQuizId` dresses the room for, or `null`; replace `RoomState.occasion`) |
| `room:evening` | `{ roomId, evening: Evening \| null, serverNow }` (0.47.0: the room's night changed; `null`: there is none any more). Replace it whole; see "A night of four games" |
| `room:reaction` | `{ userId, toUserId: userId \| null, kind, serverNow }` (0.43.0: a player threw something at another, or at the whole room. Sent to everyone in the room, the sender included: decoration only, never over the question, and nothing to keep for a reconnect) |
| `room:role_changed` | `{ userId, role, serverNow }` |
| `room:teams_changed` | `{ teams: { userId: 0 \| 1 }, teamInfo: [{ team: 0 \| 1, name: string \| null, color: 'red' \| 'blue', captainId: userId \| null }], serverNow }` (the sides changed: `room:team`, `room:teams`, `room:team_edit`, or a member with a side left, was kicked or became a spectator. Replace the lobby's sides with it. `teamInfo` always has both sides, side 0 first; a null `name` shows the default for its `color`; `captainId` is the captain the side chose while they still sit on it, else its first player by join time, null for a side with nobody. The same values are `RoomState.teams` and `RoomState.teamInfo`) |
| `room:kicked` | `{ roomId }` (to the kicked user) |
| `mod:watch_ended` | `{ roomId, serverNow }` (to an unseen watcher: the room is closed to moderators again. Leave the call and the screen) |
| `room:join_request` | `{ roomId, request: { id, user: { id, name, username, avatarUrl }, createdAt }, pending, serverNow }` (to the room's host: a player asked to come in; `pending` is how many requests now wait. Answer with `POST /rooms/{id}/requests/{requestId}/approve` or `/reject`) |
| `room:join_request_cancelled` | `{ roomId, requestId, pending, serverNow }` (to the host: the player took the request back, or can no longer come in. Drop it from the list) |
| `room:join_request_decided` | `{ roomId, requestId, status: 'APPROVED' \| 'REJECTED', serverNow }` (to the player who asked. Approved: `room:join { roomId }` with no code) |
| `room:closed` | `{ roomId, serverNow }` (the host or an admin closed the room, its last member left, or nobody had been connected to it for 30 minutes. In that last case no member is connected to hear it: the room is gone from `GET /rooms/mine` and `room:join` answers `ROOM_NOT_FOUND`) |
| `room:rematch_scheduled` | `{ roomId, afterMatchId, quizId, modeId, difficulty, startsAt, serverNow }` (settings.autoRematch; show a countdown to `startsAt`; `difficulty` is the room's choice, RANDOM is drawn again at the start) |
| `room:rematch_cancelled` | `{ roomId, reason: 'disabled' \| 'host_away' \| 'not_enough_players' \| 'start_failed', serverNow }` (sent as soon as the cause happens: the host turns `autoRematch` off, fewer than two connected players remain, or the host goes away with no connected player to take over; a host who goes away during the countdown otherwise hands the room over at once (`room:host_changed`) and the countdown goes on) |
| `match:pending` | `{ matchId, roomId, serverNow }` (to each player directly; join the room now) |
| `match:started` | `{ quiz: { id, title, format, itemCount }, mode: { id, slug, name }, rules, difficulty, players: Standing[], itemTimeMs, hostUserId, finale }` (`difficulty` is the resolved level, `EASY \| MEDIUM \| HARD`; `rules` and `itemTimeMs` are the effective ones with the level applied; official mode `name` in the room `lang`; in a party match with `hostPlays` off the host referees and is not in `players`; `finale` says whether a finale question will be played. Aflam: `quiz` is `null`, `players[]` and the snapshot's `standings[]` carry `team` and a player's own titles as `score`, `teams` is `[{ team, score, members: userId[] }]` and the event adds `aflam: { firstTeam, targetScore, scores }`. Teams: `players[]` carry `team` and the event adds `teams: TeamRow[]`, see "Teams" below) |
| `match:phase` | `{ phase, phaseSeq, startedAt, endsAt, itemIdx, roundIdx, itemCount, endedBy? }` (`endedBy` only on ABORTED, and only when the host stopped the match with `match:end`: that host's userId. Go back to the room's lobby then; an ABORTED without it is the pause timer's. Aflam phases carry `aflam`; see "Aflam" below) |
| `match:aflam_suggestions` | `{ turnIdx, titles: [{ id, title, kind, origin }], reshufflesLeft }` (to the players of the side that names the title only: when AFLAM_PICK opens and after each `match:aflam_suggest`) |
| `match:aflam_secret` | `{ turnIdx, title, kind, origin, pickedBy: userId \| null, source: 'list' \| 'typed' \| 'auto' }` (to the side that named the title and to the actor only, when AFLAM_ACT opens. `auto`: nobody picked in time and the server chose. Nobody else gets the title before AFLAM_RESULT) |
| `match:board_move` | A move in a game with no quiz, to the room. `{ round, userId, kind: 'miss', freezeMs }`; `{ round, userId, kind: 'found', spot: { spot, userId, x, y, r }, left, scores }`; `{ round, userId, kind: 'open', card, face }`. Draw and guess (0.46.0): `{ round, userId, kind: 'guess', text }`, a guess that was wrong; `{ round, userId, kind: 'guessed', points, scores }`, never with the word; `{ round, userId, kind: 'changed', letters }`, another word on a clean sheet |
| `match:drawn` | `{ round, lines }`, `{ round, undo: true }` or `{ round, clear: true }` (Draw and guess, 0.46.0): what `match:draw` added, to the whole room, its sender too |
| `match:draw_word` | `{ round, word, canChange }` (Draw and guess, 0.46.0): to the player who draws when the turn opens and after a `change`, and to a player whose guess was right. Nobody else gets the word before BOARD_RESULT |
| `match:aflam_guessed` | `{ turnIdx, userId, text }` (to the room: a typed guess that was wrong) |
| `match:item` | `{ itemIdx, item: SanitizedItem, timeLimitMs, preload: PreloadEntry[], pool?, buckets?, regions?, image?, mapAssetId?, finale?, difficulty? }` (sent in ROUND_INTRO; the party finale item is sent with its QUESTION phase instead, with `itemIdx = itemCount`, `finale: true` and the voted `difficulty`). Each `PreloadEntry` is `{ id, assetId, kind, status, url, variants, width, height, durationMs, attribution }`; `attribution` is the credit the picture's licence asks for, or null |
| `match:answer_count` | `{ itemIdx, answered, total }` (table flow: plus `userId`, the player whose answer just came in. Teams: both numbers count sides, not players) |
| `match:team_suggestion` | `{ itemIdx, team, userId, payload }` (Teams: to the other players of `team` only, when a member proposes with `match:suggest`; `payload: null` means that member has no proposal any more. Replace that member's row by `userId`) |
| `match:team_locked` | `{ itemIdx, team, byUserId }` (Teams: to the room, when a side's captain locked its answer. It never carries the answer) |
| `match:team_answer` | `{ itemIdx, team, byUserId, payload }` (Teams: to the other players of `team` only, with what their captain locked) |
| `match:teams` | `{ teams: TeamRow[] }` (Teams: the table changed outside a reveal: the armband moved, a player joined late, a player was promoted or demoted. Replace the table with it) |
| `match:peer_answer` | `{ itemIdx, userId, payload, wager }` (table flow, rooms of up to 12 players: sent only to the players who have already answered this item, and to a host who referees without playing; never carries a verdict. It can arrive before your own `match:answer` ack, and again for the same player with a new `wager` when they change their value with `match:wager`: replace that player's row by `userId`) |
| `match:answers` | `{ itemIdx, answers: [{ userId, payload \| null, wager \| null }], answered, total }` (table flow: to the room when LOCKED begins, every ranked player with what they sent, `null` for none; replace your list with it. Sent again if an answer that was already on its way is accepted) |
| `match:left_app` | `{ itemIdx, userId, forfeited }` (to the whole room: a player left the app while this item's question was open and before answering; once per player and item. `forfeited`: the question is lost to them, in every match but a party, where the host judges. Show the mark to everyone) |
| `match:buzz_winner` | `{ itemIdx, userId, serverMs }` |
| `match:buzz_released` | `{ itemIdx, lockedOutUserId }` (buzzer: winner answered wrong with lockout enabled; buzz is released for remaining players. Identifies `lockedOutUserId` and must not be interpreted by clients as unconditional removal of a different, newer buzzer winner who may have claimed the buzz in an interleaved steal) |
| `match:player_eliminated` | `{ userId, itemIdx }` (minefield, sudden death) |
| `match:bingo_card` | `{ matchId, size, cells: poolOptionId[], marked, lines, serverNow }` (to each player directly at start, on late join and on promotion; Trivia Bingo only; also in the snapshot as `bingo`) |
| `match:bingo` | `{ userId, itemIdx, lines, marked }` (`marked` is a count here; a player completed a line; the match goes to PODIUM after this item's reveal) |
| `match:player_joined` | `{ userId, name, avatarUrl, role, joinedAtItem, team? }` (late joiner; `team` in an Aflam or Teams match: the side with fewer players) |
| `match:role_changed` | `{ userId, role, joinedAtItem, team? }` (host promoted a spectator or demoted a player mid-match; a promoted player scores from `joinedAtItem` on; `team` as above) |
| `match:reveal` | `{ itemIdx, correct: Reveal, explanation, perPlayer: [{ userId, payload, isCorrect, ms, points, streak, wager? }] }` (`correct` carries `mediaId` when the item has a picture: the PICTURE_BOX box to uncover; `explanation` is only sent here, never in `match:item`; `wager` is the stake in party matches. Teams adds `perTeam: [{ team, byUserId \| null, auto, payload, isCorrect, ms, points, streak }]`, both sides, side 0 first, and `perPlayer[]` is what each member proposed, with `points` and `streak` always 0; see "Teams" below) |
| `match:answer_corrected` | `{ itemIdx, userId, isCorrect, points, score, byUserId }` (party: the host flipped a verdict during REVEAL; `score` is that player's new total) |
| `match:finale_vote` | `{ tally: { EASY, MEDIUM, HARD }, voted, total }` (party: when FINALE_VOTE opens and after every vote; table flow: a vote also carries `userId` and `difficulty`, who cast it and for what) |
| `match:finale` | `{ difficulty, tally }` (party: FINALE_WAGER begins; `difficulty` is the majority vote, a tie with MEDIUM settles there, EASY/HARD settles on HARD, no votes means MEDIUM, then the nearest level with a candidate item) |
| `match:finale_wagers` | `{ wagered, total, userId }` after each bet, then `{ wagered, total, wagers: [{ userId, wager, score }] }` once everyone has bet or the bet time is up (table flow; `wagers` lists every ranked player in standings order, `0` for a player who placed none; from then on bets are closed) |
| `match:leaderboard` | `{ standings: Standing[], teams, roundIdx }` (`teams` is null unless the mode has teams; Teams: `TeamRow[]`) |
| `match:podium` | `{ standings, teams, awards: [{ key, userId, name, value }], xp: { userId: number }, recapPending }` (Aflam adds `aflam: { winnerTeam, scores, turns }`; its award keys are `best_actor` (titles got across), `quick_scene` (milliseconds of the fastest guessed title) and `sharp_eye` (titles named); `recapPending` is false. Teams: `teams` is `TeamRow[]` and the award keys are `team_brain`, `unheard` and `sharpshooter`, see "Teams" below) |
| `match:recap` | `{ recap, awards: [{ name, title }] }` (AI, later; only when configured) |
| `match:host_line` | `{ text, mood, audioUrl \| null }` (the room `lang`, voiced by `settings.hostVoice` or that language's default. `mood` is one of `start`, `correct`, `wrong`, `streak`, `nobody`, `leaderboard`, `podium`, `last_place`, and in a Teams match also `team_correct`, `team_both`, `team_podium`, `draw`) |
| `media:state` | `{ userId, mic, cam, serverNow }` |
| `media:participant` | `{ userId, joined, serverNow }` (from LiveKit webhooks) |
| `media:muted` | `{ byHost, userId \| null, serverNow }` |
| `social:presence` | reserved (friends presence is polled via `GET /social/friends`) |
| `social:invite` | `{ invite: { code, roomId, roomCode, title, fromUser }, serverNow }` |
| `social:friend_request` | `{ from: { id, name }, serverNow }` |
| `social:friend_accepted` | `{ friend, serverNow }` |
| `social:head_to_head_reset` | `{ status, headToHead: HeadToHead, serverNow }` (0.40.0, handoff section 12.2; to the other player of the pair when something changes about a reset of their record. `status`: `REQUESTED` (they agreed to a reset and wait for you: `headToHead.reset.byMe` is false), `RESET` (they agreed to the reset you asked for: the record is zeros and `since` is now), `DECLINED` (they said no to yours) or `WITHDRAWN` (they took theirs back). `headToHead` is the same object `GET /social/head-to-head/{userId}` answers for the sender, as the receiver sees it: `user` is the sender. Replace what you hold for that player with it) |
| `subscription:changed` | `{ planSlug, status, until?, serverNow }` to the user whose plan changed: a purchase, a renewal, auto-renew turned off or on, a failed payment, expiry, a transfer to or from another account, granted or refunded pass days. `status` is `ACTIVE`, `CANCELLED`, `PAST_DUE` or `EXPIRED`; `until` is when paid access ends, absent when there is none. Read `GET /subscription/me` again: this event says that something changed, not what the user may do. |
| `showdown:matched` | `{ roomId, code, quizId, opponent, isBot, serverNow }` |
| `moderation:warning` | `{ warning: { id, reason, createdAt }, warningCount, serverNow }` (to a warned player: show `reason` in a dialog that only "I understand" closes, which sends `POST /me/warnings/{id}/ack`. `warningCount` counts every warning the account has had. Offline, the player gets a `moderation_warning` push instead and reads it from `GET /me/warnings`) |
| `account:suspended` | `{ reason, serverNow }` (the account was banned; the socket is closed right after. Sign out on the device and show the ban with `reason`; every request now answers 403 `ACCOUNT_SUSPENDED_REASON`) |
| `notify` | `{ kind, title, body, data, serverNow }` (`title`/`body` in the recipient's locale; push delivered over the socket while online; `kind` is one of `invite`, `room_opened_by_friend`, `match_starting`, `friend_request`, `friend_accepted`, `friend_joined_app`, `pack_ready`, `pack_failed`, `quiz_approved`, `quiz_declined`, `moderation_warning` (`data: { warningId }`; the text does not say why), `join_request` (to a host, `data: { roomId, requestId }`), `join_request_approved` (`data: { roomId }`), `room_call` (0.41.0; `data: { roomId, roomCode }`: somebody is in a pinned room of yours and wants to play), `head_to_head_reset_request` and `head_to_head_reset_done` (`data: { userId }`, the other player; section 12.2 of the handoff), `generic`) |
| `badge:unlocked` | `{ badges: [{ slug, level, name, description, nameAr, nameEn, icon, xpReward }], xpGain, serverNow }` (`name`/`description` in the user's locale) |
| `progress` | `{ streak, missions, xp, serverNow }` after a live match |
| `server:restart` | `{ inSeconds, serverNow }` — reconnect with backoff |
| `error` | `{ code, message, reason?, banReason? }` (`message` localized from the handshake `Accept-Language`; `reason` is the English cause: `missing token`, `refresh token`, `user unavailable`, `email not verified`, `session signed out`, or a JWT error, all with `code: 'UNAUTHORIZED'`; or `banned`, with `code` `ACCOUNT_SUSPENDED` or `ACCOUNT_SUSPENDED_REASON` and `banReason: string \| null`: show the ban, do not retry) |

## Rooms on home and join requests

`GET /rooms/lobby` (flag `room_lobby`) lists open public rooms and the private rooms whose
host left `settings.listed` on (the default). A private room's code is never in the list, and
`RoomState.room.code` is `null` for a private room read by someone who is not in it. Each item's
`access` says what to show: `OPEN` join directly, `MEMBER` open it, `REQUEST` ask
(`POST /rooms/{id}/requests`), `PENDING` waiting (cancel with
`DELETE /rooms/{id}/requests/mine`), `APPROVED` join with `room:join { roomId }`, `REJECTED`
turned down in the last ten minutes. The host sees the waiting requests in
`RoomState.joinRequests` (empty for everyone else; a host who takes over after a migration
sees them too) and live through `room:join_request` and `room:join_request_cancelled`. A kick
turns the player's approval into a refusal; closing the room expires every request.

## Unseen watch (moderators)

A super admin (`GET /auth/me` → `isSuperAdmin`) may watch an open room, private and unlisted ones
included, with `mod:watch`, only when a player has reported it (`ROOM_NOT_REPORTED` otherwise; a
report by the team does not count): within 2 hours of the report, for 30 minutes from the first
watch or until the report is closed, when `mod:watch_ended` is sent. The socket then hears every event sent to the room, as a
spectator does, but is no member: it is not in `RoomState.players` or `spectators`, nobody gets
`room:player_joined`, `room:presence` or `media:participant` for it, and anything it sends that
needs membership is refused. Payloads sent to one side only (team proposals and locks, the
Aflam title) do not reach it. The LiveKit token in the ack subscribes only and joins `hidden`,
so the call lists it to nobody; its identity starts with `watch-`, never the user id.
`room:join` into another room, `room:leave`, `mod:unwatch` and a disconnect each end the watch,
silently. Every watch is written to the audit log.

## Phases and timing

```
STARTING(3s; 8s for Showdown) → ROUND_INTRO(3s, or up to 8s for an item with a picture, a sound or a
  video; ends as soon as everyone sent media_ready)
  → QUESTION(itemTimeMs) → LOCKED(250ms) → REVEAL(4s) → … → LEADERBOARD(5s, every 5 items)
  → … → PODIUM(15s) → ENDED
Side states: PAUSED (no connected players, aborts after 60s) → ABORTED; the host's match:end → ABORTED from any phase before PODIUM

Party (rules.party.enabled):
STARTING → ROUND_INTRO → QUESTION(itemTimeMs; ends early when every player answered or the host
  sends match:next) → LOCKED → REVEAL(host-paced: until match:next, at most reviewSeconds)
  → [LEADERBOARD every 5 items, host-paced the same way] → … → after the last REVEAL:
  FINALE_VOTE(voteSeconds, or until everyone voted / match:next)
  → FINALE_WAGER(wagerSeconds, or until everyone bet / match:next)
  → QUESTION(the finale item, itemIdx = itemCount, no ROUND_INTRO) → LOCKED → REVEAL(host-paced)
  → PODIUM → ENDED
The finale item is one of the played quiz's own items the match did not draw; when it played
them all, an item of another published quiz of the same category, format and language.
Without a finale item (rules.party.finale.enabled false, or none of those exists): last REVEAL →
PODIUM.

Party, table flow (rules.party.flow === 'table'): every step after the question waits for the host.
STARTING → ROUND_INTRO → QUESTION(itemTimeMs; ends early when every player answered or on match:next)
  → LOCKED(host-paced: everyone sees every answer until match:next, at most reviewSeconds)
  → REVEAL(host-paced) → LEADERBOARD(after every item, host-paced) → … → after the last LEADERBOARD:
  FINALE_VOTE → FINALE_WAGER(wagerSeconds, or until everyone bet / match:next)
  → FINALE_WAGER again (a new phaseSeq; the bets are shown and closed, host-paced)
  → QUESTION(the finale item) → LOCKED(host-paced) → REVEAL(host-paced) → PODIUM → ENDED
Without a finale item: last REVEAL → PODIUM.

Aflam (rules.aflam.enabled): no quiz and none of the phases above between STARTING and PODIUM.
STARTING(3s) → per turn: AFLAM_PICK(pickSeconds, 45; ends at the first pick)
  → AFLAM_ACT(prepMs 5s to read the title, then actSeconds, 120; ends at a correct guess,
    the actor's match:aflam_correct or match:aflam_pass, or on time)
  → AFLAM_RESULT(resultSeconds, 8; again from the start after a host's match:aflam_override)
  → the next turn, the sides alternating … → PODIUM(15s) → ENDED
After a pause: STARTING(5s, aflam.resumed) → the interrupted turn again from AFLAM_PICK.

Games with no quiz (rules.board): none of the phases above between STARTING and PODIUM.
STARTING(3s) → per board: BOARD_PLAY(playSeconds, plus readyMs for a photo; ends as soon as the
  board is settled) → BOARD_RESULT(resultSeconds) → the next board … → PODIUM(15s) → ENDED
After a pause: STARTING(5s) → the interrupted board again.
```

- `itemTimeMs` = `rules.timer.seconds × 1000` for per-item modes, otherwise the quiz timer
  divided by the item count, clamped to 8–30 s. Count down locally from `endsAt`.
- QUESTION ends early when every active player answered, when the buzz winner answers
  correctly (buzzer), or when the first correct answer lands (Showdown: the other player's
  later correct answer is acknowledged as `beaten` with 0 points).
- Minefield: wrong answers cost lives; at 0 the player is eliminated (spectates). Sudden
  death: one wrong answer eliminates. Wager: send `match:wager` before answering.
- Host migration: if the host socket is gone for 15 s the earliest connected player becomes
  host (`room:host_changed`); during an auto-rematch countdown that happens at once.
- A pinned room (`RoomState.room.ownerUserId` set, 0.41.0) is run by its owner whenever they are
  in it, between matches; while they are away, by the earliest player there, a spectator too. When
  the last one leaves it is emptied, not closed.
- Party: with `hostPlays` off the host is the referee (match role SPECTATOR, absent from the
  standings, `not_player` on answers) and keeps host control through `match:next` and
  `match:override`; after host migration the new host both plays and referees. Each player
  spends the confidence values 1..itemCount once each: pick with `match:wager` during QUESTION,
  then answer. Correct `+pick`; wrong scores 0 and the value stays spent. A player who never
  answers still spends the current pick (or the lowest unused value) for 0 points, and an answer
  without a pick uses the lowest unused value. Streaks stay 0. In FINALE_WAGER the bet is
  one of `rules.party.finale.bets` (`[0, 10, 20]`); the finale answer scores `±bet`, and a player
  who bet and sends no answer loses the bet too (`−bet` at REVEAL), so scores may go negative.
- Start options (`room:start`, or the room settings `nextItemCount`, `nextItemSeconds`,
  `nextPartyFlow`, `nextHostPlays`, `nextAnswerWay`, which an auto-rematch reads again; `ROOM`
  matches only):
  `itemCount` plays that many of the quiz's items, drawn at start (the authored order is kept
  unless the mode or the quiz shuffles; more than the quiz has plays them all; Trivia Bingo
  always plays the whole quiz), and `match:started.quiz.itemCount`, `match:phase.itemCount` and
  the party values `1..itemCount` follow it. `itemSeconds` replaces the seconds of a per-item
  timer, whatever the level made of them; other timers ignore it. `partyFlow` and `hostPlays`
  set `rules.party.flow` and `rules.party.hostPlays` of a party mode; other modes ignore them.
  `answerWay: 'typing'` sets `rules.answerWay` for the whole match: a client shows no choices for
  a question whose choices are all words, takes text, and sends the `optionId` that text names,
  or the text when it names none (a miss). Questions of pictures, maps, order and the like are
  answered as ever. Trivia Bingo and Showdown always show the choices.
  The result is in `match:started.rules` and the snapshot `rules`: read the flow from there. A
  match that opts into nothing plays the mode exactly as written (no `flow` key).
- Party, table flow (`rules.party.flow === 'table'`; everything in this bullet is absent from
  any other match): send the value with the answer (`match:answer.wager`). Until answers close
  the player may move it to another unspent value with `match:wager` (same `itemIdx`): the answer
  keeps its verdict, its points follow the new value, and the players who see answers get
  `match:peer_answer` again. While the question is open everyone learns who has answered
  (`match:answer_count.userId`), and a player who has answered also sees what the others sent
  (`peers` in the ack, then `match:peer_answer`).
  LOCKED waits for the host: `match:answers` gives everyone the full list, and from 250 ms into
  it a late answer is acked `late`. The host shows the answer with `match:next` (REVEAL), may
  flip any row including their own, moves to the scores with `match:next` (LEADERBOARD after
  every item, the last one included) and on with `match:next` again. Totals come from
  `match:leaderboard`, `match:answer_corrected.score` and `match:podium`; the points an item
  moved are `match:reveal.perPlayer[].points`. In the finale every vote names its voter, bets
  are counted with `match:finale_wagers`, then shown and closed, and the host opens the finale
  question with `match:next`. A silent finale row in `match:reveal` carries the bet as `wager`
  and `points: −bet` (both flows, 0.37.0). A pause taken in LOCKED, REVEAL or LEADERBOARD resumes in that phase.
- Leaving the app (`match:focus`): a player whose app goes to the background while the current
  question is open (QUESTION), and who has not answered it, has left the app on that item. The
  room hears `match:left_app` once. In every match but a party the question is lost to them: the
  answer acks `locked`, the snapshot's `myLockedOut` is true, a buzzer they held is released
  (`match:buzz_released`), and the question closes early when nobody else may still answer. In a
  party nothing is taken: the event still goes to the whole room, so show the mark beside the
  player to everyone at the table, not only the host, and let the host judge. Leaving during
  ROUND_INTRO, LOCKED, REVEAL or after answering changes nothing, and coming back changes nothing
  on its own. When the `focused: false` never arrived (the socket was already down), the
  `focused: true` with `awayMs` counts if the absence began after the question opened.
- A host who leaves the room with `room:leave` hands a running match over at once, with the
  room (`room:host_changed`); a host whose socket drops is still replaced after 15 s.
- `MatchSnapshot` (from `room:join`, `match:resync`, `GET /api/matches/:id`) carries
  `seq, phase, phaseSeq, questionSeq, startedAt, endsAt, itemIdx, roundIdx, itemCount, kind,
  quizId, modeId, difficulty, item, reveal, myAnswer, answered, standings, teams, players, rules,
  itemTimeMs, hostUserId, bingo, buzzWinner, myLockedOut, leftApp` plus the format extras (`pool, buckets, regions, image, mapAssetId`), `players[].lives` (persisted integer remaining lives when minefield is enabled, else `null`), and, for party matches, `picksUsed` (the values the caller has spent), `myWager`,
  `myVote` and `finale: { tally, voted, total, difficulty } | null`; `buzzWinner` is the active winner's user ID during Buzzer `QUESTION` (else `null`); `myLockedOut` indicates whether the requesting user is locked out (by a buzzer lockout or by leaving the app); `leftApp` lists the players who left the app during the current item (`[]` outside an item); when `itemIdx === itemCount`
  the snapshot `item` is the finale item.
- Table flow snapshots add what each screen needs after a reconnect: `answeredIds` (who has
  answered the current item); `total` (how many answers the item waits for, the same number as
  `match:answer_count.total`); `peerAnswers: [{ userId, payload, wager }]` (the answers in, the
  caller's own included: during QUESTION only for a caller who has answered, to everyone in
  LOCKED and REVEAL, otherwise `[]`); `lastReveal: { itemIdx, correct, explanation, perPlayer }
  | null` (the same rows as `match:reveal`, corrections applied, during REVEAL, LEADERBOARD,
  PODIUM and ENDED); `myPicks: [{ itemIdx, pick, isCorrect }]` (every value the caller has
  spent; `isCorrect` is `null` for a value spent in silence and for the item whose answer is
  not shown yet); and inside `finale`: `votes: { userId: difficulty }`, `wagered` (how many
  have bet) and `wagers: [{ userId, wager, score }] | null` (`null` until the bets are shown).
  Before REVEAL `myAnswer` is `{ answerId, payload, serverMs, wager }` only: the verdict is the
  host's to show. Reset your event filter with the snapshot's `seq`.

## Aflam

«أفلام» (film charades, «بدون كلام»): two sides; the other side names a title in secret, one
player acts it on camera without a word, their own side guesses. Official mode `aflam`
(`rules.aflam = { enabled, targetScore, pickSeconds, actSeconds, resultSeconds, hints }`, with
`rules.team.enabled`). The mode is listed by `GET /modes` and the game can be started only while
the public flag `aflam` is on (`GET /feature-flags`; it is on when the server's switch is on and
its video calls are configured); otherwise `room:start` answers `AFLAM_OFF`.

- **Before the start.** The room needs video (`settings.videoEnabled`, else `AFLAM_NEEDS_VIDEO`).
  Players take sides with `room:team`; at the start a player with no side goes to the smaller
  one. Each side needs two connected players (`AFLAM_TEAMS`). `targetScore` and `actSeconds`
  fall back to `settings.nextTargetScore` / `settings.nextActSeconds`, then to the mode
  (10 points, 120 seconds). `difficulty` chooses how well known the suggested titles are. The
  side that plays first is drawn (`aflam.firstTeam`). There is no auto-rematch.
- **`match:phase.aflam`.** Every Aflam phase but STARTING carries `turnIdx` (also `itemIdx`;
  `roundIdx` is `floor(turnIdx / 2)`, `itemCount` is 0), `team` (the side on stage),
  `actorUserId`, `pickingTeam`, `scores: [side 0, side 1]` and `targetScore`. AFLAM_ACT adds
  `prepMs` (the actor reads the title for that long; the stage time `actSeconds` starts after
  it, and `endsAt` covers both) and `hint: { kind, origin, words } | null` (what the guessers
  may know; null when `rules.aflam.hints` is off). AFLAM_RESULT adds `title, kind, origin,
  source, pickedBy, outcome: 'guessed' | 'timeout' | 'passed' | 'forfeit', guessedBy: userId |
  null, ms` (time on stage), and after a host's correction `corrected: true, overriddenBy`.
  STARTING carries `aflam` only after a pause: `{ resumed: true, scores, targetScore }`.
- **A turn.** The actor is the connected player of the side who has acted least (their seat
  breaks a tie). The other side gets `match:aflam_suggestions`; any of its players picks or
  types a title (`match:aflam_pick`), and with no pick in time the server chooses one of the
  six on offer. A typed title that breaks the content rules (`contracts/content-rules.json`) is
  `refused` (`policy`). The title then goes to that side and the actor
  (`match:aflam_secret`); teammates guess aloud (the actor confirms with
  `match:aflam_correct`) or in writing (`match:aflam_guess`, checked by the server with the
  Arabic folding of `answer-match.md` and one typo forgiven). A guessed title is one point for
  the side; time up, a pass and a forfeit are none. A side with nobody connected to act
  forfeits its turn, and so does an actor who stays disconnected for 15 seconds on stage.
- **The call.** While a player acts, the server takes their microphone in the call and gives
  it back when the turn ends: their LiveKit permission becomes camera-only (the SDK reports it
  as a permissions update on the local participant), and a call token they ask for in that
  time is camera-only too (`canPublishSources: ['camera']`). The actor may publish their camera
  at `policy.stageVideoHeight` (720, from `POST /rooms/{id}/livekit/token`) whatever their
  plan, and goes back to `policy.maxVideoHeight` when the turn ends.
- **Winning.** The match ends when a side holds `targetScore` and both sides have played the
  same number of turns; level on points at that moment, each side plays once more. A match
  whose last six turns nobody touched (no pick, no guess, no tap) is aborted.
- **Results.** `match:podium.aflam = { winnerTeam: 0 | 1, scores, turns: [{ turnIdx, team,
  actorUserId, title, source, outcome, guessedBy, ms }] }`. `standings[].rank` is 1 for the
  winning side and 2 for the other; `score` is the titles that player got across as an actor.
  XP: 20 for playing, 30 more for winning, 5 per title got across, at most 100.
- **Snapshot.** The common keys are the ones every match has (`quizId` and `item` are null,
  `itemTimeMs` is the stage time) plus `aflam: { firstTeam, targetScore, scores, winnerTeam,
  myTeam, myPart: 'actor' | 'guesser' | 'picker' | 'watcher' | null, turn: { turnIdx, team,
  actorUserId, pickingTeam } | null, prepMs, hint, secret, suggestions, result, turns }`.
  `secret` (the `match:aflam_secret` fields) is set only for the actor and the side that named
  the title, during AFLAM_ACT; `suggestions: { titles, reshufflesLeft }` only for that side
  during AFLAM_PICK; `result` (the AFLAM_RESULT fields) during AFLAM_RESULT; `turns` lists the
  finished turns. A spectator is a `watcher`; a player who joins late is seated on the side
  with fewer players and has that side's part at once.

## How a room is dressed

Looks only (0.48.0): nothing here changes what a player may do or how anyone scores, and each part is
`null` while its flag is off. A client draws the keys it knows and ignores the rest.

- `RoomState.players[].frame` (around their picture) and `.celebration` (what everyone sees when they
  win a game), `RoomState.table` (what the room is laid on: the host's): keys from `GET /decor`, flag
  `coins_store`. They are read when the state is: a player who changes one in the middle of a room is
  seen with it from the next snapshot on.
- `RoomState.occasion`: `{ quizId, occasion: 'birthday' \| 'wedding' \| 'graduation' \| 'farewell' \|
  'gathering', name, photoUrl }`, flag `occasion_kit`: the pack in `nextQuizId` was made for this day
  and this person. Only for whoever is in the room (`null` in `GET /rooms/:id` for anyone else).
  `photoUrl` lasts an hour and may be `null`; never put it in a picture that leaves the room.

## Games with no quiz

Four games played on a board everyone sees (`rules.board = { game, target, playSeconds,
resultSeconds }`), started while the game's flag is on (else `BOARD_OFF`) with two connected
players or more (else `BOARD_PLAYERS`). `length` falls back to `settings.nextBoardLength`, then to
NORMAL, and sets `target`:

| `game` | `target` | SHORT, NORMAL, LONG | `playSeconds` |
|---|---|---|---|
| `quick-eye` | points that win | 5, 10, 15 | 30 a deal |
| `spot-the-difference` | photos | 2, 3, 5 | 90 a photo |
| `memory-pairs` | pairs on the table | 6, 8, 10 | 25 a turn |
| `draw-and-guess` (0.46.0) | the fewest drawings | 4, 8, 12 | 80 a drawing |

- **`match:phase.board`** is on BOARD_PLAY and BOARD_RESULT: `{ game, round, scores: { userId:
  points }, readyMs, … }`, where `round` is also `itemIdx`. BOARD_RESULT adds the answer.
- **Quick Eye** («العين السريعة»): `cards: [string[8], string[8]]`, two cards of emoji with exactly
  one in common. The first `match:board_move` with it takes the point and ends the deal; a wrong
  one makes that player wait 2 seconds (`freezeMs`; taps meanwhile answer `frozen`). BOARD_RESULT
  adds `shared` and `winner: userId | null`. The first to `target` wins.
- **Spot the difference** («الفرق فين؟»): `photo: { id, width, height, alt, media: [PreloadEntry,
  PreloadEntry] }` (the photo and its edited copy, the same but for five places), `total: 5`,
  `photos`, `found: [{ spot, userId, x, y, r }]`. Load both in the first `readyMs` (4000); a tap
  before that is `not_allowed`. A change belongs to the first who taps it on either picture;
  `taken` is a change somebody has already found; a wrong tap waits 3 seconds. `x` and `r` are
  fractions of the width, `y` of the height. The places not found are never sent before
  BOARD_RESULT, which adds `spots`.
- **Memory** («كروت الذاكرة»): `cards: [{ face: { kind: 'picture', art, name } | { kind: 'clue', text } |
  null, takenBy: userId | null }]`, `turn: userId`. A picture goes with its riddle. The player in
  turn turns two cards over; a pair stays open, scores, and plays again, and anything else passes
  the turn on, as does time. A closed card's `face` is null: what is under it is never sent.
  BOARD_RESULT adds `pair`.
- **Draw and guess** («ارسم وخمّن», 0.46.0): `drawer: userId`, `turns` (the drawings of the match:
  `target`, rounded up so that everyone draws as often),
  `letters: number[]` (how long each part of the word is), `guessed: { userId: points }`. The word
  goes to `drawer` alone, in `match:draw_word`. Anyone else sends guesses as `text`, in Arabic or
  English, whatever the spelling (the answer normaliser): `right` takes 3 points, 2 for the second
  player and 1 for each one after, and a point for the drawer, 3 a drawing at most; `close` is a
  letter or two away and is told to its sender only; `refused` is a text the room may not see;
  anything else is shown to the room as `kind: 'guess'`. The turn ends when everyone connected has
  it, at the time, or on `match:draw_turn` `skip`. BOARD_RESULT adds `word`.
  A drawing is a list of `InkLine = { id, c, w, p }` on a square of 1000 by 1000: `id` numbers the
  player's lines from 1, `c` 0 to 7 is a colour (`#1b1b1b #d8345f #e8821e #f2c230 #2c9a4b #2a6fdb
  #8a5a34` and the rubber, `#ffffff`, on white paper), `w` 0 to 2 a width (8, 18 or 42), `p` is
  `x, y, x, y…`. A piece with the id of the last line goes on with it. At most 8 lines and 600
  numbers in one `match:draw`; at most 1500 ops and 24000 numbers on a sheet.
  The snapshot's `board` adds `lines`, the sheet as it is, and for whoever may know it `word` (and
  `canChange` for the drawer).
- **Ends.** At the target, after the last photo or drawing, or when the table is clear. Equal points share a
  `rank`, so more than one player can be first. Four boards in a row nobody touches abort the
  match. XP: 5 for playing, 4 a point, 15 for winning, at most 100. There is no auto-rematch.
- **Snapshot.** The common keys (`quizId` and `item` are null, `itemTimeMs` is `playSeconds`) plus
  `board` as in the phase (with the answer during BOARD_RESULT) and `myFreezeMs`, what is left of
  the caller's wait.

## A night of four games

«سهرة» (0.47.0, flag `room_evening`): the host presses once and four short games follow one
another, with one table through them. `room:start { roomId, modeId: 'evening' }` picks four of
the games that are on (both kinds of the shelf; the same game twice only when fewer than four
are on) and starts the first. It answers `EVENING_OFF` with the flag off or fewer than two games
on, and `BOARD_PLAYERS` with fewer than two connected players.

Each game is an ordinary match with its own `match:started`, phases and podium, in its shortest
version (`SHORT`, or 5 questions). What is added is the night:

`Evening = { id, state, idx, games: [{ key, matchId, places }], table, nextAt, waiting }`, sent in
`room:evening` at every change and in `RoomState.evening` (null when there is none).

- `state`: `playing` (game `idx` is on); `between` (game `idx` starts by itself at `nextAt`, a
  server time: 20 seconds after a podium, 8 after a game the host ended); `waiting` (it starts
  when the host sends `next`; `waiting` says why: `not_enough_players` or `start_failed`); `done`
  (`idx` is 4).
- `games[].places`: null until that game is over, then `[{ userId, score, place, points }]`, empty
  for a game the host ended. `points` are 5, 3, 2 and then 1 by place, whatever the scores were;
  a player who scored nothing takes none, and equal scores share a place.
- `table`: `[{ userId, name, avatarUrl, points, wins, place }]`, in order; `wins` part players level
  on points. It is the server's: never add it up in the app.
- There is no auto-rematch inside a night. Any other `room:start` puts the night away, and so does
  a game everyone left. `stop` keeps the table if a game was played, and a game that is on when
  the host stops still counts.

## Teams

Two teams answer a quiz together: every member proposes, only teammates see it, and the captain
locks the team's one answer. Official mode `teams` (`rules.team = { enabled: true, size: 2,
answer: 'captain' }`, a per-item timer of 30 seconds, every quiz format). A mode is a Teams mode
when `rules.team.enabled && rules.team.answer === 'captain'`; a missing `answer`, or `'each'`,
is the older team rule where players answer alone and a team's score is the sum of its
members' (`teams: [{ team, score, members }]`). Teams modes can be built by creators and can be
started only while the public flag `team_play` is on (`GET /feature-flags`); otherwise
`room:start` answers `TEAMS_OFF`. `GET /modes` lists the creators' ones and leaves the official
one out, for the apps that cannot play it: read it from `GET /modes/teams`. They are live only
(`MODE_LIVE_ONLY` for a solo play) and room matches only.

- **Sides.** Side 0 is `red`, side 1 is `blue` (`color` is the only thing the server says
  about the look). Players take a side with `room:team`, the host places anyone, deals with
  `room:teams` `shuffle` or empties with `clear`. The first player of a side is its captain
  until the side hands the armband over with `room:team_edit`, which also names the side. At
  the start a player with no side goes to the smaller one, players who are connected first.
  Each side needs at least one connected player (`TEAM_EMPTY`). The sides stay the room's for
  the next match.
- **`TeamRow`.** `{ team: 0 | 1, name: string | null, color: 'red' | 'blue', captainId: userId |
  null, score, rank: 1 | 2, streak, members: userId[] }`. Always both sides, side 0 first;
  `members` are the side's players in seat order. `rank` is 1 for the side ahead (points, then
  best streak, then right answers, then less time on them) and 1 for both when nothing
  separates them. Sent in `match:started.teams`, `match:teams`, `match:leaderboard.teams`,
  `match:podium.teams` and the snapshot's `teams`. `standings[]` (and
  `match:started.players[]`) list the players with their team's `score`, `rank` and `streak`:
  nobody scores alone.
- **A question.** The phases and their times are the common ones. During QUESTION a member
  sends `match:suggest`; the other players of the side get `match:team_suggestion`. The
  captain sends `match:answer`: it is final, the room gets `match:team_locked` (who locked,
  never what), the teammates get `match:team_answer` (what). `match:answer_count` counts sides.
  The question closes as soon as every side that still has a connected player who may answer
  has locked. A lock that arrives within LOCKED is still taken, as for any answer.
- **No lock.** When answers close, a side that did not lock is held to the answer most of its
  members proposed (typed text is compared as `answer-match.md` folds it); level answers go to
  the captain's, else to the one proposed first. It is scored at the slowest speed
  (`ms = itemTimeMs`) and marked `auto: true`. A side with no proposal scores nothing and its
  streak ends.
- **Reveal.** `match:reveal.perTeam[]` has each side's answer: `byUserId` (who locked it, or
  whose proposal was sent; null for a side with none), `auto`, `payload`, `isCorrect`, `ms`,
  `points` (what the side made on this item) and `streak` (the side's streak after it).
  `perPlayer[]` has one row per player with what they proposed (`payload: null` for nothing),
  whether it was right, and `points: 0`, `streak: 0`. A captain's lock is also their proposal.
- **The captain away.** A captain whose socket drops, who leaves the app while the question is
  open, or who is made a spectator, hands the armband to the next connected teammate in seat
  order at once (`match:teams`); with nobody to take it, it stays, and the next question
  gives it to a teammate who is there. It does not go back by itself.
- **Leaving the app** during an open question before the side has answered costs that member
  their say on it (`match:left_app` with `forfeited: true`, `match:suggest` → `locked`); their
  proposal is withdrawn (`match:team_suggestion` with `payload: null`).
- **Late players.** A player who joins during the match, or a spectator the host promotes, is
  seated on the side with fewer players (`match:player_joined.team` /
  `match:role_changed.team`, then `match:teams`).
- **Podium.** `standings[].score` and `rank` are the team's, `xp` is the usual formula on the
  team's points, the same for every member. A level match is a draw: both sides have `rank` 1.
  Awards: `team_brain` (the most right proposals, at least two; `value` is their number),
  `unheard` (right most often while their team's answer was not; `value` is how often) and
  `sharpshooter` (the highest share of right proposals among players with at least three;
  `value` is the percent).
- **Snapshot.** The common keys, with `teams: TeamRow[]`, `standings` as above and `answered`
  counting sides, plus `myTeam: 0 | 1 | null` (null for a spectator), `teamsLocked: (0 | 1)[]`
  (the sides that have answered the current question), `teamSuggestions: [{ userId, payload }]`
  (the caller's own side only, the caller's included), `teamAnswer: { byUserId, auto, payload,
  serverMs } | null` (the caller's side's answer; `isCorrect` and `points` are added during
  REVEAL) and `teamReveal: { perTeam, perPlayer } | null` (the `match:reveal` rows, during
  REVEAL). `myAnswer` is always null. A question asked again after a pause keeps the answers
  it had: `match:team_locked` and `match:team_answer` are sent again after its `match:item`.
- **The call.** While QUESTION is open each team talks in private; from LOCKED on the room is
  one call again. The server does not move anybody: every client hides its own microphone
  from the players who are not on its side, through LiveKit's track subscription permissions
  (enforced by the LiveKit server for what that client publishes), and opens it again when the
  phase changes. The participant identity in the call is the userId. See the app handoff for
  the calls.
