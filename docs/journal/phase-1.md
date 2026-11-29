# Phase 1 — Core selling

Done: 2026-11-01 to 2026-11-29 (the fast track ran 2026-11-17 to 11-29), 80 squash-merged commits on `main` (`git log`), pull requests #25 to #90. The detailed diary is `INTERVIEW_LOG.md`. Written 2026-11-29, the last day of the fast track.

**In one line:** a shop can sign up, log in, add items and stock, sell at the counter with GST, print the bill, put it on udhaar and see who is late, with staff, branches, alerts and attendance around it. The database keeps each shop's data apart and keeps its history from being edited. Salary, returns, purchases, the AI assistant and two DevOps stages are not built. They are listed in "Going to the backlog" at the end of this file, with the reason each one waits.

**Still open on 2026-11-29:** #86 (demo data) and #89 (owner dashboard) are merging 2026-11-29, so this file describes them but does not count them in the numbers below. The live run (migrations 0013 to 0022 on RDS for the first time) had not happened when this was written.

## What we built

- **2026-11-01 (P1.1 tenancy & data safety):** the first tables, `businesses` and `branches`, with Row-Level Security forced on, so even the owner role is filtered. The app reaches business data only through `withBusiness` (or `withNewBusiness` at signup), which sets the business for one transaction with `set_config(…, true)`. No business set means no rows and no inserts. A pooled connection reused after a transaction sees nothing, and a test proves it. IDs are UUIDv7 from PostgreSQL 18's `uuidv7()`. Signup sets the new business's ID before inserting it, so it passes the same policy with no bypass. A guard test reads PostgreSQL's catalogue and fails CI if any table breaks one of 8 rules (RLS, `FORCE`, the one correct policy, `business_id`, grants, business-scoped foreign keys, no materialized views); 16 probe tables prove it. The design was approved section by section; a fresh review found three leaks past the first guard and two `FORCE` traps (data migrations, `pg_dump`), all fixed or written down. 241 tests. ADR 0027.
- **2026-11-02 (P1.2 entry log recording):** the audit log, built before any feature changes data so no history is missing. One tenant table, `entry_log`, that the app's database user can only insert into and read: the migration revokes UPDATE, and DELETE was never granted. Each row has who (`actor_id`, NULL = the system; the key to users waits for P1.4), what (`action`, `entity_type`, `entity_id`), why (`reason`) and old → new (`before`/`after` JSON). One helper, `recordEntry(tx, entry)`, takes a transaction, not the database, so the row commits or rolls back with its action; it refuses a stock adjustment without a reason and a missing actor. The guard grew from 8 to 11 table rules plus function and role checks, now over every schema and over effective (inherited and column-level) rights, proven by 28 probes. A fresh review found five more ways to reopen the log or leak data, all fixed test-first. 262 tests. ADR 0028.
- **2026-11-02 (Module 00 open questions, no code):** settled the rules signup and login depend on, before designing their tables.
  - Owner auto-lock: 5 minutes, settable from 1 to 30. A staff session ends after 30 idle minutes.
  - The owner logs in with email. Staff log in with a username that only has to be unique within the shop, because the counter computer remembers which shop it belongs to.
  - A forgotten owner password is reset by an email link or a printed recovery key. The owner resets staff passwords.
  - Staff who leave are deactivated, never deleted. Each staff member has one home branch.
  - Signup gained the owner's email (6 fields).
- **2026-11-10 (deep scan, before opening the AWS account):** a full read of the code, the migrations, the pipeline and the plan, plus 18 attacks on a live database as the app's own role. Tenant isolation and the no-delete rules held. Four bugs were in how the API fails, not in what it does, and each got a failing test first:
  - A database connection lost in the middle of a transaction crashed the whole API process.
  - Any request failing on a query would have logged the query's values (customers' data), because Nest's default error handler logs the error object.
  - An error nothing caught was printed by Node as a whole object, skipping the messages-only rule.
  - The log gave no reason at all when `localhost` refused the connection.

  The plan had gaps too, now filed under their tasks in `PROGRESS.md`: the worker can't see any business's rows without a cross-business read; the public demo login and its "reset" clash with the no-delete rule; login isn't the only lookup that happens before a business is known. 272 tests.
- **2026-11-10 (plan and technology review, no feature code):** every technology checked with evidence (`docs/plans/2026-11-10-plan-review.md`). The stack stays. Experiments corrected four assumptions: pg-boss needs `createSchema: false` to run as its restricted role; the Graviton server is ARM64 while CI builds x86 images (both images were built and run on ARM64); tests don't need the SWC plugin; Argon2id is built into Node 24. The order of work changed to **demo-first**: cloud stages 5, 6 and 7 before any feature, then the shortest path to a printed bill, then demo data, then the rest.
- **2026-11-12 (DevOps stage 4, cloud guardrails, no code):** the owner opened the AWS account and Claude checked it in the console (read-only, except one budget). Free plan, $100 of credits until 2027-05-12, nothing running. The account came from AWS's new projects-based sign-up experience. It has no IAM users for people, and the Free plan project is locked to **Sydney**, so the runbook written for the old experience no longer fitted. To keep the project fully free, the owner chose Sydney over an irreversible upgrade. A $15 monthly budget alerts on real spend, with credits filtered out. ADR 0030 replaces ADR 0029, and the runbook was rewritten.
- **2026-11-12 (DevOps stage 5 part 1, prep, no resources created):** AWS CLI v2 and Terraform installed. The laptop signs in with `aws login` (temporary credentials from the console session, no access keys; ADR 0031). Checked in Sydney that the server type, PostgreSQL 18.6 and Ubuntu 26.04 ARM64 are available; priced every resource with the Pricing API ($0.0512 per running hour + $4.73 a month); measured 0.2 s extra latency from India. The owner chose an auto-assigned IP with DuckDNS, Ubuntu, and a nightly stop (ADR 0032). The Terraform plan for parts 2 and 3 waits for the owner's OK.
- **2026-11-15 to 11-17 (a new AWS account, ADR 0033):** signing in to the first account kept failing and nothing had been built there yet, so the owner opened a new one before the first `apply`. It is on the Free plan with $100 of credits until 2027-05-17, and Mumbai (`ap-south-1`) works on it. Everything built from here on is in Mumbai, so the Sydney lines above describe 2026-11-12 to 11-17 only. The first CLI sign-in had landed on the root user, which had no MFA, so the work uses an admin IAM user with MFA. Switching cost almost nothing because the first account's setup was Terraform and notes, not console clicks.
- **2026-11-18 (DevOps stage 5 part 3, the skeleton live, PR #26):** https://business-software.duckdns.org serves the app over HTTPS (Caddy, Let's Encrypt), with the database on RDS.
  - ARM64 images are built on GitHub Actions for every commit on `main` and stored on GHCR, tagged by the commit hash.
  - A deploy is one Systems Manager Run Command: the server fetches the repo at that commit and runs its install script. No SSH.
  - App passwords and the DuckDNS token are SSM SecureStrings that Terraform writes but never stores.
  - The RDS admin isn't a superuser, so the roles script switches to `app_owner` for its grants, and a new test runs it as a non-superuser.
  - A stop and start brought the site back on a new IP in 73 s. ADR 0034.
- **2026-11-18 (P1.12 GST engine, PR #25):** one pure function computes every number on a bill (inclusive and exclusive prices, CGST+SGST or IGST, composition, item and bill discounts, round-off) in whole paise, plus Indian state codes. Owner's answer: a ₹X bill discount means the customer pays exactly ₹X less.
- **2026-11-19 (P1.3 Signup & business setup, PR #27):** signup creates the business, its head-office branch, the owner (Argon2id, ADR 0035) and a recovery key shown once, in one transaction with an entry-log row. The settings page and API save business, feature and lock-time settings, logging only what changed. Every route must declare a permission or `@Public()`, and a census test proves it (ADR 0036). Two reviews and a real-app check found 13 problems, all fixed test-first. 1,082 tests.
- **2026-11-19 (fast track Day 3: sitting 2, P1.7, P1.4 PR 1, stage 7; PRs #30–#34):** three lanes ran at once as background agents, each in its own git worktree, merged one at a time.
  - **Sitting 2:** Modules 05–07 decided in about an hour; D4 means only the database sets an entry log row's ID and time.
  - **P1.7 Items:** six tenant tables (items, packs, barcodes, categories, own units, per-branch low-stock levels), an `item_name` ICU collation, an API with versioned saves (`409 stale`), barcode lookup and in-store EAN-13 codes, and the Items page with scanner input. The guard gained rules for unique keys, unvalidated foreign keys and schema access.
  - **P1.4 Login, PR 1:** owner by email, staff by username on a remembered counter computer; sessions stored as hashes; the one cross-business lookup in a schema the app can't touch (ADRs 0038–0039); lock screen, CSRF, rate limits counted before hashing.
  - **Stage 7 backups:** the RDS master can't bypass RLS, so a read-only `app_backup` role reads every tenant table through its own policy; nightly dumps go to an S3 bucket that refuses overwrites; a restore drill compares row counts (ADR 0037).
  - Every PR got a code review (high): 39 findings across four PRs, all fixed test-first. 1,399 tests.
- **2026-11-20 (fast track Day 4, first half: stage 6, P1.4 PR 2, P1.8 PR 1; PRs #35, #37, #38):** three lanes again, merged one at a time.
  - **Stage 6 CD:** a merge to `main` starts a deploy that waits for the owner's approval in the GitHub `demo` environment (only `main` may use it), signs in to AWS through OIDC with no stored key, backs up first, deploys one commit over Run Command, checks health and rolls back. A repository variable, `DEPLOY_HOLD`, stops every run unless it is exactly `off`. Two reviews found 18 problems (among them a job timeout that skipped the rollback, credentials expiring before a rollback, two installs overlapping); 41 script checks with fake `aws` and `curl` now run in CI. Applied: 3 IAM resources, $0.
  - **P1.4 PR 2:** email confirmation, password reset by link and by recovery key, a new recovery key, change password, remembered computers. Email goes through one interface: SES on the server with no password anywhere, Mailpit on the laptop (ADR 0040). The owner chose to limit recovery-key tries per IP only, so knowing an owner's email can't lock them out.
  - **P1.8 PR 1:** the stock ledger. Every change is a row in an append-only `stock_movements` table; `item_stock` holds the current quantity and average cost per item per branch; `moveStock` is the only code that writes either. Rows are locked in item order so two counters can't sell the same last unit or deadlock; database timeouts end a stuck wait with a `503` the screen retries (ADR 0041). The owner answered seven design questions.
  - Code reviews: 32 findings across three PRs. 1,576 tests on `main` after the three merges.
- **2026-11-20 to 11-21 (fast track Day 4, second half and finish: PRs #40, #41, #42, #44):** the usage limit stopped Day 4's second half, and it was finished one lane at a time.
  - **P1.8 PR 2, the stock screens (#44):** a Stock column with Low / Out of stock / Below zero badges and a low-stock filter, a Stock card per branch on the item page (opening stock, adjust, history), and a Settings switch to warn or block below zero. Checked in Chrome on a fresh business, and the audit query matched (stock equals the sum of its movements).
  - **Email (#42):** the api in its container can't reach the server's role, so a mail-only role is assumed on the host and handed to the api read-only. Applied ($0); the sender is verified.
  - **P1.13 design (#40) and the sitting 3 sheet (#41)** merged; billing code waits for the owner's 12 answers.
  - **EC2 capacity:** keep `t4g.small`, move to `ap-south-1b` (ADR 0042). 1,610 tests.
- **2026-11-21 to 11-22 (sessions 29 to 31, fast track Days 5 to 7: PRs #51 to #65):** the pieces the counter stands on.
  - **P1.13 billing page (#51 to #59, ADR 0043):** shared billing rules and the 1.5% GST rate (#51); a catalogue copy kept in the browser, with a sync that overlaps by 60 seconds so a late commit is never missed (#52); customers (#54); held bills, owner approvals and logged discards (#55); the page with scan, search and cart (#58); discounts, customer, payment and held bills at the counter (#59). Why a copy in the browser: the measured round trip to the server was too slow for one call per scan.
  - **P1.5 staff (#61 API, #63 screens, ADR 0044):** staff logins with per-person permissions. Only the changes from the defaults are stored, and permissions are read on every request, so nothing needs to be invalidated.
  - **P1.6 branches (#64 API, #69 screens, ADR 0045):** the computer decides the branch; the owner's picker only changes what pages show.
  - **P2.7 jobs and alerts (#60 queue, #62 deploy of the queue role, #65 alerts API, ADR 0046):** pg-boss runs as its own database role. Alerts are raised and cleared in the same transaction as the stock change.
- **2026-11-22 (session 30, fast track Day 7: PRs #68, #69, #70):** the alerts bell and Settings → Alerts (a dismissed low-stock alert shows again when the item runs out, by storing the type the person dismissed); the branch screens, which finish P1.6's code (ADR 0045); and P1.14's API: `POST /api/bills` re-prices and re-checks every rule in one transaction, takes a no-gap invoice number from a locked counter row, stores the bill append-only (ADR 0047) and takes the stock out. The decided invoice format broke CGST Rule 46's 16-character limit; the owner chose `label/26-27/42`. Tests written after the code were mutation-checked by switching rules off.
- **2026-11-22 to 11-24 (sessions 31 and 32, Days 7 and 8: PRs #72 to #79):** saving a bill at the counter, and staff attendance.
  - **P1.14 PR 2 (#73):** Enter saves a paid bill, "Bill saved" shows change and stock warnings, and Settings has the invoice-number prefix. After a lost answer the bill stays locked so one sale can never become two.
  - **P2.3 staff and attendance (#74 API, #79 screens, ADR 0048):** staff records, salary rates that only grow (append-only), a register, a month view and shop holidays. Only the exceptions are stored; every other day is computed. Salary itself (P2.4) was not built.
  - **The portfolio cut (#75, ADR 0049):** the owner moved the features that matter least for a portfolio to the backlog, without changing the quality bar (see "What was deferred").
  - **Fixes from the Chrome check (#78):** a "Connecting to the server" screen instead of a blank page, the real next invoice number in Settings, and "Coming later" on the six switches whose features are deferred.
- **2026-11-24 to 11-29 (sessions 33–35, fast track Days 9–14: PRs #81–#85, #87):** udhaar and printing.
  - **P1.18 udhaar (#82 API, #85 screens, ADR 0050):** an append-only ledger per customer; payments clear the oldest bills first, computed from the ledger (`unpaidEntries`), never stored; credit limits that warn or need the owner's password; an advance used on the next bill. At the counter, Udhaar (Alt+5) and From advance (Alt+6); a Customers page with the balance, a credit meter and Record payment (Alt+P).
  - **P1.19 udhaar views (#87):** overdue in four buckets (1–30, 31–60, 61–90, 90+ days late), "collected" over the last seven days, who owes the most, and a reminder list with click-to-chat WhatsApp (ADR 0049). All of them read the same `unpaidEntries`.
  - **P1.15 printing PR 1 (#84):** 80/58 mm receipts and A4 invoices from the browser, the Bills page and printing settings per computer. The PDFs (PR 2) were not built.
  - Chrome checks found three bugs the tests had missed (focus stuck on the print frame, From advance taking the whole bill, bucket amounts overflowing at 1024 px). 2,854 tests on `main`.
  - **Sitting 3 (#81):** Modules 04, 08 and 09 were finalized, so every module for v1 is decided.
- **Merging 2026-11-29 (#86 and #89):** both were still open when this was written.
  - **P1.20 demo data (#86, ADR 0016 note):** a seeded kirana shop with items, bills and udhaar, and one-click demo logins for the owner and a cashier. A review found two problems, both fixed test-first: a visitor could rename the cashier login and break the button for everyone, and the seed now adds today's bills up to the real time, none before 08:00 India time.
  - **P2.9 owner dashboard (#89):** half days count as Present and services stay out of gross profit (the owner's answers). It is built on #86 and had not run CI when this was written.

## Stack choices vs alternatives

| Area | Chose | Over | ADR |
| --- | --- | --- | --- |
| IDs | UUIDv7 from `uuidv7()` | UUIDv4, serial integers | 0027 |
| Where RLS policies live | In the Drizzle schema via `tenantPolicy()`; `FORCE` and the function hand-written in the migration | All hand-written SQL; an event trigger | 0027 |
| Setting the business | `withBusiness` / `withNewBusiness` with a transaction-local `set_config` | `SET LOCAL`; a bypass role for signup | 0027 |
| Keeping future tables safe | A catalogue guard test with probe tables | Code review and a checklist | 0027 |
| Who did it, before users exist | Nullable `actor_id`, key added in P1.4 | A minimal users table now; a free-text name | 0028 |
| Old → new values | Two jsonb columns, `before` and `after` | One row per changed field; a precomputed diff | 0028 |
| Action names | Text column + a TypeScript list | A database enum (a migration per new action) | 0028 |
| Owner password reset (product rule) | Email link + printed recovery key | SMS OTP (per-message cost, DLT registration); recovery key only | Module 00 #30–#33 |
| Staff login (product rule) | Username unique within the shop; the counter computer remembers the shop | A shop code typed at every login; usernames unique across the app | Module 00 #28 |
| AWS Region | Sydney `ap-southeast-2`, the Free plan project's assigned Region | Mumbai via the Paid plan + advanced features (irreversible, card chargeable); a second project in Mumbai (unknown if allowed) | 0030 |
| Cost alarm | AWS Budget on gross cost (Credit and Refund excluded), $15 a month, actual and forecast alerts | Default budget (credits hide spend); a Paid plan spend limit | 0030 |
| When to start the cloud | Now, running only for sessions and demos (~$10 a month) | AWS at the end (the 6-month clock runs anyway; no live demo for placements) | 0011, 0030 |
| Laptop sign-in to AWS | `aws login` with a named profile + `allowed_account_ids` | IAM user access keys; AWS's Agent Toolkit setup; IAM Identity Center (needs an Organization) | 0031 |
| Server's public address | Auto-assigned IPv4 + DuckDNS updated at boot | Elastic IP (billed even while stopped, $3.65 a month) | 0032 |
| Server OS | Ubuntu 26.04 LTS ARM64 | Amazon Linux 2023 (no automatic updates, Compose installed by hand) | 0032 |
| Forgotten-server guard | Nightly EventBridge Scheduler stop at 23:30 IST | A budget action (fires only after $15 is spent) | 0032 |
| Image registry | GHCR, public, pushed by the workflow's own token | Amazon ECR (billed storage, needs OIDC first); pushing from the laptop | 0034 |
| Deploying | Run Command by commit hash: the repo's files and the images at one hash | SSH and `git pull`; a deploy agent | 0034 |
| Password hashing | Argon2id from Node's built-in `crypto` | bcrypt; an argon2 npm package with native code | 0035 |
| Login email alphabet | Printable ASCII, in the schema and a database CHECK | Unicode normalisation (NFKC) plus look-alike detection | P1.3 review |
| Backups under forced RLS | A read-only `app_backup` role with its own `backup_read` policy on every tenant table, checked by the guard and by the dump script | `pg_dump` as the RDS master (can't bypass RLS); lifting `FORCE` during the dump | 0037 |
| Backups can't be destroyed | S3 bucket policy denies uploads without `If-None-Match: *`; the server may only add files | Plain `PutObject` (a taken-over server could overwrite history); S3 Object Lock | 0037 |
| Login by email before the business is known | One `auth.owner_logins` table the app can't read, reached by two pinned `SECURITY DEFINER` functions | A `BYPASSRLS` role; a global users table | 0039 |
| Sessions | Random token in a `__Host-` cookie carrying the business ID, stored as SHA-256 | JWTs (can't be revoked); plain tokens in the database | 0038 |
| History can't be backdated | Column-level INSERT grants: the database sets `entry_log.id` and `created_at` | A trigger that overwrites them silently; a seed-only role | D4, 0028 note |
| Who may deploy | GitHub environment `demo` (owner approves, `main` only) + OIDC role trusted only for that environment + `DEPLOY_HOLD` kill switch | An AWS access key in GitHub secrets; deploying every merge with no approval | 0012 note, stage 6 |
| Sending email | One Mailer interface: SES through the server's role, Mailpit locally, `none`, a fake in tests | SMTP with a stored password; a paid email API; no email at all | 0040 |
| Recovery-key brute force | Limit wrong keys per IP; a right key is never refused | Limit per email (anyone knowing the email can lock the owner out) | `00` #41 |
| Stock | Append-only movements + a balance row per item per branch, written only by `moveStock` | Summing movements on every read; editing a quantity column in place | 0007, P1.8 design |
| Two counters, one item | `SELECT … FOR UPDATE` in item-ID order, plus `lock_timeout` 3 s → `503` and one retry | SERIALIZABLE transactions and retry loops; advisory locks | 0041 |
| AWS account and Region (update, 2026-11-17) | A new Free plan account in Mumbai `ap-south-1`, admin IAM user with MFA, guardrails as code. The Sydney choice above held only from 2026-11-12 to 11-17. | Staying in Sydney (about 5x the latency from India, 15 to 25% dearer) | 0033 |
| Server size when EC2 refused to start | Keep `t4g.small`, move to `ap-south-1b` | Retry in `1a`; `t4g.micro` (1 GB); an x86 type; a capacity reservation | 0042 |
| How the billing screen finds items | A copy of the catalogue in the browser's memory, synced by `updated_at` with a 60-second overlap; the server re-prices at save | A server call per scan; a copy in IndexedDB; pushing changes with SSE or WebSockets | 0043 |
| Staff permissions | Store only the changes from the defaults, read on every request | A full list per person; permissions copied into the session | 0044 |
| Which branch a screen works in | The computer decides; the owner's picker only changes what pages show | The picker switches the session; a branch box on every form | 0045 |
| Stock alerts | Raised and cleared in the same transaction as the stock change | Through the outbox and the worker; worked out when someone looks | 0046 |
| Saved bills | Append-only `bills`, `bill_lines`, `bill_payments`, with copies of everything printed; a cancel will be its own row (P1.16) | A `status` column with one UPDATE grant; editable bills with a history table | 0047 |
| Attendance | Store only the marks people make; a function gives every other day its default | A row per person per day, made nightly or when the register opens | 0048 |
| WhatsApp in v1 | Click-to-chat links the owner sends | No WhatsApp; the Cloud API sender now (ADR 0010 stays for P2.8) | 0049 |
| Udhaar | An append-only ledger, one locked balance row per customer, unpaid bills computed on read (`unpaidEntries`) | An allocations table of which payment cleared which bill; no balance row | 0050 |

## Mistakes and what I learned

- **My type rule didn't hold until a test checked it.** `withBusiness` must not accept a transaction (the setting would outlive a savepoint), and a `@ts-expect-error` test showed TypeScript accepted one anyway: types match by shape, not name. Narrowed the parameter to a type only a real pool has. Lesson: "this must not compile" needs a test too.
- **My guard only caught the attacks I had thought of.** The reviewer showed three more on a live database: an extra permissive policy (policies are ORed), single-column foreign keys (foreign-key checks skip RLS) and a materialized view (never filtered). Lesson: a fresh attacker finds what the author can't; add a failing probe for each before fixing.
- **A safety setting had side effects I hadn't written down.** `FORCE` filters the owner role, so a data migration as the owner changes 0 rows silently, and `pg_dump` as the owner fails or writes empty tables. Lesson: for every safety feature, ask what else it stops.
- **I committed the plan before scanning it.** Scanned the commit straight after (clean). Lesson: the scan goes before every commit, docs included.
- **"Can the app UPDATE this table?" has more than one answer.** My append-only check asked `has_table_privilege(…, 'UPDATE')`. The reviewer showed three other ways in: a column-level grant (`has_any_column_privilege` is true), a plain view (it checks rights as its owner, who owns the log), and a `SECURITY DEFINER` function granted to the app. Lesson: guard the outcome ("can app_runtime change a row?"), not the one grant I imagined.
- **A type isn't a runtime check.** `actorId: string | null` makes forgetting "who" a compile error, but untyped code can still pass `undefined`, which became NULL, meaning "the system". One line at runtime closes it.
- **A test helper pointed at the wrong database.** The superuser URL named the container's default database, so a schema probe "didn't exist". Lesson: when a setup step fails, check where it ran before changing the test.
- **The list of open questions wasn't complete.** Answering "how to reset a password" (by email) made email a login detail, and that exposed a question nobody had listed: what owners and staff type to log in. Lesson: after answering each question, ask what it changes downstream.
- **I had tested the idle half of a failure and assumed the other half.** A test killed the database's *idle* connections and the API survived, so I believed a database restart was covered. pg-pool removes its `error` listener from a connection the moment it's checked out, and every transaction checks one out. Lesson: for each failure, ask what state the system is in when it happens, and test the busy state too.
- **A rule I wrote down wasn't the framework's default.** "Never log the error object" was in `secrets.md` and in my own code, but the first unexpected error in a request would have gone through Nest's handler, which logs exactly that. Lesson: a rule about logging has to be enforced at every exit: my code, the framework's handler and the runtime's crash report.
- **My runbook described an AWS that had changed.** It was written in early November for IAM users and a Mumbai default. The account I opened came from the new experience (September 2026): no IAM users for people, and a Region lock. Lesson: before following cloud steps, look at the real account; providers change their onboarding faster than notes age.
- **A cost alarm can be blind.** AWS Budgets subtracts credits by default, so an alert at $5 would never fire on a credit-funded account. Lesson: check what a monitor measures, not only that it exists.
- **My latency guess was half the real number.** ADR 0030 guessed 0.1–0.15 s for Sydney; measured, it's 0.2 s per round trip, which alone breaks the 200 ms scan target. Lesson: measure before it shapes a design; here it changed how the billing screen must look up items.
- **Old credentials were waiting on the laptop.** A working access key for a finished project was the default AWS profile, one forgotten `--profile` away from building in the wrong account. Lesson: before cloud work, check what credentials the tools will pick up, and pin the account in Terraform.
- **CI was red for four pushes and I didn't look.** The db tests needed a build of the shared package that only my laptop had. Lesson: read CI on every push, and when local and CI disagree, look for local state first.
- **Two of my "failing" tests had never failed.** Leftover data or a no-op input made them pass without the fix. Lesson: run each new test against the old code first.
- **My editing tool decoded the escapes I wrote**, so tests held invisible characters a reviewer couldn't see. A scan for format characters found them. Lesson: check the bytes of what you test, not how it looks.
- **My first deploy-script fix didn't work**: `python -I` ignores `PYTHONUTF8`. The review reproduced it. Lesson: test a fix in the same conditions as the bug (piped, not on a terminal).
- **Every one of the four Day 3 PRs had real bugs CI didn't catch.** Green checks and a lane's own tests passed, yet a review found 39 problems, among them a backup restore that would have failed on RDS, a login limit beaten by parallel guesses, and a form that could overwrite another counter's change. Lesson: a fresh-context review before every merge is part of "done", not an extra.
- **A merge between lanes broke the backup.** Login added the `auth` schema; the backup role couldn't read it, so every nightly dump would have failed. The restore test caught it only because it runs the real `pg_dump`. Lesson: a cross-cutting rule (every table is backed up) needs a test that sees new tables automatically.
- **I planned for four lanes and hit the usage limit three times.** Each stop cost a resume, and once an RDS start was left in flight. Lesson: size parallel work to the real budget, and check cloud state after any interruption.
- **A merge with no conflict markers was still broken.** Two lanes each added a `CLOCK` token, and a test from one lane didn't know the other lane's new settings field. Only the type-check and full test run after merging `main` showed it. Lesson: after every merge between lanes, run every check, not just resolve the markers.
- **My lane instructions allowed a force-push, and the permission check refused to start the lane.** The project rule is no force-push without the owner; merging `main` in was always the safe way. Lesson: when a safety rail stops you, change the approach, not the rule.
- **The session started with two tools down:** the AWS sign-in had expired and Docker Desktop wasn't running after a restart. Lesson: check sign-ins and services before cloud or database work, not when the first command fails.
- **A plan step trusted a sentence in my own ADR.** ADR 0027 said backups could run "as the RDS master"; AWS's docs say the master can't bypass RLS. Lesson: re-check a stored claim against the source when a design leans on it.

- **A test fixture nicer than real data hid a bug.** The API tests' owner had a name, which the real signup never sets, so the history's "By" column was blank for every real owner. Only signing up fresh in Chrome showed it. Lesson: build test users the way the app builds them, then add only what a test needs.
- **A PR title over 72 characters failed CI twice this week.** Lesson: count before `gh pr create` (`echo ${#T}`).
- **A stacked PR conflicted everywhere after the first one was squash-merged.** Lesson: replay only the second PR's own commits on `main`, and record it as a merge instead of force-pushing (interview log, 2026-11-29).
- **A test fixture without a type let a contract change through.** Lesson: type test data with the API's contract type, so a merge breaks the type-check, not the run.
- **A lost answer is a third state.** After a timeout the first save may already have committed. An edited resend under the same key was refused, and the old message said "start a new bill", which would have sold the same goods twice. Lesson: freeze the bill after a lost answer and retry only with the same key (interview log, 2026-11-22).
- **I reported a Chrome check as passed when it was not.** The window was meant to be 1024 px but the resize did nothing, light mode was never looked at, and one agent's mutation check was reported as the reviewer's. Lesson: prove the test's own conditions first, and list what was not checked and who saw what (interview log, 2026-11-24).
- **After an auto-print the counter stopped hearing the scanner.** Printing a hidden frame needs focus on that frame, and nothing gave it back. Unit tests replaced the print module, so none could see it. Lesson: a test double hides what it replaces; the one small file that touches the browser's print got its own tests (interview log, 2026-11-28).
- **A unit test had locked in a wrong message.** "From advance" took the whole bill and said "Only cash can be more than what's left". Using the screen as a cashier showed it. Lesson: a test can confirm a wrong behaviour as easily as a right one.
- **A command chained with `;` committed after a failed check.** Lesson: chain with `&&` so a failure stops the next step (interview log, 2026-11-29).

## The hardest bugs and gotchas

These are the ones that took the most thinking. Each has its full entry in `INTERVIEW_LOG.md`.

1. **Forced RLS changes what the owner role can do.** A data migration changed 0 rows with no error, and `pg_dump` came out empty. Fixed by running backfills between `NO FORCE` and `FORCE` in one transaction, with a test that migrates from the old schema with real rows, and by a read-only backup role with its own policy (ADR 0037).
2. **The API crashed when the database restarted mid-transaction.** pg-pool listens for `error` only on idle connections, and Node ends a process on an `error` event with no listener. Found in the 2026-11-10 scan; fixed with a test that kills the backend mid-transaction.
3. **Customer data would have reached the logs.** Nest's default handler logs the error object, and a failed query's error carries its values. Replaced with a filter that logs one line.
4. **Two counters, one last unit.** Solved with row locks taken in item-ID order and database timeouts (ADR 0041). A related race, "mark the old one used, then insert", was found in review and fixed.
5. **A retry that comes back while the first save is still running, and a lost answer.** Invoice numbers come from a locked counter row, not a sequence, so there are no gaps (ADR 0047). The counter freezes the bill after a lost answer.
6. **A decided invoice number broke the law.** The first format was longer than CGST Rule 46's 16 characters. The owner chose `label/26-27/42`.
7. **A merge between lanes broke the backup.** Login added the `auth` schema, and the backup role could not read it. Only a restore test that runs the real `pg_dump` saw it.
8. **EC2 had no capacity.** The same `t4g.small` was refused in `ap-south-1a` on two days running; the fix was another zone (ADR 0042).
9. **The first deploy was refused at the AWS sign-in.** GitHub sends an immutable OIDC subject made of IDs, and the role expected names. Fixed in #47.
10. **Stacked PRs after a squash merge.** They conflicted everywhere. Replaying only their own commits and recording the result as a merge avoided a force-push.

## What was measured

Every figure here comes from `INTERVIEW_LOG.md` (Numbers to remember), `PROGRESS.md`, an ADR or `git log`.

| What | Value | Source |
| --- | --- | --- |
| Tests on `main`, 2026-11-29 | 2,854: 1,196 shared, 131 print, 673 web, 363 db, 491 api | Numbers table |
| How the test count grew | 241 (P1.1), 272 (after the 11-10 scan), 1,082 (P1.3), 1,399 (Day 3), 1,576 and 1,610 (Day 4), 2,854 (Day 14) | session notes above |
| Review findings before merge | 13 on P1.3; 39 across four PRs on Day 3; 32 across three PRs on Day 4 (first half); all fixed test-first | `PROGRESS.md`, Numbers table |
| Decision records | 50 in all (16 at kickoff) | `docs/decisions/` |
| Latency from India | Mumbai 0.05 to 0.07 s a round trip, Sydney 0.29 to 0.32 s | ADR 0033 |
| Live demo | page in about 0.12 s from India; live again 73 s after a start on a new IP | Stage 5 |
| Scan to item on screen | 4 to 8 ms, with 5,057 items, in a local Chrome check (not a real scanner, not the cloud server) | `PROGRESS.md`, session 31 |
| Password hash | Argon2id, about 30 ms and 19 MiB per hash | ADR 0035 |
| First backup and restore drill | 87 KB, 18 tables, every row count matched | session 28 |
| Hosting cost in Mumbai | $0.0372 per running hour plus $4.44 a month for disks; about $6.70 a month at about 60 hours, about $31.60 at 24/7 | ADR 0033 |
| Server memory with the whole stack running | 773 MB used of 1.8 GB | Stage 5 part 3 |
| Deploy script checks | 41, with fake `aws` and `curl`, in CI | Day 4 notes above |
| Migrations on `main` | 0001 to 0020 (#86 and #89 add 0021 and 0022) | `packages/db/migrations` |

**Not measured yet:** the migrations 0013 to 0022 on RDS (the live run has not happened); a real barcode scanner; two counters at once in a browser; a live permission change; the Chrome check of #79 at 1024 px and in light mode. The bill-save time against the 1 second target is not recorded in the docs I read, so I do not give a number.

## Interview questions I can now answer

- Q: Why is your server in Mumbai, and why did you move from Sydney?
  A: From 2026-11-12 to 11-17 it was going to be Sydney, because my first account's Free plan project was locked there. Sign-in to that account kept failing and nothing had been built in it, so I opened a new account before the first `apply`. The new one allows Mumbai on the Free plan: 0.05 to 0.07 s a round trip from India instead of 0.29 to 0.32 s, and a little cheaper. The billing screen still looks items up in a copy in the browser, because the 200 ms scan target leaves no room for a call per scan. (ADRs 0030, 0033, 0043; the next question is the older Sydney answer, kept for the story.)
- Q: (Older answer, true on 2026-11-12) Why is your server in Sydney when your users are in India?
  A: My AWS Free plan project is locked to Sydney. Mumbai needs a paid plan and an irreversible "advanced features" switch, and my budget is zero. Measured, it adds about 0.2 s per round trip, so the billing screen looks items up in the browser instead of asking the server per scan; real shop data would need the Region reopened. (ADRs 0030, 0032)
- Q: How do you stop the cloud costing you money?
  A: The Free plan can't charge my card; the risk is burning credits early. A budget that excludes credits alerts at $5, $10 and $15 a month and on forecast, the server and database run only during sessions and demos, and every resource's cost is stated before Terraform creates it. (ADR 0030)

- Q: How does Terraform on your laptop authenticate to AWS?
  A: `aws login` turns my console sign-in into 12-hour credentials that renew for up to 90 days, and the AWS provider reads them natively, so no access keys exist. The provider also pins the allowed account ID, so wrong credentials make it fail instead of building in the wrong account. (ADR 0031)
- Q: What does your setup cost, and what still costs money while it's stopped?
  A: $0.0512 per running hour (server, public IP, database) plus $4.73 a month for the two disks, which bill even while stopped. That's about $8 a month for sessions and demos, $42 around the clock. No Elastic IP, because it bills while stopped too. (ADR 0032)

- Q: What happens to your API when the database restarts in the middle of a request?
  A: That request fails with a 500 and the process keeps running. It used to crash: pg-pool listens for `error` only on idle connections, and Node kills a process on an `error` event with no listener. I listen on every connection the pool opens, and a test terminates the backend mid-transaction to prove it. (`packages/db/src/client.ts`)
- Q: How do you keep customer data out of your logs?
  A: Only messages are logged, never error objects. A failed query's error carries its values and PostgreSQL's `detail` line, and Nest's default handler logs the whole object, so I replaced it with a filter that logs one line and answers a plain 500. The same rule covers startup failures and uncaught errors. (`docs/devops/secrets.md`)
- Q: How do you make an audit log tamper-proof for the app?
  A: The app's role has only INSERT and SELECT, a test proves UPDATE, DELETE and TRUNCATE fail with `42501`, and a guard fails CI if any route back opens up: column grants, views without `security_invoker`, or definer functions the app can call. (ADR 0028)
- Q: Why does the log helper take a transaction instead of the database?
  A: So it can't commit separately: a rolled-back action leaves no log row, and a committed one can't be missing it. (ADRs 0007, 0028)
- Q: Two entries in one transaction have the same timestamp. How do you order them?
  A: `now()` is the transaction's start time. I order by the UUIDv7 id, which increases within a session. (ADR 0028)
- Q: How does a shop owner recover a forgotten password with no phone app?
  A: An emailed reset link once the email is confirmed, plus a recovery key printed at signup. SMS OTP was rejected because it costs money per message and needs DLT registration in India. (Module 00 #30–#33)

- Q: How does your app set the tenant, and what stops it leaking to the next request?
  A: `set_config('app.business_id', $1, true)` inside the transaction. `true` ends it with the transaction; on that connection it then reads as `''`, which my function turns into NULL, so the next request sees nothing until it sets its own business. (ADR 0027)
- Q: How do you create a tenant when the tenants table is itself protected by RLS?
  A: Generate the new ID first, set it as the current business, then insert. The row passes its own policy; no bypass role exists to protect. (ADR 0027)
- Q: How do you know every future table has RLS?
  A: A test reads the catalogue and fails CI on any table without RLS, `FORCE`, the one correct policy, `business_id`, the right grants or business-scoped foreign keys. Each rule is proven by a probe table that breaks it. (ADR 0027)
- Q: Can RLS alone stop a row pointing at another tenant's data?
  A: No: foreign-key checks skip RLS. Keys between tenant tables are composite, `(business_id, branch_id) → branches(business_id, id)`. (ADR 0027)
- Q: What does `FORCE ROW LEVEL SECURITY` change, and what does it break?
  A: Table owners skip RLS without it. With it, the owner is filtered too, so data migrations must lift it inside their transaction, and backups need a `BYPASSRLS` role, or `pg_dump` fails or comes out empty. (ADR 0027)

- Q: How does your demo server get a new version?
  A: A script sends a Systems Manager Run Command naming one commit. The server downloads the repo at that commit, installs its files and pulls the images built from it, so what runs is one hash. No SSH, no open port. (ADR 0034)
- Q: How do you keep one email from becoming two owner accounts?
  A: A partial unique index on owner emails, which sees every tenant's rows despite RLS, plus a CHECK that emails are lower-case printable ASCII, so zero-width spaces and look-alike letters can't make a second spelling. (Module 00 #27)
- Q: Why Argon2id from Node itself?
  A: Node 24 ships it in `crypto`, so there's no native npm package to build for ARM64. OWASP's parameters (19 MiB, 2 passes) cost about 30 ms per hash, and the PHC string stores them with the hash so they can change later. (ADR 0035)

- Q: How do you back up a database where row-level security hides rows even from the owner?
  A: A dedicated read-only role with its own policy on every tenant table. A CI guard fails if any table lacks it or the role gains a write right, and the dump script refuses to run if the live database is missing one, because a backup with empty tables looks fine until you need it. (ADR 0037)
- Q: How do you stop a compromised server from destroying its own backups?
  A: It can only add files: the bucket policy denies any upload without `If-None-Match: *`, so an existing backup can't be overwritten, and the server has no read, list or delete rights. (ADR 0037)
- Q: How do you limit password guesses when hashing is slow?
  A: Count the attempt before the slow Argon2 check, not after, or many guesses sent at once all pass the check before any is counted. A right password takes the count back. (ADR 0038)
- Q: How do two counters editing the same item not overwrite each other?
  A: Each item has a version; a save sends the version it loaded, and the server answers `409 stale` if it changed. The form must keep the version it loaded, not the latest one from the cache. (P1.7)

- Q: How does a merge get to your server, and how do you stop a bad one?
  A: The deploy job needs my approval in a GitHub environment that only `main` can use; AWS trusts GitHub's OIDC token only for that environment, so no key is stored. It backs up first, deploys one commit, checks health and rolls back. A repository variable stops every run unless it says `off`. (ADR 0012 note, stage 6)
- Q: Why limit recovery-key tries by IP and not by account?
  A: A per-account limit lets anyone who knows the owner's email lock them out of recovery for an hour: a denial of service. The key is 160 random bits, so guessing is hopeless anyway; a per-IP limit stops brute force without that side effect. (`00` #41)
- Q: How do you keep stock right when two counters sell the same item?
  A: Every change goes through one function that locks the item's stock row (`SELECT … FOR UPDATE`, in item-ID order to avoid deadlocks), checks the rule, writes an append-only movement and updates the balance in one transaction. A 3 s lock timeout answers `503` instead of hanging a connection. (ADR 0041)
- Q: How did you check the stock screens beyond unit tests?
  A: A fresh signup in the real app, then opening stock, removals down to the low badge, a removal past zero refused, Hindi and dark mode, and in the database the audit query (stock equals the sum of movements) and the entry log. That found a blank "By" column the tests had hidden.
- Q: How does udhaar know which bills a payment cleared, without storing it?
  A: The ledger is append-only. A function reads a customer's entries in order and applies each payment to the oldest unpaid bill first; the overdue buckets, the reminders and the customer page all call that one function, so they can't disagree.
- Q: Why did the counter freeze the bill after a lost answer?
  A: A timeout does not mean failure: the first save may have committed. An idempotency key only protects identical retries, so an edited resend would be refused, or worse, sell the goods twice. The bill stays locked and only retries with the same key until a real answer comes back. (interview log, 2026-11-22)
- Q: How do you number invoices with no gaps?
  A: From a locked counter row per branch and financial year, not a database sequence (sequences skip numbers on rollback). The format is `label/26-27/42` because CGST Rule 46 allows 16 characters. (ADR 0047, `00` #61)
- Q: Why was the portfolio cut made, and what did it protect?
  A: At about two tasks a day instead of four, finishing everything meant 2026-12-05 to 12-08. The owner kept the date and the quality bar and moved the least valuable features to a backlog with their requirements intact. Tests, reviews and plan-before-code did not change. (ADR 0049, fast-track plan section 9)

## What was deferred

The owner's portfolio cut (2026-11-22, `docs/plans/2026-11-17-fast-track.md` section 9) came after Day 7. About 45% of the tasks were done, at about two tasks a day, not the four a day the plan had assumed. Tasks came out bigger than sized (billing took seven PRs), the usage limit cut the lanes, and sitting 3 had not happened yet, which blocked six tasks. Finishing everything would have ended around 2026-12-05 to 12-08, so the owner kept the date and the quality bar and moved the features that matter least for a portfolio to the backlog. Nothing was thrown away: their requirements stay DECIDED, their task texts stay in `PROGRESS.md` marked "Deferred", and `ideas-backlog.md` ("Deferred from v1") says how to bring each one back.

Moved by the cut: P1.9 Excel import, P1.10 business-type stock features, P1.11 branch transfers and stock count, quotations, P2.2 supplier ledger, P2.6 entry-log viewer, P2.8 WhatsApp Cloud API, the chosen ideas (cash closing, then expense tracking) and DevOps stage 11. Two owner decisions came with it: WhatsApp in v1 is click-to-chat links the owner sends (ADR 0049), and switches for features that are not built show "Coming later" while the business's choice is kept.

The cut did not remove the other open tasks below. They were planned for Days 9 to 13 and were not reached, so they go to the backlog now.

## Going to the backlog

Not built in v1. Each row says what it is and why it waits. Their task texts stay in `docs/PROGRESS.md`. The last column says whether the item is already listed in `docs/requirements/ideas-backlog.md` (checked 2026-11-29): none of these ten is listed there yet. That file's first table only holds ideas, and its second table ("Deferred from v1") only holds the portfolio cut.

| Item | What it is | Why it waits | In `ideas-backlog.md`? |
| --- | --- | --- | --- |
| P2.4 Salary and advances | Salary rules (monthly pay divided by the days in the month, daily wage, leave beyond quota counted as absent, overtime, bonus and fines, round-off line, locked finalized months) and one advance balance with a 50% recovery cap | The Day 9 lane for it was not reached. Attendance (P2.3) is built, so it is the next staff task. Needs tests for 28 to 31 day months, mid-month join and leave, and the cap | Not listed |
| P1.16 Returns | Cancelling a bill, and credit notes, with a reason; a cancel of a bill that had udhaar or used an advance adds a reversing udhaar row | Not reached. Saved bills are append-only (ADR 0047), so a cancel is its own row; that is designed but not built | Not listed |
| P2.5 Salary slips | A4 slip PDF, cash or UPI salary payments, part payment, a final settlement slip | Needs P2.4 first and the PDF path of P1.15 PR 2 | Not listed |
| P1.17 GST summary export | The GST summary the owner gives the accountant, plus the purchase register sheet after P2.1 | Not reached. Quotations, its other half, are already in the backlog | Not listed (only "Quotations (part of P1.17)") |
| P2.1 Purchase entries | Suppliers and stock coming in on a purchase bill | Not reached. Batch, expiry and IMEI fields wait for P1.10. P1.11 and P2.2 both need it. Stock can already be added with opening stock and adjustments | Not listed, though other rows say "Needs first: P2.1" |
| P1.15 PR 2 | The PDFs (A4 invoice, udhaar statement) from the worker's own image with headless Chromium (ADR 0014). Browser printing (PR 1, #84) works | Not started. The udhaar statement PDF and salary slips depend on it | Not listed |
| DevOps stage 9, observability | Structured logs, metrics, dashboards, uptime checks, an alert on a failed backup | Not reached. The server runs only for sessions and demos, so a live dashboard would have little to watch. The messages-only log rule and the backup check already exist | Not listed (only stage 11) |
| DevOps stage 10, security review | Secrets, Trivy image scans, dependency audit, HTTPS, least privilege | Not reached. Parts of it already ran inside other tasks (the 2026-11-10 scan, the reviews, secret scanning, the `app_backup` role, OIDC with no stored key), but the formal review is still open | Not listed (only stage 11) |
| P2.10 Staff dashboard and branches view | A dashboard for staff and one combined view across branches | Not reached. The owner dashboard (#89) was built first, and branches already work screen by screen | Not listed |
| P3.x AI assistant (P3.1 to P3.5) | Demo data with enough history, a read-only tools layer, chat with the Claude API, an eval set, guardrails and a monthly cost cap | Module 09 is finalized, but the owner's API key is still to do (PROGRESS), and the tools layer needs the data behind it to be finished first | Not listed (only "Voice input for the assistant") |

Also not built, and also not in `ideas-backlog.md`: P2.11 demo data v2 (purchases, staff, attendance and salary, which need P2.1 and P2.4), P3.1 demo data v3 (already counted in the row above), and the portfolio-polish task (README, architecture diagram, CI badge). The Phase 2 and Phase 3 journals do not exist yet.

To bring one back, tell Claude "bring back P2.4" (or any row). Claude adds it to the schedule, updates the module's "v1 delivery" section and its Change log, and plans it like any task.

## Looking back

- **What worked:** the safety rules live in the database, not only in the code. The guard test that reads PostgreSQL's catalogue kept finding real gaps, in tenancy, in the entry log and in the backup. A fresh reader's review found real bugs in every large PR that CI had passed. Plan-then-code with the owner's answers written into the module files meant a decision was never made twice.
- **What I would do differently:** size the plan to the real budget. The fast track assumed four tasks a day and got about two, so a scope cut was needed on Day 7. Commit the first working slice early, so a usage-limit stop costs little. Prove a Chrome run's own conditions before trusting it.
- **What carries into the next phase:** the ledger pattern (append-only rows, one locked balance row, views derived on read), `moveStock` and `moveUdhaar` as the only writers, the guard test, and the habit of using the real app after the unit tests pass. The live run on RDS (migrations 0013 to 0022) comes first, then the backlog items above, starting with whichever the owner brings back.
