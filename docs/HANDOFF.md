# Handoff — latest session

Overwritten at the end of every session. Older handoffs are in git history: `git log -p docs/HANDOFF.md`.

**Session:** 35 — fast track Day 14, the buffer (2026-11-29). Ended by the owner before #86, so four items are still open.

**Done:**
- **#85 merged** (P1.18 PR 2, udhaar screens). Fixed test-first:
  - the 9 failing printing tests: their fake saved bill had no `creditWarning`; the fixture is now typed `SavedBillView`, so the next drift fails the type-check;
  - Chrome: "From advance" kept the bill's whole amount and said "Only cash can be more than what's left". It now starts at the advance still free and says "More than the advance of ₹…" (`payment-panel.tsx`, new error `over_advance` in three languages).
- **#87 merged** (P1.19 views). Owner's answers: four buckets, "collected" = last 7 days (`03` #12 and its Change log). #85 was squash-merged, so #87 got its one own commit replayed on `main` and recorded as a merge (no force-push). Chrome: the bucket amounts overflowed at 1024 px; they now wrap at 8.5rem and the collected card sits beside them from 1280 px.
- **#86 fixes pushed** (`3d49c7e` on `feat/p1.20-demo-data`), from a Sonnet review: a username change is refused in the demo (a rename broke "Try as a cashier" for every visitor), and the seed adds today's bills up to the real time, none before 08:00 India time (owner's answer; ADR 0016 note, `docs/devops/demo-data.md`).
- **AWS CLI signed in** as the admin IAM user (`aws login --profile business-software`; the owner chose the session on AWS's consent page). It will have expired by the next session: sign in again.

**Open, in this order:**
1. **#86** (P1.20 demo data; `feat/p1.20-demo-data`, worktree `../bs-lane-demo`). Merge `main` in. Conflicts: `apps/web/src/i18n/locales/{en,hi,hi-Latn}.json` (merge as JSON), `docs/journal/INTERVIEW_LOG.md` (keep both), `packages/db/migrations/meta/_journal.json`. Its migration is `0022` and `main` ends at `0020`: rename it to `0021` and fix the snapshot's `prevId` chain, so the next `drizzle-kit generate` doesn't re-add 0020's printing columns. Then `pnpm check`, CI, a Chrome check (both demo buttons, the seeded shop, today's bills), merge. Two notes for the PR body, not fixes: a seed that fails halfway leaves an unflagged business with the public demo password; `PUT /settings/security`, `/settings/features` and `/branches/:id` are still open to visitors.
2. **#89** (P2.9 owner dashboard; `feat/p2.9-owner-dashboard`, built on #86). After #86, replay its own commit(s) on `main` the same way as #87. Expect conflicts in `packages/db/src/index.ts` too. Its migration becomes `0022`. Update `dashboard.seed.test.ts:75` ("starts today empty") now that the seed adds today. It has never run CI. Owner's answers are in: half days count as Present, services stay out of gross profit, keep the branch picker change.
3. **Live run:** `aws login --profile business-software`, start RDS, then EC2 (`docs/devops/terraform.md`), approve the deploy run for `main`, read the migrate log (0013–0022 or 0023 run on RDS for the first time), `scripts/deploy/check-live.sh`, then stop both.
4. **Closing docs:** the Phase 1 journal (`docs/journal/phase-1.md`), and telling the owner what goes to the backlog (P2.4, P1.16, P2.5, P1.17, P2.1, P1.15 PR 2, stages 9–10, P2.10, P3.x).

**Found, not fixed:** on `/bill` at 1024 px, item names wrap onto three lines and the table scrolls sideways (from session 34).

**Next step:** `/start-session`, then item 1.

**Watch out for:**
- **Stacked PRs after a squash merge:** the branch built on a squash-merged PR conflicts everywhere. Replay only its own commits on `main` (`git cherry-pick`), then put that tree on the branch with `git merge -s ours --no-commit origin/main` and `git read-tree -u --reset <temp>`. That's a normal push, not a force-push.
- **Never chain a commit after `pnpm check` with `;`**: it commits even when the check fails. Use `&&`, or look first.
- **Chrome:** the window is maximized, so `resize_window` does nothing (the page stays 1536 px). For 1024 px, load the app in a 1024 px `<iframe>` on the same origin and measure from the DOM. Screenshots time out while Chrome's print dialog is open or the window is hidden. After saving a bill, auto-print opens the print dialog: turn it off for the computer (`PUT /api/devices/:id/printing`).
- **Local test business:** "Udhaar Check Kirana" (login in this session's scratchpad only, not in git). The owner lock is 5 minutes: API calls answer `401 locked` until it's unlocked.
- **Dev servers** were started from `../bs-lane-udhaar-views` (now on `feat/p1.19-udhaar-buckets`, merged). Stop them; check port 3000 for a leftover `dist/main.js` (`netstat -ano | grep :3000`).
- `backup.test.ts` times out sometimes under the full local `pnpm check` (passes alone, 6 of 6). Locale conflicts: merge as JSON three ways. Leftover `../bs-lane-*` worktrees wait for the owner's OK to delete. No AI attribution in commits or PRs.
