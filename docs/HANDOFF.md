# Handoff — latest session

Overwritten at the end of every session. Older handoffs are in git history: `git log -p docs/HANDOFF.md`.

**Session:** 36 — the fast track's last items (2026-11-29). Everything the fast track had open is closed.

**Done:**
- **#86 merged** (P1.20 demo data). Migration renumbered to `0021`, snapshot rebuilt on `0020`, `drizzle-kit generate` finds no changes. Chrome-checked; fixed the "Confirm your email" banner showing in the demo shop.
- **#89 merged** (P2.9 owner dashboard). Replayed on `main` as one commit, migration `0022`. Chrome: numbers match the Bills and Customers pages; fixed the widgets cut short at 1024 px.
- **#91 merged** (`/bill` table at 1024 px).
- **Live run:** `6101cad` deployed (backup first, no rollback), migrations 0013–0022 ran on RDS, `check-live.sh` green, the worker built the demo shop on RDS (about 5 minutes), "Try as the owner" works on https://business-software.duckdns.org. EC2 and RDS stopped.
- **Closing docs** (this PR): the Phase 1 journal, the ten not-reached tasks added to `ideas-backlog.md` ("Deferred from v1"), PROGRESS, interview log.
- Worktrees `../bs-lane-demo`, `../bs-lane-print`, `../bs-lane-udhaar-views`, `../bs-lane-dash-replay` and the journal agent's are removed (owner's OK).

**Open:**
- `.claude/worktrees/agent-a31bd29638133558b` (the `/bill` agent's folder, branch merged) refused to delete: "Filename too long", and still there after robocopy and a `\\?\` path. Probably a file held open; retry after a reboot. It is untracked and not in any commit.
- Local branches of merged PRs are still there (`feat/p1.20-demo-data`, `feat/p2.9-owner-dashboard`, `fix/bill-table-narrow`, `tmp/p2.9-*`, `worktree-agent-*`, older ones): ask the owner before deleting.
- **Found, not fixed** (worker log on the server): the seed logs in Nest's coloured text format, not the JSON log format; pg warns "Calling client.query() when the client is already executing a query" (deprecated in pg 9) during the seed. Worth a look before upgrading pg.
- The rest of the Chrome check from earlier sessions: #79 at 1024 px and in light mode; two counters; a live permission change; Branches.

**Next step:** `/start-session`. The owner picks the next item from `docs/requirements/ideas-backlog.md` ("Deferred from v1"), or the portfolio polish (README, architecture diagram, CI badge).

**Watch out for:**
- **A deploy run waiting for approval blocks every later deploy** (the job's concurrency group doesn't cancel). If a deploy sits in `pending` with nothing to approve, list the deploy runs by status and cancel the old `waiting` one; never approve an old one.
- **`drizzle-kit generate` crashing in `schema.ts` with "reading 'map'"** means `packages/shared/dist` is stale: run `pnpm build` first.
- **Two branches adding migrations:** renumber one and rebuild its snapshot on the other's (`prevId` chain), then `generate` must say "No schema changes".
- **Chrome:** screenshots often time out; read the DOM instead, and test 1024 px in a same-origin `<iframe>`. The owner lock is 5 minutes.
- **Never chain a commit after `pnpm check` with `;`.** Locale conflicts: merge as JSON three ways (a script like the one used today: stages 1/2/3 from `git show :N:file`).
- The AWS CLI session from today will have expired: `aws login --profile business-software` again. No AI attribution in commits or PRs.
