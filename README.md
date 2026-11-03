# Lamma backend

Backend for Lamma (لمّة), an ad-free, Arabic-first social trivia app.
NestJS 11 + Prisma + PostgreSQL 16 + Redis 7 + Socket.IO + LiveKit. Serves the mobile
app (Flutter, separate repo). The mobile team builds from `docs/MOBILE_HANDOFF.md`
and the versioned `contracts/` package.

## Run locally

```bash
nvm use                       # Node 20
npm install
docker compose up -d postgres redis   # add livekit minio when working on rooms/media
cp .env.example .env && npm run gen:jwt-keys >> .env && echo SEED_DEV_USERS=true >> .env
npx prisma migrate dev        # applies migrations (and creates new ones from schema changes)
npm run db:seed               # flags, categories, official modes, dev users
npm run start:dev             # http://localhost:3100/api, Swagger at /api/docs
tools/smoke-auth.sh           # end-to-end auth smoke test against the running API
```

Dev users (password `Passw0rd!`): `admin@dev.local`, `tester1@dev.local`, `tester2@dev.local`, `tester3@dev.local`.

Ports are offset from Architecto so both run side by side: API 3100, Postgres 5434, Redis 6380.

## Scripts

| Command | What |
|---|---|
| `npm run build` / `start:dev` / `start:prod` | Nest build and run |
| `npm run lint` / `test` / `test:e2e` | ESLint, Jest unit, Jest e2e |
| `npm run db:migrate` / `db:migrate:dev` / `db:seed` / `db:studio` | Prisma |
| `npm run contracts:export` / `contracts:check` | Regenerate / verify `contracts/openapi.json` |
| `npm run ref:play` | Headless reference client (plays golden fixtures) |

## Layout

```
src/            NestJS modules (see docs/MOBILE_HANDOFF.md for the map)
prisma/         schema, migrations, seeds
contracts/      OpenAPI export, JSON schemas, event catalog, fixtures, VERSION
docs/           MOBILE_HANDOFF.md (deliverable for the Flutter developer)
tools/          reference client, contracts export, smoke scripts
deploy/         production runbooks (copied pattern from Architecto)
```
