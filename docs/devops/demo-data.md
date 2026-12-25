# Demo data: building and resetting the demo shop

The public demo is one shared kirana shop that a visitor opens with a click ("Try as the owner" or "Try as a cashier"). Decisions: ADR 0016 and its dated note of 2026-11-24 (owner's decision D5). Code: `apps/api/src/demo/`. Tasks: P1.20 and P2.11.

## What the seed makes

`Demo Kirana Store`, a fictional shop in Pune, built **only through the API's own routes**, so every rule the real counter has was applied: stock equals its movements, invoice numbers have no gaps, GST is the engine's, udhaar balances equal their ledger, and every bill has its log entry.

| What | How much |
| --- | --- |
| Items | 31 goods (GST 0, 5, 18 and 40 %, HSN codes, MRPs, Hindi names, packs such as a 25 kg bag, a box of 48, a dozen, barcodes `DM001`...) in 9 categories, plus a delivery service |
| Stock coming in | 60% of what the history needs is opening stock on the first day; the suppliers bring the rest in weekly deliveries. Together they are sized so that a few items end the history low and one is out of stock |
| Suppliers and purchases | three suppliers with a bill each a week: a grain trader from Maharashtra (CGST + SGST, every second bill on credit), a wholesaler from Gujarat (IGST, 2% discount, free biscuits, half paid) and a dairy without GST (always paid). Prices move up to 3%, so average costs do too. One dairy bill is typed with a wrong number, cancelled and entered again |
| Bills | 42 full days of history before today (Indian time), plus today's bills up to the moment the seed runs (none before 08:00), about 1,300 to 1,500 bills, more when Diwali is inside the 42 days: busier weekends, a Diwali week at twice the normal rate, morning and evening rushes, cash / UPI / card / split / udhaar |
| Older months | before those 42 days, back to two weeks before last year's Diwali (P3.1), so "this Diwali against last Diwali" has an answer. Both Diwali fortnights are full weeks; the quiet months between them get about 15% of the bills. Only the owner bills here, in cash or UPI, and the shelves are filled every 14 days. No staff, udhaar, returns or supplier discounts: those start with the 42 days |
| Customers | 12, plus a tiffin centre with a (made-up) GSTIN that gets tax invoices; 6 owe udhaar, 2 of them overdue; one stopped coming over a month ago; regular ones pay part every 10 to 16 days; one has an opening balance from "the old notebook" |
| Cancelled bills and returns | 3 bills cancelled on their own day; 4 credit notes, one of them for faulty goods that are written off |
| Staff | the owner, a cashier with a login (`cashier`), and a helper with no login; the cashier has the usual switches and the assistant, and is off on Sundays. Both joined on the 1st of the history's first month |
| Attendance | only days that differ are marked, as an owner would: late, absent, half day, paid leave, overtime. A day the cashier is away has no bills by the cashier |
| Salaries | on the 1st, last month is finalized: the cashier is paid in full, the helper in part. The helper's advance comes back in the first month, the cashier's is still open. A Diwali bonus when the month has Diwali |
| Stock changes | a few write-offs (expired bread, wet biscuits) and a recount |

Everything is fictional. Brands are invented. **Every phone number starts with `1`**, which no Indian mobile number does, so a WhatsApp link opens no real chat (D5). Passwords are the public `DEMO_PASSWORD` in `packages/shared/src/auth.ts`, shown in the demo banner (the lock screen and the owner's-OK boxes ask for one).

The same seed gives the same shop: a fixed random seed (`20261124`) and the history ending on the day before the run.

### How old history is made (P1.20 (c))

The API runs inside the seed process with a clock the seed sets (`CLOCK`, the token every service already reads its business date from). The seed walks that clock day by day, logs the owner and the cashier in each morning, and sends "still here" every 20 minutes so the lock and idle rules never fire. `entry_log.created_at` stays the real seeding time: only the database sets it (ADR 0028's note). The entry log's flag rules count by the business date inside the row, so the history still has its dates.

## Commands

Run from the repo root, after `pnpm build` (the command runs the built code).

| Command | What it does |
| --- | --- |
| `pnpm seed:demo` | Builds a demo shop **if there is none, or the newest is 7 days old or more**. Run twice in a row, the second run does nothing. |
| `pnpm seed:demo --force` | Builds a new one now (by hand, before an interview). |
| `pnpm seed:demo --days 14` | Only the recent part, and shorter (1 to 400 days), without the older months. Quick: use it for trying something out. Opening stock scales with it. |

Locally: `pnpm db:up`, `pnpm db:migrate`, `pnpm build`, then `pnpm seed:demo`. To see the buttons, put `DEMO_ENABLED=true` in `.env` and start the app (`pnpm dev`); the login page then shows "Try as the owner" and "Try as a cashier".

On the demo server (after the owner starts RDS and the server, as for any session, ADR 0033):

```
sudo docker compose -f /opt/business-software/compose.yaml --env-file /opt/business-software/release.env exec worker node dist/demo/seed-cli.js --force
```

(Connect with Systems Manager Session Manager, no SSH: `docs/devops/terraform.md`.) The worker's environment already has the runtime database login and `DEMO_ENABLED=true`.

## It refuses to run on the wrong database

ADR 0016: the seed never runs against real data. `seed:demo` stops unless `DEMO_ENABLED=true` is set (the demo server sets it in `deploy/demo/compose.yaml`) or `DATABASE_URL` names `localhost`, `127.0.0.1`, `::1` or `db` (the Compose database). The message never prints the URL.

## The reset: a new shop, never a delete

The app has no DELETE and the entry log is append-only (ADR 0007), so a reset **adds**:

1. The seed builds a new business through the services.
2. As its last step it is flagged `businesses.demo = true` and listed in `auth.demo_businesses` (migration `0021`), so a seed that stops half way leaves an ordinary business that nothing links to, not a half-filled demo.
3. `app_archive_demo_businesses` marks every older demo as archived. Archived, never deleted: the one-click login only opens the newest un-archived one.

**When:** the worker checks at every start (`apps/api/src/demo/worker-reset.ts`): if the newest demo is 7 days old or more it builds a new one in the background. The server is off most of the time (ADR 0032), so there is no nightly job; "worker starts" is the schedule. By hand: `--force` above.

**Size today** (P3.1, 2026-12-25): 445 days (7 October 2025 to today), 4,143 bills, 10,228 bill lines, 11,246 stock movements and 5,368 log entries in 537 seconds on a laptop with other work running. About 22 MB a shop, so weekly resets would add about 1.1 GB a year against RDS's 20 GB. Just before a Diwali the history is longest, about two years: then expect nearly twice the time.

**To measure at the next deploy:** the demo server is smaller than the laptop, so the build will take longer there. It runs in the background, and visitors use the old shop until the new one is ready. If the server stops first, the next start begins again, and the half-built shop stays behind, linked to nothing. If it doesn't finish in a normal session, let the worker build only the recent part (`days: 42` in `worker-reset.ts`) and run the full build by hand.

**Size before the older months** (P2.11, 2026-12-25): 43 days, 1,293 bills, 3,175 bill lines, 3,393 stock movements and 1,625 log entries in 130 seconds on a laptop with other work running.

**Size when it was first built** (measured at P1.20, as D5 asked): 42 days, 1,452 bills, 3,600 bill lines, 3,600 stock movements and 1,700 log entries took **7.5 MB** (5.2 KB a bill) and about 90 seconds on a laptop. Weekly, that is about 400 MB a year against RDS's 20 GB, far under D5's estimate of 2 to 3 GB. The ADR's "two Diwalis need more than a year of history, so older months get fewer bills" came with P3.1.

## What a visitor may not do

A server-side flag (`businesses.demo`) checked inside each service's own transaction (`apps/api/src/demo/demo-rules.ts`), each with a test (`demo-rules.test.ts`). The answer is `403 demo_refused`, and the web app's banner says why.

- changing the password (by any path: `setPasswordIn` refuses), a new recovery key, forgetting computers (which also ends sessions);
- creating a staff login, changing a login's switches, branches or password, deactivating or bringing one back;
- email: the confirmation "Send again" is refused and a reset request is answered like any other but sends nothing;
- changing the GST status, the business type or the invoice label;
- archiving a branch.

Everything else works. The assistant has its own limits here: $5 a month for all demo shops together and 10 questions an hour per visitor (ADR 0056). Not built, because the feature isn't: the Excel row limit (Excel import is in the backlog).

## Not done: the "reset by hand" GitHub workflow

D5 also names a GitHub Actions run, with the same approval as a deploy. It needs a second command allowed for the deploy role in Terraform (`infra/terraform/demo/deploy.tf`) and the owner's OK, so it waits. The command above does the same from a Session Manager shell.
