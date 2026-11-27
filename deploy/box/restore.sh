#!/usr/bin/env bash
# restore.sh <dump key | latest> [DATABASE_URL]
# Restores a dump from the backups bucket into the box's Postgres (default) or into any
# reachable Postgres such as the RDS instance of prod-scale (pass its URL). The app must be
# stopped first when restoring into the box: `docker compose stop api`.
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"
# shellcheck disable=SC1091
source "$APP_DIR/.box.env"

KEY="${1:?dump key or 'latest'}"
TARGET_URL="${2:-}"

if [[ "$KEY" == "latest" ]]; then
  KEY="$(aws s3api list-objects-v2 --region "$AWS_REGION" --bucket "$BACKUPS_BUCKET" --prefix postgres/ \
    --query 'sort_by(Contents, &LastModified)[-1].Key' --output text)"
fi
FILE="/var/tmp/$(basename "$KEY")"
trap 'rm -f "$FILE"' EXIT
aws s3 cp "s3://$BACKUPS_BUCKET/$KEY" "$FILE" --region "$AWS_REGION" --only-show-errors

if [[ -z "$TARGET_URL" ]]; then
  docker compose exec -T db pg_restore -U lamma -d lamma --clean --if-exists --no-owner < "$FILE"
else
  docker run --rm -i --network lamma_default postgres:16-alpine \
    pg_restore -d "$TARGET_URL" --clean --if-exists --no-owner < "$FILE"
fi
echo "restored $KEY"
