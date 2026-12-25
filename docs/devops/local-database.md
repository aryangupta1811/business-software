# Local database runbook

PostgreSQL 18 runs in Docker Compose (`compose.yaml`), next to the app's own containers. Why it's set up this way: ADRs 0019 (database), 0020 (image), 0021 (migrations). Docker Desktop must be running.

## First time

1. Copy `.env.example` to `.env` and replace every `change-me` value with a random string of letters and digits. Use the same owner password inside `MIGRATION_DATABASE_URL`, the same runtime password inside `DATABASE_URL`, and the same queue password inside `QUEUE_DATABASE_URL`.
2. `pnpm db:up` creates the volume, runs `packages/db/bootstrap/create-roles.sql` (roles + database), then the backup role and the queue role files, and waits until the database is healthy. It also starts **Mailpit**, which catches every email the app sends on this computer (ADR 0040).
3. `pnpm db:migrate` applies the migrations as `app_owner`.

## Running the whole app in containers

`pnpm app:up` builds the images (`worker` has its own, with Chromium for PDFs, ADR 0055; the first build downloads every dependency and can take minutes; later builds reuse the cache) and starts, in order:

1. `db`, until it's healthy;
2. `migrate`, a one-shot container that applies migrations as `app_owner` and exits (`Exited (0)` is correct);
3. `api` (http://127.0.0.1:3000/api/health) as `app_runtime`, and `worker` as `app_runtime` plus `app_queue` (its job queue), only if `migrate` succeeded.

`web` (http://127.0.0.1:8080) starts alongside without waiting: Caddy serves the built app and passes `/api` to `api` (ADR 0023). If the API isn't up, the page loads and its badge says it can't reach the server.

| Task | Command |
| --- | --- |
| Status | `docker compose ps -a` |
| Logs (JSON lines) | `docker compose logs api worker migrate` (Caddy: `docker compose logs web`) |
| Check the web server's headers | `curl -I http://127.0.0.1:8080/` |
| Is the database reachable? | `curl http://127.0.0.1:3000/api/health/ready` (503 means no) |
| Stop (data kept) | `docker compose stop` |

For day-to-day coding, run only the database (`pnpm db:up`) and the API and web app on the host with `pnpm dev`, which rebuilds and reloads on every save (open http://127.0.0.1:5173). Port 3000 can only be used by one of the two at a time, so `docker compose stop api` first if the containers are running.

**PDFs need the worker.** `pnpm dev` starts it too, with the Chrome installed on the computer; if `docker compose up` already runs a `worker`, either one may take the job. `.env` needs `QUEUE_DATABASE_URL`, or the worker stops and downloads never get ready.

## Every day

| Task | Command |
| --- | --- |
| Start | `pnpm db:up` |
| Stop (data kept) | `docker compose stop` |
| Apply new migrations | `pnpm db:migrate` |
| New migration from schema changes | `pnpm db:generate` (review the SQL before committing) |
| Hand-written migration | `pnpm db:generate --custom --name=<what_it_does>` |
| Logs | `docker compose logs db` |
| Read the app's emails (confirmation, reset links) | http://127.0.0.1:8025 (Mailpit; nothing leaves the computer) |

## Connecting with psql

```powershell
# As any role; inside the container no password is checked
docker compose exec db psql -U postgres -d business_software
docker compose exec db psql -U app_runtime -d business_software
```

The image trusts every connection made from inside the container, even over `127.0.0.1`. Passwords are only checked for connections from outside it, such as the app, `pnpm db:migrate`, or a GUI client on `127.0.0.1:5432`. A wrong password there gets `password authentication failed` (`28P01`).

## Tenant tables in psql

Every business table has Row-Level Security (ADRs 0006, 0027). As `app_runtime` or `app_owner` it looks empty, and inserts are refused, until you pick a business for the session:

```sql
select id, name from businesses;  -- 0 rows: no business set
select set_config('app.business_id', '<business id>', false);  -- false: for the whole psql session
select id, name from branches;    -- that business's rows only
```

The app always uses `true` (one transaction only), through `withBusiness`. The `postgres` superuser skips RLS entirely, even `FORCE`d, so it sees every business: use it only for looking, never for app work.

`FORCE` filters `app_owner` too, which has two traps (ADR 0027):

- **A data migration as `app_owner` changes 0 rows, with no error.** Wrap the statement in `ALTER TABLE … NO FORCE ROW LEVEL SECURITY` / `FORCE ROW LEVEL SECURITY` inside the migration, and test the row count.
- **`pg_dump -U app_owner` fails** on tenant tables, and `--enable-row-security` makes it succeed with **empty** tables. Dump as `postgres` locally. On RDS no role has `BYPASSRLS`, so the nightly backup dumps as the read-only role `app_backup` **with** `--enable-row-security`, which works only because every tenant table has a `backup_read` policy for it (ADR 0037, `docs/devops/backup-restore.md`).

### The entry log

`entry_log` is a tenant table like the others, and it is **append-only** (ADR 0028): `app_runtime` may only insert and read. With a business set:

```sql
select created_at, actor_id, action, entity_type, reason, before, after
  from entry_log order by id desc limit 20;  -- newest first; order by id, not created_at
```

Order by `id`: entries written in one transaction share `created_at` (it's the transaction's start time), but their UUIDv7 IDs keep the order. `UPDATE`, `DELETE` and `TRUNCATE` fail with `permission denied` as `app_runtime`, even for debugging. That's the point: fix a wrong entry by recording a correcting one, never by editing.

## Things to know

- **Email settings (ADR 0040).** `.env.example` sends to Mailpit (`MAIL_TRANSPORT=smtp`, `SMTP_URL=smtp://127.0.0.1:1025`); inside Compose the api uses `smtp://mailpit:1025` and links open `http://127.0.0.1:8080`. With `MAIL_TRANSPORT` unset or `none`, nothing is sent and the API logs one line with the subject. `EMAIL_LIMITED=true` shows the demo's "email reaches verified addresses only" notice.

- **A volume made before 2026-11-19 has no `app_backup` role,** so migration 0007 fails with `role "app_backup" does not exist`. Create it once, then migrate:
  ```bash
  docker compose exec -T db psql -U postgres -d postgres -v ON_ERROR_STOP=1 < packages/db/bootstrap/create-backup-role.sql
  pnpm db:migrate
  ```
  Locally it gets no password, so it can't log in over TCP; local backups use `postgres`.
- **An `.env` made before 2026-11-21 misses newer keys** (`APP_QUEUE_PASSWORD`, `QUEUE_DATABASE_URL`, `MAIL_TRANSPORT`, `SMTP_URL`, `MAIL_FROM`, `APP_URL`), and `pnpm db:up` stops with "required variable … is missing a value". After pulling, compare the key names: `diff <(grep -oE '^[A-Z_]+=' .env.example | sort) <(grep -oE '^[A-Z_]+=' .env | sort)`, copy the missing ones from `.env.example`, and give the passwords random values.
- **A volume made before 2026-11-21 has no `app_queue` role or `pgboss` schema,** so the worker fails to start with `password authentication failed for user "app_queue"`. Create them once (the file is safe to run again; it needs `APP_QUEUE_PASSWORD` from your `.env`):
  ```bash
  docker compose exec -T -e APP_QUEUE_PASSWORD=<the queue password from .env> db psql -U postgres -d postgres -v ON_ERROR_STOP=1 < packages/db/bootstrap/create-queue-role.sql
  ```
- **The job queue (ADR 0022).** The worker runs pg-boss as `app_queue`, which owns only schema `pgboss`: it can't read a business table, and `app_runtime` can't touch `pgboss`. Only the worker has `QUEUE_DATABASE_URL`; `pnpm dev` runs the api and the worker (since P1.15 PR 2, for PDFs). Queue tables are scratch data: the nightly backup leaves schema `pgboss` out, and the outbox table (a later task) keeps the permanent record.
- **The bootstrap runs only on an empty volume.** Changing a password in `.env` later does nothing by itself. Change it in the database too: `ALTER ROLE app_runtime PASSWORD '...'` as `postgres`.
- **`docker compose down` is safe.** It removes the container, not the volume.
- **`docker compose down -v` deletes the database** (the `pgdata` volume). Ask the owner first (`CLAUDE.md` rule 7). It's only ever needed to rerun the bootstrap from scratch.
- **Port 5432 already in use** (e.g. a PostgreSQL installed on Windows): stop that service, or change the left side of `127.0.0.1:5432:5432` in `compose.yaml` and the port in `MIGRATION_DATABASE_URL`.
- **An owner who signed up before migration `0006` (P1.4) can't log in.** Login by email reads `auth.owner_logins`, which signup fills from P1.4 on, and the migration can't backfill it (it runs as `app_owner`, which `FORCE` RLS shows no `users` rows; ADR 0039). Sign up again with another email. Those old businesses stay in the database; wiping the volume to start clean needs the owner's OK (above).
- **`pnpm test` needs Docker too.** The integration tests start their own throwaway PostgreSQL, separate from this one.
