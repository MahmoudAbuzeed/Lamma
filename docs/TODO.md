# Backend TODO (remaining work after the first full implementation, 2026-11-03)

Order is by value and risk. Each item is checked off when implemented and verified locally.

## 1. Payments plumbing (flag-off, from the plan)
- [x] Port provider registry + RevenueCat (store IAP) + Paymob (EGP) providers from Architecto, trimmed
- [x] Plans config (free / pro) + entitlements service (`PlanCapabilityService`) + `GET /subscription/me`
- [x] Webhooks → `Subscription` upsert; all checkout surfaces behind `subscription` + `payment_*` flags

## 2. Auth hardening
- [x] Refresh-token rotation with a Redis denylist (`jti`) + `POST /auth/logout` (single token or `everywhere`)
- [x] Age confirmation (13+) on sign-up (`ageConfirmed`, stored as `User.ageConfirmedAt`)
- [x] Redis-backed throttler storage (limits hold across ECS tasks)

## 3. Rooms policy and gaps
- [x] Public rooms are audio-only until moderation tooling matures
- [x] Promoting a spectator mid-match updates the running match (`match:role_changed` / late `match:player_joined`)
- [x] Push notification for a direct room invite when the invitee is offline (`delivery` in the invite response)
- [x] Auto-rematch setting (`settings.autoRematch`; `room:rematch_scheduled` / `room:rematch_cancelled`)

## 4. Modes not yet live
- [x] Trivia Bingo scoring (solo `GET /quizzes/:id/bingo-card` + `cardSeed`; live `match:bingo_card`/`match:bingo`, first line ends the match)
- [x] Team mode verified in a live smoke (`tools/smoke-modes.ts`)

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

## 7. Real-service verification
- [ ] AI paths (draft, pre-review, referee, aliases, clues, image suggestion, moderation, handwriting) against real Claude — **needs you**: the assistant is not allowed to read key values. Run:
  `export ANTHROPIC_API_KEY=… AZURE_SPEECH_KEY=… AZURE_SPEECH_REGION=…` (from Architecto `backend/.env`), start the API (`npx nest start`), then `npx ts-node -P tsconfig.seed.json tools/smoke-real-services.ts` (≈ $0.10 of Claude + a few seconds of Azure). For live recaps and host voice, also run `tools/smoke-live.ts` with the keys and grep the log for `match:recap` / `tts`.
- [ ] Azure TTS/STT paths — covered by the same script (TTS → ffmpeg → STT loop)
- [ ] Firebase push — needs a Firebase project + `FIREBASE_SERVICE_ACCOUNT_B64`; none exists yet

## 8. Ops and docs
- [x] k6 load script for sockets and REST — `tools/load/k6-live.js` (`k6 run tools/load/k6-live.js -e ROOMS=10 -e PLAYERS=8`); local run 2026-11-03: 80 VUs, 10 matches to podium, 570/570 checks, p95 join 15 ms / answer ack 18 ms / fan-out 1 ms, 0 errors
- [x] `docs/ARCHITECTURE.md`; handoff v0.7; contracts 0.7.1 (CHANGELOG + openapi 134 paths)
- [x] Product named Lamma (لمّة): Swagger title, mail sender and templates, admin console, package names, docs; contracts 0.7.1
- [x] Prisma upgrade evaluation (5.22 → latest) — see `docs/ARCHITECTURE.md` §10: go 5→6→7 before production; 8 is still an RC; seeds must leave CommonJS first

## 9. Infrastructure as code
- [x] Terragrunt/OpenTofu stack in `architecto-infra` — `live/trivia-prod/` (14 units) + 9 new parameterised modules (`sg-app`, `alb-ws`, `ecs-service-ws`, `iam-task-role`, `elasticache-redis`, `rds-postgres`, `s3-private-bucket`, `dns-alb-records`, `github-deploy-role`); all `tofu validate` clean, HCL formatted, **not applied** (domain/cert/LiveKit placeholders in `env.hcl`; bootstrap order in its README)

## 10. Optional
- [x] Minimal admin web console (React/Vite) in `admin/` — login (admin only), overview + AI usage, users (trust, ban, grant Pro days), feature flags, review queue, reports, audit log. `cd admin && npm install && npm run dev` (port 5180, proxies `/api` to 127.0.0.1:3100); `npm run build` in CI. Build verified; the browser pass against the API was blocked by the local Docker hang below.

## Local environment note (2026-11-03, end of session)
- Docker Desktop wedged after the disk filled during OpenTofu provider downloads (freed since; 2.4 GB free). Symptoms: `docker ps`/`docker info` hang, Postgres on 5434 stops answering, the API (still running) stalls on every DB-backed request. Fix on your side: quit and reopen Docker Desktop (or `docker system prune` to shrink the 59.6 GB VM disk), then `docker compose up -d postgres redis livekit` and restart the API. Every smoke in `tools/` passed before the hang.
