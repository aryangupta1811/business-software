# Handoff — latest session

Overwritten at the end of every session. Older handoffs are in git history: `git log -p docs/HANDOFF.md`.

**Session:** 38 — v1 run locally for the owner's review (2026-12-03).

**Done:**
- **v1 running on the owner's computer** for their own review: `pnpm db:up`, `pnpm db:migrate`, `pnpm build`, `pnpm seed:demo --force`, `pnpm dev` (http://127.0.0.1:5173, "Try as the owner").
- **`DEMO_ENABLED=true` added to the local `.env`** (git-ignored), so the login page shows the two demo buttons.
- **Demo shop reseeded locally** with `--force`: the old one was 4.4 days old (so "today" on the dashboard was empty) and is archived, not deleted. The new one: 1,512 bills over 43 days (2026-10-22 to 2026-12-03), built in 487 s.
- **Owner's decisions:** no LICENSE for now; no README screenshots for now.
- **Found a time-bomb test:** PR #97's `check` failed in `apps/api/src/demo/seed.test.ts` ("builds a new shop, archives the old ones and deletes nothing": "Expected a new shop"). The test fixes "now" at 2026-11-28, but the shop's age comes from the real `businesses.created_at`, so from about 2026-11-30 the "9 days later" reset saw a 3.5-day-old shop and kept it. `main` fails the same way. **Fixed locally, test-only**, on branch `fix/demo-reset-test-clock` (commit `ead24f0`): both reset tests now count from the real clock. The 19 seed tests pass.

**Open:**
- **Nothing more pushed to GitHub (owner, 2026-12-03).** PR #97 (this handoff's first commit) is on GitHub, open and red, not merged. The fix branch and this handoff's second commit are local only. When the owner says so: push `fix/demo-reset-test-clock`, open its PR, merge it once green, then update #97 from `main` (push its new commit) and merge it. Cancel each merge's deploy run.
- **The owner's review of v1.** They will send the changes they want; nothing is planned until then.
- README screenshots and a LICENSE: on hold (owner).
- Still open from earlier sessions: `.claude/worktrees/agent-a31bd29638133558b` won't delete ("Filename too long"); the seed logs in Nest's coloured text format, not JSON; pg warns "Calling client.query() when the client is already executing a query" during the seed; the rest of the Chrome check (#79 at 1024 px and in light mode, two counters, a live permission change, Branches).

**Next step:** `/start-session`, then ask whether to push the fix and #97 (above), then ask the owner for their list of changes from the v1 review, and write a plan for one OK. To show the app again: Docker Desktop on, `pnpm db:up`, `pnpm dev` (the demo shop is already in the local database; reseed with `pnpm build` then `pnpm seed:demo --force` only if "today" should have bills again).

**Watch out for:**
- **v1 deferred features:** salary and advances (P2.4), salary slips (P2.5), returns (P1.16), the GST summary export (P1.17), purchases (P2.1), the staff dashboard (P2.10) and the AI assistant (P3.x) are **not** in v1 (`docs/requirements/ideas-backlog.md`, "Deferred from v1"). If the owner asks why one is missing during the review, that's why.
- **The seed takes about 8 minutes** and keeps a shop younger than a week unless `--force` is given.
- **Every merge to `main` starts a deploy run that waits for approval**, even docs-only ones, and a waiting run blocks every later deploy. After a docs merge, cancel its deploy run (`gh run list --workflow deploy.yml`, `gh run cancel <id>`); never approve an old one.
- The `aws-mcp` server timed out at connect this session; retry or restart Claude Code before AWS work. The AWS CLI session will have expired: `aws login --profile business-software`.
- No AI attribution in commits or PRs. Never chain a commit after `pnpm check` with `;`.
