# deploy/box — the backend on one EC2 box

Synced to `/opt/lamma` on the box by the deploy workflow (`.github/workflows/deploy-backend.yml`,
which runs after every green CI run on `main`) and run with Docker Compose. Infrastructure (the instance, buckets, DNS, roles) lives in
`architecto-infra` under `live/lamma/`; its README holds the runbook.

| File | Role |
|---|---|
| `compose.yaml` | Caddy, the API image, Postgres 16, Valkey 8 |
| `Caddyfile` | Let's Encrypt TLS for the API, socket and link hosts; proxies to the API |
| `env.prod` | non-secret configuration (hosts, SMTP endpoint, flags) |
| `deploy.sh <tag>` | renders `.env` from `.box.env` + the `lamma/prod` secret, drops images no container uses, pulls, rolls, waits for health |
| `backup.sh` | nightly `pg_dump` to the backups bucket (cron on the box) |
| `restore.sh <key\|latest> [url]` | restore into the box or into RDS when moving to ECS |

Files the box owns and the sync never touches: `.box.env` (written by cloud-init from
Terraform), `.env` (rendered per deploy), `.deployed` (last tag).

Compose reads `.env` after `env.prod`, so a key in the secret wins over the same key in
`env.prod`. The exception is an empty value: `""` in the secret is a placeholder for a provider
with no key yet, and `deploy.sh` leaves it out of `.env` when `env.prod` sets that key (the
Google and Apple sign-in ids are public and live in `env.prod`).

Useful on the box (`aws ssm start-session --target <instance id>` then `sudo -i`):

```sh
cd /opt/lamma
docker compose ps
docker compose logs -f --tail=200 api
docker compose exec db psql -U lamma lamma
./deploy.sh latest
```
