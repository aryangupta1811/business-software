# 0055 — PDFs: a `documents` table, a bell to the worker, and a browser per job in the worker's own image

- **Date:** 2026-12-25
- **Status:** Accepted

## Context

ADR 0014 chose headless Chromium in the worker for PDFs, made from the same HTML as the printout. P1.15 PR 2 builds it for bills, credit notes and the udhaar statement; salary slips (P2.5) come next. The design (`docs/plans/2026-11-23-p1.15-printing-design.md`, section 5) had the API send the queue job. ADR 0022 says the API never talks to the queue, so that needed another way. The server has 2 GB of memory, and the page holds text that shop users typed.

## Options considered

How the API asks the worker:

- **The API sends the pg-boss job.** It would need `app_queue`'s password, against ADR 0022.
- **The worker polls a table.** Either slow to answer, or always asking the database.
- **A row plus PostgreSQL's `NOTIFY`** (chosen).

Where the PDF is kept:

- **S3.** Needs an AWS change, permissions and a second thing to keep in step, for files of 30–60 KB.
- **Nowhere, made again each time.** A second of work for each click.
- **In the `documents` table** (chosen).

How Chromium runs:

- **One browser kept open** (the design). Quicker, but holds memory all day for a few PDFs, and one shop's page would follow another's in the same browser.
- **A browser for each job** (chosen).

## Decision

- **The request.** The API writes a `documents` row (kind, subject, the data to draw, a hash of it, status `waiting`) and calls `pg_notify('document_requested', …)` in the same transaction. The worker listens (`Bell`) and sends the `document.render` job; the job's id is the document's id. A notification is lost when the worker is off, so every later request for a waiting document rings again.
- **One render per document.** A partial unique index on the business, kind, subject and content hash, for rows that haven't failed. The same bill in the same language gives the same row and the same PDF; a cancelled bill, another language, another footer note or new udhaar entries give a new one, and the old one stays.
- **The row is written once.** The app may only set `status`, `pdf` and `finished_at`, and only while the row is waiting. A failed row stays, and asking again makes a new one.
- **The job.** One at a time, a 15 s limit, two retries, then a dead-letter queue marks the row failed so the screen can say so. The browser is killed after each job, whatever happened.
- **The page can do nothing.** JavaScript is off, every request is refused (the fonts are inside the page), and a Content-Security-Policy says the same again. React escapes the shop's text.
- **The worker's own image.** `apps/api/Dockerfile` ends in two targets: `app` (api, migrate) and `worker`, which adds Debian's `chromium-headless-shell` and fonts for the other Indian scripts.
- **No Chromium sandbox, but a locked container.** Chromium's sandbox needs user namespaces, which Docker's default rules block (checked: "No usable sandbox!"). The usual fixes, `SYS_ADMIN` or `seccomp=unconfined`, open more than they close. So the worker runs as `node` with every capability dropped, `no-new-privileges`, 300 processes and 768 MB at most.
- **A new kind** needs its name in `DOCUMENT_KINDS`, a drawing function in `packages/print/src/document.ts`, and a route that calls `DocumentsService` with its data. The job, table and browser's wait don't change, except that the table's check on `kind` needs a migration.

## Why

- The queue login stays in the worker, and the row is the truth: a lost notification or a lost job costs a second click, never a wrong PDF.
- The snapshot in the row means the worker needs no billing code and can't draw something newer than what was asked for.
- A whole PDF, browser start included, takes about half a second on the laptop, so keeping one open saves little.

## Measured (2026-12-25, amd64 laptop, demo shop of 1,234 bills; worker limited to 768 MB and 1 CPU, api to 1 GB and 1 CPU)

| What | Result |
| --- | --- |
| Worker idle | 94 MB |
| Making one bill's PDF | 186 MB at the highest, 1.0 s for the first |
| 6 PDFs asked for at once, while 20 bills are saved | 210 MB; the bills took 45 ms (median) against 41 ms alone, the slowest 143 ms; the last PDF came after 4.7 s |
| 10 PDFs in a row | 238 MB; 0.7 s each (median) |
| 60 PDFs in a row, with a 512 MB limit | all made |
| 120 empty pages in a row | JavaScript heap flat at 40.6 MB, so no leak found |
| Statement of 100 / 1,000 / 4,000 lines | 0.7 s / 1.2 s / 2.7 s |
| Statement of 5,000 lines | Chromium answers "Printing failed", with 512 MB and with 768 MB |
| Images | app 463 MB (423 MB before), worker 1.23 GB |

These are the containers' own memory without the file cache. The two containers had separate limits, not one shared 2 GB; the server's own numbers are still to be taken after the first deploy.

## Consequences

- `business-software-worker` is a third GHCR package. It must be made public once, by hand, before the first deploy that uses it.
- The server stores about 770 MB more for the worker's image, on a 20 GB disk.
- PDFs are left out of the nightly backup. After a restore the table is empty and PDFs are made again when asked.
- The table grows by 30–60 KB for each different PDF, and nothing is deleted. A shop may ask for 100 new ones an hour.
- `PAPER_VERSION` in `packages/shared/src/documents.ts` must go up when a template changes, or old PDFs are answered for the new look.
- A statement of about 5,000 lines or more fails; the owner picks a shorter period.
- The app image carries Playwright's library and the fonts (about 30 MB) without using them. Leaving them out means a second install in the build, which isn't worth it yet.
- Without the sandbox, a hole in Chromium would reach the worker's process and its two database logins. Scripts being off makes that hard, and Debian's updates come with each image build.

## Interview note

The API doesn't make PDFs or even queue them: it saves what to draw in a row and rings a PostgreSQL notification, and the worker, which alone has the queue's login, turns that into a job. The row is unique by a hash of its content, so ten clicks make one PDF. Chromium starts for each job and is killed after 15 seconds at most, with scripts and network off, because the page contains text that customers of the software typed.
