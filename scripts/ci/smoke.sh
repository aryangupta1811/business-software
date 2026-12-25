#!/usr/bin/env bash
# Smoke test of the real images, run by CI after `docker compose up -d --wait`.
# Locally (Git Bash, after `pnpm app:up`): scripts/ci/smoke.sh. It stops the containers at the end.
# Check 7 is why this runs in CI: Windows can't send containers a real stop signal.
set -euo pipefail

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# Prints the status code, then the response headers in lowercase.
head_request() {
  { curl -sS --max-time 15 -I "$1" || true; } | tr -d '\r' | tr '[:upper:]' '[:lower:]'
}

expect_header() {
  local headers=$1 url=$2 header=$3
  grep -q "^$header" <<<"$headers" || fail "$url: expected header '$header', got:"$'\n'"$headers"
}

expect_status() {
  local headers=$1 url=$2 status=$3
  [[ $(head -n 1 <<<"$headers") == "http/"*" $status"* ]] ||
    fail "$url: expected status $status, got: $(head -n 1 <<<"$headers")"
}

# 1. The API itself, with the database.
url=http://127.0.0.1:3000/api/health/ready
got=$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "$url" || true)
[[ $got == 200 ]] || fail "$url: expected 200, got $got"
echo "ok: api ready"

# 2. The same call through Caddy.
url=http://127.0.0.1:8080/api/health/ready
got=$(curl -sS --max-time 15 -o /dev/null -w '%{http_code} %{content_type}' "$url" || true)
[[ $got == "200 application/json"* ]] || fail "$url: expected 200 application/json, got $got"
echo "ok: api ready through caddy"

# 3. The app's page: checked on every load, and locked down by the CSP.
url=http://127.0.0.1:8080/
headers=$(head_request "$url")
expect_status "$headers" "$url" 200
expect_header "$headers" "$url" 'cache-control: no-cache'
expect_header "$headers" "$url" 'content-security-policy: '
# HSTS belongs on HTTPS answers only (apps/web/Caddyfile); this stack is plain HTTP.
! grep -q '^strict-transport-security' <<<"$headers" || fail "$url: HSTS sent over plain HTTP"
echo "ok: / is no-cache with a csp, no hsts over http"

# 4. A deep link gets the app (the router shows its own not-found page).
url=http://127.0.0.1:8080/no-such-page
expect_status "$(head_request "$url")" "$url" 200
echo "ok: deep link served"

# 5. A missing asset is a real 404 that no browser keeps.
url=http://127.0.0.1:8080/assets/missing.js
headers=$(head_request "$url")
expect_status "$headers" "$url" 404
expect_header "$headers" "$url" 'cache-control: no-store'
echo "ok: missing asset is 404 no-store"

# 5b. The favicon is a real file, not the app's HTML from the SPA fallback.
url=http://127.0.0.1:8080/favicon.ico
headers=$(head_request "$url")
expect_status "$headers" "$url" 200
expect_header "$headers" "$url" 'content-type: image/'
echo "ok: favicon is an image"

# 5c. API answers through Caddy are never cached (ADR 0038, the shared counter's browser).
url=http://127.0.0.1:8080/api/session
headers=$({ curl -sS --max-time 15 -D - -o /dev/null "$url" || true; } | tr -d '\r' | tr '[:upper:]' '[:lower:]')
expect_status "$headers" "$url" 200
expect_header "$headers" "$url" 'cache-control: no-store'
echo "ok: api answers are no-store"

# 5d. A PDF, all the way (ADR 0055): a new shop asks for a customer's statement, the api rings the
# worker, and the worker's Chromium makes the file. curl keeps no `Secure` cookie over plain HTTP,
# so the cookies are carried by hand.
api=http://127.0.0.1:8080/api
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
request() { # <method> <path> [body]: the answer's body in $work/body, prints the status
  curl -sS --max-time 15 -o "$work/body" -D "$work/headers" -w '%{http_code}' -X "$1" "$api$2" \
    -H 'content-type: application/json' -H "cookie: ${cookies:-}" -H "x-csrf-token: ${csrf:-}" \
    ${3:+-d "$3"} || true
}
field() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" "$work/body"; }
email="smoke-pdf-$RANDOM$RANDOM@example.com"
got=$(request POST /signup "{\"businessName\":\"Smoke Shop\",\"businessType\":\"kirana\",\"phone\":\"9111111111\",\"stateCode\":\"27\",\"gstStatus\":\"unregistered\",\"email\":\"$email\",\"password\":\"smoke test password\"}")
[[ $got == 201 ]] || fail "signup for the PDF check: expected 201, got $got: $(cat "$work/body")"
got=$(request POST /login "{\"email\":\"$email\",\"password\":\"smoke test password\"}")
[[ $got == 200 ]] || fail "login for the PDF check: expected 200, got $got: $(cat "$work/body")"
cookies=$(tr -d '\r' <"$work/headers" | sed -n 's/^[Ss]et-[Cc]ookie: \([^;]*\).*/\1/p' | paste -sd ';')
csrf=$(field csrfToken)
got=$(request POST /customers '{"name":"Smoke Customer","phone":"9222222222","gstin":null,"legalName":null,"address":null,"pinCode":null,"stateCode":null}')
[[ $got == 201 ]] || fail "customer for the PDF check: expected 201, got $got: $(cat "$work/body")"
statement=/udhaar/customers/$(field id)/statement
day=$(TZ=Asia/Kolkata date +%F)
got=$(request POST "$statement" "{\"from\":\"$day\",\"to\":\"$day\"}")
[[ $got == 200 ]] || fail "asking for a PDF: expected 200, got $got: $(cat "$work/body")"
file=$statement/$(field id)
for _ in $(seq 1 60); do
  got=$(request GET "$file")
  [[ $got == 202 ]] || break
  sleep 1
done
[[ $got == 200 && $(head -c 5 "$work/body") == %PDF- ]] || fail "$file: expected a PDF, got $got"
echo "ok: the worker makes a PDF ($(wc -c <"$work/body") bytes)"

# 5e. The per-computer login limit (30 in 15 minutes) holds whatever X-Forwarded-For a client
# sends: Caddy replaces it, and the API trusts exactly one hop. Each try uses a new unknown
# email, so only the per-computer limit can answer 429. The PDF check's login was the first try.
url=http://127.0.0.1:8080/api/login
for try in $(seq 2 31); do
  got=$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' -X POST "$url" \
    -H 'content-type: application/json' -H "x-forwarded-for: 203.0.113.$try" \
    -d "{\"email\":\"smoke-$try@example.com\",\"password\":\"not the password\"}" || true)
  expected=401
  [[ $try == 31 ]] && expected=429
  [[ $got == "$expected" ]] || fail "$url try $try with a forged X-Forwarded-For: expected $expected, got $got"
done
echo "ok: login rate limit ignores a forged x-forwarded-for"

# 6. A migration with a wrong password fails (exit 1), so api and worker would never start.
set +e
docker compose run --rm --no-deps \
  -e MIGRATION_DATABASE_URL=postgresql://app_owner:wrong@db:5432/business_software migrate
got=$?
set -e
[[ $got == 1 ]] || fail "migrate with a wrong password: expected exit 1, got $got"
echo "ok: migrate with a wrong password exits 1"

# 7. A clean stop: each long-running service exits 0 on Docker's stop signal.
docker compose stop
for service in api worker web; do
  got=$(docker inspect -f '{{.State.ExitCode}}' "$(docker compose ps -a -q "$service")")
  [[ $got == 0 ]] || fail "$service: expected exit 0 after docker compose stop, got $got"
done
echo "ok: api, worker and web exit 0 on stop"
