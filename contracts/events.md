# Realtime event catalog (v0.14, as implemented)

Namespace `/game`, WebSocket transport only. Auth: `handshake.auth.token` = access JWT
(refresh tokens are rejected; banned users are disconnected). On connect the server emits
`hello { userId, serverNow, recovered }`. Socket.IO connection-state recovery is on
(2 minutes): a quick reconnect restores room membership; afterwards call `room:join` again
and use the `match` snapshot in its ack.

Every client → server event takes an ack `(res) => void`:
`{ ok: true, ...data }` or `{ ok: false, error: { code, message, params?, details?, errors? } }`.
`message` is in the socket user's locale (read once at connect; reconnect after changing it);
switch on `code`.
Codes you will meet: `UNAUTHORIZED`, `RATE_LIMITED` (20 events/s, 5 answers/s per socket),
`BAD_REQUEST`, `NOT_HOST`, `ROOM_PRIVATE`, `ROOM_FULL`, `MATCH_RUNNING`, `NO_PLAYERS`,
`MODE_NOT_APPLICABLE`, `SHOWDOWN_OFF`, `ROOMS_OFF`, the specific `*_NOT_FOUND` codes, and
`ERROR` for an unexpected server failure.

Match events carry `matchId`, `seq` (monotonic per match) and `serverNow`. Drop any match
event whose `seq` is not greater than the last one you applied; after a reconnect, request
`match:resync` and continue from the snapshot (missed events are not replayed). Exceptions
without `seq`: `match:pending`, `match:bingo_card` and `match:recap`; apply them as they come.

## Client → server

| Event | Payload | Ack data |
|---|---|---|
| `room:join` | `{ roomId }` or `{ code }`, plus `inviteCode?` for private rooms | `snapshot: RoomState`, `match: MatchSnapshot \| null` (`RoomState.scheduledRematch` is the auto-rematch countdown in progress, `{ afterMatchId, quizId, modeId, difficulty, startsAt } \| null`: rejoining during it, count down to `startsAt`) |
| `room:leave` | `{ roomId }` | — |
| `room:settings` | `{ roomId, patch: Partial<RoomSettings> }` (host; also accepted: the patch keys flat on the body, `roomId` defaulting to the joined room, and `modeId`/`quizId` for `nextModeId`/`nextQuizId`; turning `autoRematch` off during a countdown cancels it at once with `room:rematch_cancelled` `disabled`; the patch may carry `nextDifficulty: 'EASY' \| 'MEDIUM' \| 'HARD' \| 'RANDOM' \| null`, and `maxPlayers: null` for no player limit on a plan that allows it) | `settings` |
| `room:kick` | `{ roomId, userId }` (host) | — |
| `room:promote` | `{ roomId, userId, role: 'PLAYER' \| 'SPECTATOR' }` (host) | `role` |
| `room:start` | `{ roomId, quizId, modeId, kind?: 'ROOM' \| 'LIVE5', difficulty?: 'EASY' \| 'MEDIUM' \| 'HARD' \| 'RANDOM' }` (host; `difficulty` falls back to `settings.nextDifficulty`, then MEDIUM; see `contracts/difficulty.md`) | `matchId` |
| `room:ping` | `{ t?, rtt? }` — send your measured RTT so the server credits up to 150 ms on answers (`match:ping` is the same event) | `t, serverNow` |
| `media:state` | `{ roomId, mic, cam }` (UI mirror only) | — |
| `match:answer` | `{ matchId, itemIdx, seq, answerId: uuid, payload }` — `seq` is the `phaseSeq` of the QUESTION phase | `status: 'accepted' \| 'dup' \| 'late' \| 'wrong_phase' \| 'locked' \| 'not_player' \| 'beaten'`, `serverMs` |
| `match:buzz` | `{ matchId, itemIdx }` (buzzer modes) | `status: 'won' \| 'lost' \| 'wrong_phase' \| 'locked'` |
| `match:wager` | `{ matchId, itemIdx, points }` during ROUND_INTRO/QUESTION before answering | `accepted, wager` (the bet as clamped to `min ≤ wager ≤ min(max, max(score, min))`). Party: during QUESTION the confidence pick, an integer 1..itemCount not yet spent (ack adds `remaining: number[]`); during FINALE_WAGER the finale bet, `0 ≤ points ≤ max(score, itemCount)` |
| `match:next` | `{ matchId }` (party host) in QUESTION (closes the answers), REVEAL, LEADERBOARD, FINALE_VOTE or FINALE_WAGER | `phase` (the phase entered); `NOT_HOST`, `BAD_REQUEST` (`details: ['wrong phase']` or `['not a party match']`) |
| `match:override` | `{ matchId, itemIdx, userId, isCorrect }` (party host, during that item's REVEAL) — flips a verdict and rescored ±stake | `points, score` (the player's new values); `NOT_HOST`, `BAD_REQUEST` (`wrong phase`, `no such answer`, `cannot override your own answer`) |
| `match:vote` | `{ matchId, difficulty: 'EASY' \| 'MEDIUM' \| 'HARD' }` (players, during FINALE_VOTE; a second vote replaces the first) | `accepted` |
| `match:resync` | `{ matchId, lastSeq? }` (`match:sync` is the same event) | `snapshot: MatchSnapshot` |
| `match:media_ready` | `{ matchId, itemIdx }` after preloading the item's media | — |
| `showdown:queue` | `{ lang?: 'ar-EG' \| 'ar' \| 'en', quizId? }` (`lang` defaults to the user's locale; legacy `ar-SA` is read as `ar`) | `queued: true`, `matched?: { roomId, matchId }` |
| `showdown:cancel` | `{}` | `cancelled` |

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
| `room:settings_changed` | `{ settings, serverNow }` |
| `room:role_changed` | `{ userId, role, serverNow }` |
| `room:kicked` | `{ roomId }` (to the kicked user) |
| `room:closed` | `{ roomId, serverNow }` |
| `room:rematch_scheduled` | `{ roomId, afterMatchId, quizId, modeId, difficulty, startsAt, serverNow }` (settings.autoRematch; show a countdown to `startsAt`; `difficulty` is the room's choice, RANDOM is drawn again at the start) |
| `room:rematch_cancelled` | `{ roomId, reason: 'disabled' \| 'host_away' \| 'not_enough_players' \| 'start_failed', serverNow }` (sent as soon as the cause happens: the host turns `autoRematch` off, fewer than two connected players remain, or the host goes away with no connected player to take over; a host who goes away during the countdown otherwise hands the room over at once (`room:host_changed`) and the countdown goes on) |
| `match:pending` | `{ matchId, roomId, serverNow }` (to each player directly; join the room now) |
| `match:started` | `{ quiz: { id, title, format, itemCount }, mode: { id, slug, name }, rules, difficulty, players: Standing[], itemTimeMs, hostUserId, finale }` (`difficulty` is the resolved level, `EASY \| MEDIUM \| HARD`; `rules` and `itemTimeMs` are the effective ones with the level applied; official mode `name` in the room `lang`; in a party match with `hostPlays` off the host referees and is not in `players`; `finale` says whether a finale question will be played) |
| `match:phase` | `{ phase, phaseSeq, startedAt, endsAt, itemIdx, roundIdx, itemCount }` |
| `match:item` | `{ itemIdx, item: SanitizedItem, timeLimitMs, preload: PreloadEntry[], pool?, buckets?, regions?, image?, mapAssetId?, finale?, difficulty? }` (sent in ROUND_INTRO; the party finale item is sent with its QUESTION phase instead, with `itemIdx = itemCount`, `finale: true` and the voted `difficulty`) |
| `match:answer_count` | `{ itemIdx, answered, total }` |
| `match:buzz_winner` | `{ itemIdx, userId, serverMs }` |
| `match:buzz_released` | `{ itemIdx, lockedOutUserId }` (buzzer: winner answered wrong with lockout enabled; buzz is released for remaining players. Identifies `lockedOutUserId` and must not be interpreted by clients as unconditional removal of a different, newer buzzer winner who may have claimed the buzz in an interleaved steal) |
| `match:player_eliminated` | `{ userId, itemIdx }` (minefield, sudden death) |
| `match:bingo_card` | `{ matchId, size, cells: poolOptionId[], marked, lines, serverNow }` (to each player directly at start, on late join and on promotion; Trivia Bingo only; also in the snapshot as `bingo`) |
| `match:bingo` | `{ userId, itemIdx, lines, marked }` (`marked` is a count here; a player completed a line; the match goes to PODIUM after this item's reveal) |
| `match:player_joined` | `{ userId, name, avatarUrl, role, joinedAtItem }` (late joiner) |
| `match:role_changed` | `{ userId, role, joinedAtItem }` (host promoted a spectator or demoted a player mid-match; a promoted player scores from `joinedAtItem` on) |
| `match:reveal` | `{ itemIdx, correct: Reveal, explanation, perPlayer: [{ userId, payload, isCorrect, ms, points, streak, wager? }] }` (`correct` carries `mediaId` when the item has a picture: the PICTURE_BOX box to uncover; `explanation` is only sent here, never in `match:item`; `wager` is the stake in party matches) |
| `match:answer_corrected` | `{ itemIdx, userId, isCorrect, points, score, byUserId }` (party: the host flipped a verdict during REVEAL; `score` is that player's new total) |
| `match:finale_vote` | `{ tally: { EASY, MEDIUM, HARD }, voted, total }` (party: when FINALE_VOTE opens and after every vote) |
| `match:finale` | `{ difficulty, tally }` (party: FINALE_WAGER begins; `difficulty` is the majority vote, a tie with MEDIUM settles there, EASY/HARD settles on HARD, no votes means MEDIUM, then the nearest level with a candidate item) |
| `match:leaderboard` | `{ standings: Standing[], teams, roundIdx }` |
| `match:podium` | `{ standings, teams, awards: [{ key, userId, name, value }], xp: { userId: number }, recapPending }` |
| `match:recap` | `{ recap, awards: [{ name, title }] }` (AI, later; only when configured) |
| `match:host_line` | `{ text, mood, audioUrl \| null }` (the room `lang`, voiced by `settings.hostVoice` or that language's default) |
| `media:state` | `{ userId, mic, cam, serverNow }` |
| `media:participant` | `{ userId, joined, serverNow }` (from LiveKit webhooks) |
| `media:muted` | `{ byHost, userId \| null, serverNow }` |
| `social:presence` | reserved (friends presence is polled via `GET /social/friends`) |
| `social:invite` | `{ invite: { code, roomId, roomCode, title, fromUser }, serverNow }` |
| `social:friend_request` | `{ from: { id, name }, serverNow }` |
| `social:friend_accepted` | `{ friend, serverNow }` |
| `showdown:matched` | `{ roomId, code, quizId, opponent, isBot, serverNow }` |
| `notify` | `{ kind, title, body, data, serverNow }` (`title`/`body` in the recipient's locale; push delivered over the socket while online; `kind` is one of `invite`, `room_opened_by_friend`, `match_starting`, `friend_request`, `friend_accepted`, `friend_joined_app`, `pack_ready`, `pack_failed`, `generic`) |
| `badge:unlocked` | `{ badges: [{ slug, level, name, description, nameAr, nameEn, icon, xpReward }], xpGain, serverNow }` (`name`/`description` in the user's locale) |
| `progress` | `{ streak, missions, xp, serverNow }` after a live match |
| `server:restart` | `{ inSeconds, serverNow }` — reconnect with backoff |
| `error` | `{ code, message, reason? }` (`message` localized from the handshake `Accept-Language`; `reason` is the English cause: `missing token`, `refresh token`, `user unavailable`, `email not verified`, `session signed out`, or a JWT error) |

## Phases and timing

```
STARTING(3s; 8s for Showdown) → ROUND_INTRO(3s or until everyone sent media_ready)
  → QUESTION(itemTimeMs) → LOCKED(250ms) → REVEAL(4s) → … → LEADERBOARD(5s, every 5 items)
  → … → PODIUM(15s) → ENDED
Side states: PAUSED (no connected players, aborts after 60s) → ABORTED

Party (rules.party.enabled):
STARTING → ROUND_INTRO → QUESTION(itemTimeMs; ends early when every player answered or the host
  sends match:next) → LOCKED → REVEAL(host-paced: until match:next, at most reviewSeconds)
  → [LEADERBOARD every 5 items, host-paced the same way] → … → after the last REVEAL:
  FINALE_VOTE(voteSeconds, or until everyone voted / match:next)
  → FINALE_WAGER(wagerSeconds, or until everyone bet / match:next)
  → QUESTION(the finale item, itemIdx = itemCount, no ROUND_INTRO) → LOCKED → REVEAL(host-paced)
  → PODIUM → ENDED
Without a finale item (rules.party.finale.enabled false, or no other published quiz of the same
format and language): last REVEAL → PODIUM.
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
- Party: with `hostPlays` off the host is the referee (match role SPECTATOR, absent from the
  standings, `not_player` on answers) and keeps host control through `match:next` and
  `match:override`; after host migration the new host both plays and referees. Each player
  spends the confidence values 1..itemCount once each: pick with `match:wager` during QUESTION,
  then answer. Correct `+pick`, wrong `−pick`; a player who never answers still spends the
  current pick (or the lowest unused value) for 0 points, and an answer without a pick uses the
  lowest unused value. Streaks stay 0. In FINALE_WAGER the bet is `0..max(score, itemCount)`;
  the finale answer scores `±bet`. Scores may be negative.
- `MatchSnapshot` (from `room:join`, `match:resync`, `GET /api/matches/:id`) carries
  `seq, phase, phaseSeq, questionSeq, startedAt, endsAt, itemIdx, roundIdx, itemCount, kind,
  quizId, modeId, difficulty, item, reveal, myAnswer, answered, standings, teams, players, rules,
  itemTimeMs, hostUserId, bingo, buzzWinner, myLockedOut` plus the format extras (`pool, buckets, regions, image, mapAssetId`), `players[].lives` (persisted integer remaining lives when minefield is enabled, else `null`), and, for party matches, `picksUsed` (the values the caller has spent), `myWager`,
  `myVote` and `finale: { tally, voted, total, difficulty } | null`; `buzzWinner` is the active winner's user ID during Buzzer `QUESTION` (else `null`); `myLockedOut` indicates whether the requesting user is locked out; when `itemIdx === itemCount`
  the snapshot `item` is the finale item.
