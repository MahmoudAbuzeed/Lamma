#!/usr/bin/env bash
# deploy.sh <image tag> — pull the tagged image and roll the stack on the box.
# Run by GitHub Actions through SSM, or by hand: `sudo /opt/lamma/deploy.sh latest`.
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"
# shellcheck disable=SC1091
source "$APP_DIR/.box.env"
TAG="${1:-latest}"
IMAGE="$ECR_REGISTRY/$ECR_REPOSITORY:$TAG"

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*"; }

log "login to ECR"
aws ecr get-login-password --region "$AWS_REGION" \
  | docker login --username AWS --password-stdin "$ECR_REGISTRY" >/dev/null

log "render .env from .box.env + secret $SECRET_ID"
# Values are JSON-quoted so multi-line keys (JWT PEMs) survive: Compose expands \n inside
# double quotes. A literal $ must be doubled or Compose interpolates it.
# Compose reads .env after env.prod, and the secret holds "" for a provider that has no key
# yet: written out, that placeholder would blank a value env.prod sets, so it is left out.
prod_keys="$(sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=..*/\1/p' "$APP_DIR/env.prod")"
{
  cat "$APP_DIR/.box.env"
  aws secretsmanager get-secret-value --region "$AWS_REGION" --secret-id "$SECRET_ID" \
    --query SecretString --output text \
    | jq -r --arg prod "$prod_keys" '
        ($prod | split("\n")) as $set
        | to_entries[]
        | .key as $k
        | select((.value | tostring) != "" or ($set | index($k) | not))
        | "\(.key)=\(.value | tostring | @json | gsub("\\$"; "$$"))"'
  echo "IMAGE=$IMAGE"
} > "$APP_DIR/.env.new"
chmod 600 "$APP_DIR/.env.new"
mv "$APP_DIR/.env.new" "$APP_DIR/.env"

# Let's Encrypt account contact; the account is registered without one while ACME_EMAIL is empty.
if [[ -n "${ACME_EMAIL:-}" ]]; then echo "email $ACME_EMAIL" > "$APP_DIR/acme.caddy"; else : > "$APP_DIR/acme.caddy"; fi

docker compose config -q

# Each deploy leaves a tagged image of well over 1 GB unpacked, which `prune -f` (dangling only)
# never removes. Left alone they fill the 30 GB volume mid-pull, and the SSM worker dies with
# "ipc messaging received timeout signal" and no output. Images no container uses go before the
# pull: the running api's image stays, and a rollback pulls its tag from ECR again.
log "free space: drop images no container uses"
docker image prune -af >/dev/null || true
log "disk: $(df -h --output=used,avail,pcent / | tail -1 | tr -s ' ')"

log "pull $IMAGE"
docker compose pull -q api

log "roll the stack"
docker compose up -d --remove-orphans

log "wait for the api to be healthy (migrations + seed run first)"
deadline=$((SECONDS + 480))
while :; do
  status="$(docker inspect -f '{{.State.Health.Status}}' lamma-api-1 2>/dev/null || echo starting)"
  if [[ "$status" == "healthy" ]]; then break; fi
  if (( SECONDS > deadline )); then
    log "api did not become healthy (status: $status); last log lines:"
    docker compose logs --tail=80 api || true
    exit 1
  fi
  sleep 5
done

# Startup keeps serving if seeding fails. Read the published documents back so
# a healthy API cannot silently leave this release's question banks unseeded.
log "verify published question banks against the image catalogue"
docker compose exec -T api node dist/prisma/tasks/verify-catalog.js

echo "$TAG" > "$APP_DIR/.deployed"
docker image prune -af >/dev/null || true
log "deployed $TAG"
