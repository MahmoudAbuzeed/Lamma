#!/usr/bin/env bash
# End-to-end auth smoke test against a running API. Usage: tools/smoke-auth.sh [base_url] [server_log]
set -euo pipefail
BASE="${1:-http://localhost:3100/api}"
LOG="${2:-}"
TS=$(date +%s)
EMAIL="smoke${TS}@example.com"
PASS="Passw0rd!"
j() { python3 -c 'import sys,json; d=json.load(sys.stdin); print(json.dumps(d)[:400])'; }
field() { python3 -c "import sys,json; print(json.load(sys.stdin)$1)"; }

echo "## health"; curl -sf "$BASE/health" | j
echo "## register $EMAIL"
curl -sf -X POST "$BASE/auth/register" -H 'content-type: application/json' \
  -d "{\"name\":\"Smoke\",\"email\":\"$EMAIL\",\"password\":\"$PASS\",\"locale\":\"ar-EG\",\"country\":\"EG\",\"ageConfirmed\":true}" | j
if [ -n "$LOG" ]; then
  sleep 1
  OTP=$(grep -a "MAIL-DRY" "$LOG" | grep -a "$EMAIL" | grep -ao "code=[0-9]\{6\}" | tail -1 | grep -o "[0-9]\{6\}")
  echo "## verify-otp ($OTP)"
  SESSION=$(curl -sf -X POST "$BASE/auth/verify-otp" -H 'content-type: application/json' -d "{\"email\":\"$EMAIL\",\"otp\":\"$OTP\"}")
  echo "$SESSION" | j
  ACCESS=$(echo "$SESSION" | field "['accessToken']")
  REFRESH=$(echo "$SESSION" | field "['refreshToken']")
  echo "## me"; curl -sf "$BASE/auth/me" -H "authorization: Bearer $ACCESS" | j
  echo "## refresh"; curl -sf -X POST "$BASE/auth/refresh" -H 'content-type: application/json' -d "{\"refreshToken\":\"$REFRESH\"}" | j
  echo "## refresh token used as access (expect 401)"; curl -s -o /dev/null -w '%{http_code}\n' "$BASE/auth/me" -H "authorization: Bearer $REFRESH"
  echo "## patch me (legacy ar-SA is stored as ar)"; curl -sf -X PATCH "$BASE/auth/me" -H "authorization: Bearer $ACCESS" -H 'content-type: application/json' -d "{\"username\":\"smoke_${TS}\",\"bio\":\"hi\",\"locale\":\"ar-SA\"}" | j | grep '"locale": "ar"'
fi
echo "## guest"
GUEST=$(curl -sf -X POST "$BASE/auth/guest" -H 'content-type: application/json' -d '{"name":"ضيف","locale":"ar-EG"}')
echo "$GUEST" | j
GACCESS=$(echo "$GUEST" | field "['accessToken']")
echo "## guest me"; curl -sf "$BASE/auth/me" -H "authorization: Bearer $GACCESS" | j
echo "## guest delete"; curl -sf -X DELETE "$BASE/auth/account" -H "authorization: Bearer $GACCESS" -H 'content-type: application/json' -d '{"confirmation":"DELETE MY ACCOUNT"}' | j
echo "## login dev user"
curl -sf -X POST "$BASE/auth/login" -H 'content-type: application/json' -d '{"email":"tester1@dev.local","password":"Passw0rd!"}' | j
echo "## wrong password (expect 401)"; curl -s -o /dev/null -w '%{http_code}\n' -X POST "$BASE/auth/login" -H 'content-type: application/json' -d '{"email":"tester1@dev.local","password":"nope"}'
echo "## feature flags"; curl -sf "$BASE/feature-flags" | python3 -c 'import sys,json; d=json.load(sys.stdin); print(len(d), "flags;", [f["key"] for f in d if not f["enabled"]])'
echo "## openapi"; curl -sf "$BASE/docs-json" | python3 -c 'import sys,json; d=json.load(sys.stdin); print(len(d["paths"]), "paths:", sorted(d["paths"].keys()))'
echo "SMOKE_OK"
