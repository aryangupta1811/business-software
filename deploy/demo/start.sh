#!/usr/bin/env bash
# Starts the demo stack. Run as root by business-software.service at every boot and after
# every deploy (install.sh restarts the service).
#   1. Points business-software.duckdns.org at this server's new public IP.
#   2. Writes the three connection strings from SSM into files in memory (/run), root only.
#      (Docker also copies them into each container's config on the root-only disk.)
#   3. Chooses how the api sends email: SES with mail-only credentials, or not at all.
#   4. Starts the containers and waits for them.
# Never prints a secret: values go from `aws ssm` straight into files or curl's stdin.
set -euo pipefail

readonly region=ap-south-1
readonly prefix=/business-software/demo
readonly dir=/opt/business-software
readonly secrets=/run/business-software # /run is in memory: gone at shutdown
readonly subdomain=business-software
readonly aws=/snap/bin/aws # Ubuntu's snap; systemd's PATH doesn't include /snap/bin

param() {
  "$aws" ssm get-parameter --region "$region" --name "$prefix/$1" --with-decryption \
    --query Parameter.Value --output text
}

# 1. DuckDNS. An empty ip= makes DuckDNS use the address the request comes from, which is
# this server's public IP. The token goes to curl on stdin (-K -), never on its command
# line, where any user could read it in the process list. Not fatal: the app still starts,
# and the name keeps its old IP until a later start succeeds.
token=$(param duckdns/token)
answer=KO
for attempt in 1 2 3 4 5; do
  answer=$(printf 'url = "https://www.duckdns.org/update?domains=%s&token=%s&ip="\n' \
    "$subdomain" "$token" | curl -sS --max-time 15 -K - || true)
  [[ $answer == OK ]] && break
  sleep $((attempt * 3))
done
unset token
if [[ $answer == OK ]]; then
  echo "duckdns: $subdomain.duckdns.org updated"
else
  echo "duckdns: update failed (answer '$answer'): is the token in SSM?" >&2
fi

# 2. Connection strings (ADR 0021): migrate gets only app_owner's, api and worker only
# app_runtime's, and the worker alone also app_queue's, for its job queue (ADR 0022). verify-full: TLS, and the server's certificate must be RDS's own for this
# host name, checked against Amazon's certificate authority (sslrootcert).
# Each value is read into a variable first: a failed read then stops the script (set -e),
# where a $(…) inside printf's arguments would quietly write an empty password.
host=$(param db/host)
owner_password=$(param db/app-owner-password)
runtime_password=$(param db/app-runtime-password)
queue_password=$(param db/app-queue-password)
install -d -m 700 "$secrets"
umask 077
readonly tls='sslmode=verify-full&sslrootcert=/certs/rds-ca.pem'
printf 'MIGRATION_DATABASE_URL=postgresql://app_owner:%s@%s:5432/business_software?%s\n' \
  "$owner_password" "$host" "$tls" >"$secrets/migrate.env"
printf 'DATABASE_URL=postgresql://app_runtime:%s@%s:5432/business_software?%s\n' \
  "$runtime_password" "$host" "$tls" >"$secrets/runtime.env"
printf 'QUEUE_DATABASE_URL=postgresql://app_queue:%s@%s:5432/business_software?%s
'   "$queue_password" "$host" "$tls" >"$secrets/queue.env"
unset owner_password runtime_password queue_password

# 3. Email (ADR 0040 and its 2026-11-20 note). SES when the mail role exists and its first
# credentials are written (mail-credentials.sh); otherwise no email, and a log line. Mail never
# stops the app from starting: the recovery key resets a password without it.
mail_settings='MAIL_TRANSPORT=none'
if mail_from=$(param mail/from 2>/dev/null) && "$dir/mail-credentials.sh"; then
  mail_settings="MAIL_TRANSPORT=ses
MAIL_FROM=$mail_from"
  echo "mail: SES"
else
  echo "mail: off (MAIL_TRANSPORT=none): no mail settings in SSM, or the mail role can't be assumed" >&2
fi
# The api's read-only mount needs the folder even when mail is off.
install -d -m 750 -g 1000 /run/business-software-mail
printf '%s\nAPP_URL=https://%s.duckdns.org\nEMAIL_LIMITED=true\n' \
  "$mail_settings" "$subdomain" >"$secrets/mail.env"

# The assistant's Claude key (ADR 0056), for the api alone. Without one in SSM the app starts and
# the assistant says it isn't set up.
if assistant_key=$(param assistant/anthropic-api-key 2>"$secrets/assistant.error"); then
  printf 'ANTHROPIC_API_KEY=%s\n' "$assistant_key" >"$secrets/assistant.env"
  echo "assistant: on"
else
  : >"$secrets/assistant.env"
  if grep -q ParameterNotFound "$secrets/assistant.error"; then
    echo "assistant: off, no key in SSM" >&2
  else # AWS's own words; they never hold the key.
    echo "assistant: off, SSM didn't answer: $(cat "$secrets/assistant.error")" >&2
  fi
fi
rm -f "$secrets/assistant.error"
unset assistant_key

# 4. Start. Pulls images it doesn't have yet; --wait returns once migrate has finished and
# the api is healthy, and fails (so systemd retries) if RDS isn't up yet.
docker compose -f "$dir/compose.yaml" --env-file "$dir/release.env" \
  up -d --wait --wait-timeout 300 --quiet-pull --remove-orphans
echo "stack: up ($(cat "$dir/release.env"))"
