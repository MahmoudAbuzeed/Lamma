# Contracts

The single source of truth shared with the mobile app.

| File | What it is |
|---|---|
| `openapi.json` | Generated from the NestJS Swagger decorators on every `npm run contracts:export`. Never edit by hand. |
| `schemas/quiz-document.schema.json` | The authoring document for a quiz version (all ten formats, prompt media, answer inputs). |
| `schemas/mode-rules.schema.json` | A mode's ruleset. Official modes live in `src/mode/mode-rules.ts`. |
| `schemas/room-settings.schema.json` | Room settings JSON. |
| `events.md` | Socket.IO namespaces, rooms, events, payloads, sequence diagrams. |
| `answer-match.md` + `vectors.json` | Typed-answer normalization spec and the shared test vectors the Dart port must pass. |
| `difficulty.md` + `difficulty-vectors.json` | The EASY / MEDIUM / HARD rules overlay (`applyDifficulty`) and the vectors both implementations must pass. |
| `fixtures/` | Golden quizzes, five per format, used by the server tests, the reference client and the mobile integration tests. |
| `VERSION`, `CHANGELOG.md` | Semver of this package. The mobile repo vendors a tagged version. |

Generate Dart models with `quicktype --lang dart --src-lang schema schemas/quiz-document.schema.json`.
