# Difficulty levels (v0.10)

A player picks a level when setting up a game: `EASY`, `MEDIUM`, `HARD` or `RANDOM`. The level is
an **overlay on the mode's rules**, not a mode of its own: any mode (official or user-made) can be
played at any level. `MEDIUM` is the mode exactly as written, which is what every play and match
used before v0.10, so a client that sends nothing sees no change. It filters content in question
banks only: a match and a solo round deal questions of the chosen level (see "Topic rounds in a
match" and "Topic rounds alone" below).

The content tag a quiz or item carries (`EASY | MEDIUM | HARD | EXPERT`) is a different thing: it
keeps scaling points through `scoring.difficultyMult`. When the server picks a quiz for the
player it prefers quizzes tagged with the chosen level (`HARD` also matches `EXPERT`), see
"Content preference" below.

## `applyDifficulty(rules, level)`

A pure function from the merged `ModeRules` (every default filled in) to the effective rules.
Implemented in `src/mode/difficulty.ts` (server) and `packages/lamma_contracts` (app); both must
pass `difficulty-vectors.json`. It is **not idempotent** (`HARD` twice compounds), so it is applied
exactly once: when a solo play is scored (`POST /quizzes/:id/plays`), when a match starts
(`room:start`), and in the app when a play loads.

| Rule | EASY | MEDIUM | HARD |
|---|---|---|---|
| `timer.seconds` (kind `quiz` or `perItem`) | `round(s × 1.5)`, at most 3600 | unchanged | `round(s × 0.7)`, at least 3 s per item or 30 s per quiz |
| `timer.kind == none` | unchanged | unchanged | unchanged |
| `minefield.lives` (only when `minefield.enabled`) | `min(lives + 2, 10)` | unchanged | `1` |
| `hints` | unchanged (`never` stays `never`) | unchanged | `never` |
| `scoring.basePoints` | `max(1, round(b × 0.8))` | unchanged | `min(100000, round(b × 1.3))` |
| `scoring.wrongPenalty` | `0` | unchanged | `min(penalty, −round(b × 0.25))` (`b` is the original base) |
| `scoring.speed.exponent` | `max(0.25, e × 0.5)` | unchanged | `min(4, e × 1.5)` |
| everything else | unchanged | unchanged | unchanged |

"Everything else" is `order`, `suddenDeath`, `hintDelaySec`, `showWrongInRed`, `giveUpAllowed`,
`revealAtEnd`, `scoring.difficultyMult`, `scoring.streak`, `scoring.speed.minFraction`, and the
`wager`, `team`, `buzzer`, `bingo`, `tolerance` and `party` blocks. No `enabled` flag changes, so
every effective ruleset still satisfies `mode-rules.schema.json` and `validateRuleCombination`.

Rounding is JavaScript `Math.round` (halves round up: 7.5 → 8, 22.5 → 23); the Dart port uses the
same rule. The clamps are the schema bounds. The exponent is a plain double product.

A quiz document's own `settings.timeLimitSec` (which solo play prefers over a whole-quiz mode timer)
is scaled the same way: `scaleSeconds(seconds, level)` with the quiz floor of 30 s.

### Official modes at each level (seconds EASY / MEDIUM / HARD)

| Mode | Timer | Lives | Hints | Base points | Wrong penalty | Speed exponent |
|---|---|---|---|---|---|---|
| classic, forced-order, random-order | quiz 450 / 300 / 210 | — | always / always / never | 800 / 1000 / 1300 | 0 / 0 / −250 | 0.5 / 1 / 1.5 |
| minefield | quiz 450 / 300 / 210 | 3 / 1 / 1 | always / always / never | 800 / 1000 / 1300 | 0 / 0 / −250 | 0.5 / 1 / 1.5 |
| sudden-death | item 15 / 10 / 7 | — (sudden death stays) | never | 800 / 1000 / 1300 | 0 / 0 / −250 | 0.5 / 1 / 1.5 |
| speed-run | item 8 / 5 / 4 | — | never | 800 / 1000 / 1300 | 0 / 0 / −250 | 1 / 2 / 3 (`minFraction` 0.2 kept) |
| wager-party | item 30 / 20 / 14 | — | always / always / never | (wager scoring ignores base points, penalty and speed) | | |
| buzzer | item 23 / 15 / 11 | — | always / always / never | 800 / 1000 / 1300 | 0 / 0 / −250 | 0.5 / 1 / 1.5 |
| live-5 | item 15 / 10 / 7 | — | never | 800 / 1000 / 1300 | 0 / 0 / −250 | 0.5 / 1 / 1.5 |
| showdown | always MEDIUM (item 15) | | | | | |
| trivia-bingo | quiz 360 / 240 / 168 | — | always / always / never | 800 / 1000 / 1300 (the line bonus follows: ask `GET /quizzes/:id/bingo-card?difficulty=`) | 0 / 0 / −250 | 0.5 / 1 / 1.5 |
| party | item 45 / 30 / 21 (`itemTimeMs` follows) | — | never | (±stake scoring ignores base points) | | |

Live matches with a whole-quiz timer derive `itemTimeMs` from the scaled quiz timer, so EASY /
HARD classic in a room gives 22.5 / 15 / 10.5 s per item on a 20-item quiz (clamped 8–30 s).

## RANDOM

One level is drawn uniformly per play or match, never per item.
- Solo: the app draws and sends the resolved level; `RANDOM` in `POST /quizzes/:id/plays` is 400.
- Rooms: `settings.nextDifficulty` and `room:start.difficulty` may be `RANDOM`; the server draws at
  start and broadcasts the resolved level in `match:started.difficulty`. An auto-rematch draws again.

## Where the level travels

- `POST /quizzes/:id/plays { difficulty?: EASY | MEDIUM | HARD }` (default MEDIUM); the play is
  scored with the effective rules and `GET /me/plays` items carry `difficulty`.
- `GET /quizzes/:id/bingo-card?modeId=&difficulty=` returns the `lineBonus` of that level.
- Room settings `nextDifficulty: EASY | MEDIUM | HARD | RANDOM | null` (lobby preview, broadcast
  through `room:settings_changed`); `room:start { …, difficulty? }` and `POST /rooms/:id/start`
  take the same choice and fall back to `settings.nextDifficulty`, then MEDIUM.
- `match:started.difficulty` and `MatchSnapshot.difficulty` carry the resolved level; their `rules`
  and `itemTimeMs` are already the effective ones. `room:rematch_scheduled.difficulty` carries the
  room's choice.
- Showdown and the Daily Dose always play MEDIUM.
- Leaderboards stay keyed by (quiz, mode): harder levels are worth more through the base-points
  factor (max per item at MEDIUM content: EASY 1000 < MEDIUM 1250 < HARD 1625).

## Topic rounds in a match (v0.27)

A match on a question bank (`drawCount` set) whose start names a level, directly or through
`settings.nextDifficulty`, deals a round of that level: `EASY`, `MEDIUM` or `HARD`, or what
`RANDOM` drew. The order of choice:

1. Questions none of the room's players has been dealt (their bank views, and what this room was
   dealt in the last 24 hours), of the chosen level.
2. The same, of the nearest level: `EASY` → `MEDIUM` → `HARD`; `MEDIUM` → `EASY` → `HARD`;
   `HARD` → `MEDIUM` → `EASY`.
3. Questions dealt once, in the same level order; then those dealt more often.

The round is played easy items first, and every item keeps its own `difficulty`, so a round
filled from a nearer level shows it. A start with no level (and Showdown, always `MEDIUM`) deals
the mixed round of a solo play: a fifth hard, the rest shared by easy and medium. Timers and
points follow the level through `applyDifficulty` as for any quiz.

## Topic rounds alone (v0.38.1)

`GET /quizzes/:id?difficulty=EASY|MEDIUM|HARD` on a question bank deals the player a round of that
level, in the order of choice above over the player's own views. `RANDOM` is 400: the app draws the
level first and sends the same one with the play. The round stands on every read that names its
level or names none; a read that names another level swaps an unplayed round for one of that level,
and its questions stay unseen. So ask with the level when the play starts, not while the player is
choosing. Without the parameter a new round mixes the levels, as before 0.38.1. On any other quiz
the parameter changes nothing.

## Content preference

`GET /quizzes?difficulty=` and `GET /discover/random?difficulty=` prefer quizzes tagged with the
level (`HARD` ⇒ `HARD` or `EXPERT`); `discover/random` falls back to any quiz when none match.
`POST /packs/ai { difficulty? }` overrides the adaptive pick of an AI pack.

## Vectors

`difficulty-vectors.json`: `{ version, paths, cases: [{ id, level, rules, expect }] }`. `rules` is
a partial ruleset to merge over the defaults (as official modes are written); `expect` maps dotted
paths of the effective rules to their values. Every official mode at every level plus the edge
cases (timer `none`, the floors and caps, kept-harsher penalties, `hints: afterSeconds`).
