#!/usr/bin/env bash
# backup.sh — nightly pg_dump (custom format) to s3://<backups bucket>/postgres/, expired by the
# bucket lifecycle after 35 days. Scheduled by /etc/cron.d/lamma-backup; safe to run by hand.
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"
# shellcheck disable=SC1091
source "$APP_DIR/.box.env"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="/var/tmp/lamma-$STAMP.dump"
trap 'rm -f "$FILE"' EXIT

docker compose exec -T db pg_dump -U lamma -Fc --no-owner lamma > "$FILE"
aws s3 cp "$FILE" "s3://$BACKUPS_BUCKET/postgres/lamma-$STAMP.dump" --region "$AWS_REGION" --only-show-errors
printf '%s backup ok: %s (%s bytes)\n' "$(date -u +%FT%TZ)" "lamma-$STAMP.dump" "$(stat -c %s "$FILE")"
