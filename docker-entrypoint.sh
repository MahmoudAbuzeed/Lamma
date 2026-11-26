#!/bin/sh
set -e

# ROLE=api|worker|all. `all` runs HTTP + sockets + BullMQ workers in one
# process; split into api/worker once queue CPU competes with socket fan-out.
: "${ROLE:=all}"

if [ "$ROLE" != "worker" ]; then
  echo "Running database migrations..."
  MAX_RETRIES=3
  ATTEMPT=0
  while [ $ATTEMPT -lt $MAX_RETRIES ]; do
    ATTEMPT=$((ATTEMPT + 1))
    if OUTPUT=$(npx prisma migrate deploy 2>&1); then
      echo "$OUTPUT"
      break
    fi
    echo "$OUTPUT"
    if echo "$OUTPUT" | grep -q "P3009"; then
      FAILED_NAME=$(echo "$OUTPUT" | grep "migration started at" | head -1 | sed 's/.*The `//;s/` migration.*//')
      if [ -n "$FAILED_NAME" ]; then
        echo "P3009 (attempt $ATTEMPT/$MAX_RETRIES): rolling back failed migration: $FAILED_NAME"
        npx prisma migrate resolve --rolled-back "$FAILED_NAME" || true
      else
        echo "Could not extract failed migration name. Exiting."
        exit 1
      fi
    else
      echo "Migration failed with a non-recoverable error. Exiting."
      exit 1
    fi
    if [ $ATTEMPT -eq $MAX_RETRIES ]; then
      echo "Exhausted $MAX_RETRIES retries. Exiting."
      exit 1
    fi
  done

  echo "Seeding database..."
  # The compiled seed: the image carries dist/, not the TypeScript sources.
  timeout 300 node dist/prisma/seed.js || echo "SEED FAILED OR TIMED OUT: the catalogue may be missing or stale (non-fatal)." >&2
fi

exec node dist/src/main.js
