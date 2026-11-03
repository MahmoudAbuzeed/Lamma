# Realtime event catalog (v0.8, as implemented)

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
`MODE_NOT_APPLICABLE`, `SHOWDOWN_OFF`, `ROOMS_OFF`, `HTTP_404`.

Match events carry `matchId`, `seq` (monotonic per match) and `serverNow`. Drop any match
event whose `seq` is not greater than the last one you applied; after a reconnect, request
`match:resync` and continue from the snapshot.

## Client → server

| Event | Payload | Ack data |
|---|---|---|
| `room:join` | `{ roomId }` or `{ code }`, plus `inviteCode?` for private rooms | `snapshot: RoomState`, `match: MatchSnapshot \| null` |
| `room:leave` | `{ roomId }` | — |
| `room:settings` | `{ roomId, patch: Partial<RoomSettings> }` (host) | `settings` |
| `room:kick` | `{ roomId, userId }` (host) | — |
| `room:promote` | `{ roomId, userId, role: 'PLAYER' \| 'SPECTATOR' }` (host) | `role` |
| `room:start` | `{ roomId, quizId, modeId, kind?: 'ROOM' \| 'LIVE5' }` (host) | `matchId` |
| `room:ping` | `{ t?, rtt? }` — send your measured RTT so the server credits up to 150 ms on answers | `t, serverNow` |
| `media:state` | `{ roomId, mic, cam }` (UI mirror only) | — |
| `match:answer` | `{ matchId, itemIdx, seq, answerId: uuid, payload }` — `seq` is the `phaseSeq` of the QUESTION phase | `status: 'accepted' \| 'dup' \| 'late' \| 'wrong_phase' \| 'locked' \| 'not_player' \| 'beaten'`, `serverMs` |
| `match:buzz` | `{ matchId, itemIdx }` (buzzer modes) | `status: 'won' \| 'lost' \| 'wrong_phase' \| 'locked'` |
| `match:wager` | `{ matchId, itemIdx, points }` during ROUND_INTRO/QUESTION before answering | `accepted, wager` (the bet as clamped to `min ≤ wager ≤ min(max, max(score, min))`) |
| `match:resync` | `{ matchId, lastSeq? }` | `snapshot: MatchSnapshot` |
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
| `room:rematch_scheduled` | `{ roomId, afterMatchId, quizId, modeId, startsAt, serverNow }` (settings.autoRematch; show a countdown to `startsAt`) |
| `room:rematch_cancelled` | `{ roomId, reason: 'disabled' \| 'host_away' \| 'not_enough_players' \| 'start_failed', serverNow }` |
| `match:pending` | `{ matchId, roomId, serverNow }` (to each player directly; join the room now) |
| `match:started` | `{ quiz: { id, title, format, itemCount }, mode: { id, slug, name }, rules, players: Standing[], itemTimeMs }` (official mode `name` in the room `lang`) |
| `match:phase` | `{ phase, phaseSeq, startedAt, endsAt, itemIdx, roundIdx, itemCount }` |
| `match:item` | `{ itemIdx, item: SanitizedItem, timeLimitMs, preload: PreloadEntry[], pool?, buckets?, regions?, image?, mapAssetId? }` (sent in ROUND_INTRO) |
| `match:answer_count` | `{ itemIdx, answered, total }` |
| `match:buzz_winner` | `{ itemIdx, userId, serverMs }` |
| `match:player_eliminated` | `{ userId, itemIdx }` (minefield, sudden death) |
| `match:bingo_card` | `{ matchId, size, cells: poolOptionId[], marked, lines, serverNow }` (to each player directly at start, on late join and on promotion; Trivia Bingo only; also in the snapshot as `bingo`) |
| `match:bingo` | `{ userId, itemIdx, lines, marked }` (a player completed a line; the match goes to PODIUM after this item's reveal) |
| `match:player_joined` | `{ userId, name, avatarUrl, role, joinedAtItem }` (late joiner) |
| `match:role_changed` | `{ userId, role, joinedAtItem }` (host promoted a spectator or demoted a player mid-match; a promoted player scores from `joinedAtItem` on) |
| `match:reveal` | `{ itemIdx, correct: Reveal, explanation, perPlayer: [{ userId, payload, isCorrect, ms, points, streak }] }` (`correct` carries `mediaId` when the item has a picture: the PICTURE_BOX box to uncover; `explanation` is only sent here, never in `match:item`) |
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
```

- `itemTimeMs` = `rules.timer.seconds × 1000` for per-item modes, otherwise the quiz timer
  divided by the item count, clamped to 8–30 s. Count down locally from `endsAt`.
- QUESTION ends early when every active player answered, when the buzz winner answers
  correctly (buzzer), or when the first correct answer lands (Showdown: the other player's
  later correct answer is acknowledged as `beaten` with 0 points).
- Minefield: wrong answers cost lives; at 0 the player is eliminated (spectates). Sudden
  death: one wrong answer eliminates. Wager: send `match:wager` before answering.
- Host migration: if the host socket is gone for 15 s the earliest connected player becomes
  host (`room:host_changed`).
- `MatchSnapshot` (from `room:join`, `match:resync`, `GET /api/matches/:id`) carries
  `phase, phaseSeq, questionSeq, endsAt, itemIdx, item, reveal, myAnswer, standings, players,
  rules, itemTimeMs` plus the format extras (`pool, buckets, regions, image, mapAssetId`).
