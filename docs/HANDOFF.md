# Handoff — latest session

Overwritten at the end of every session. Older handoffs are in git history: `git log -p docs/HANDOFF.md`.

**Session:** 34 — fast track Day 13 (2026-11-28). Stopped early: the session limit was close. Session 33 (2026-11-24) never wrote a handoff; it merged #81 (sitting 3), #82 (P1.18 PR 1, udhaar API), #83 (scan test fix) and opened #84.

**Done:**
- **#84 merged** (P1.15 PR 1, printing). Chrome check done (local, 1024 px, light/dark, English/Hindi). It found one bug, fixed test-first: after any print the focus stayed on the hidden print frame, so the next scan and every counter key went nowhere (`printFrame` now gives the focus back).

**Open, in this order:**
1. **#85** (P1.18 PR 2, udhaar screens; branch `feat/p1.19-udhaar-views`, worktree `../bs-lane-udhaar-views`). `main` (printing) merged in at `4161ba3`: locale conflicts merged key by key, `likeText` now from `http/like.js`, printing test fixture given `overCreditLimit`/`canGiveUdhaar`. Typecheck green, but the local `pnpm check` after the merge **fails 9 of 10 tests in `apps/web/src/routes/_app/printing-saved.test.tsx`** (the counter's print and WhatsApp tests meet the udhaar payment changes; cause not read yet; fix test-first before anything else on #85). `backup.test.ts` timed out again (known). **Left:** read CI, Chrome check at 1024 px (payment panel with six modes, credit-limit meter, Hindi on `text-display`), merge. Owner choices to review are in the PR body (Alt+P for Record payment, credit OK in page state only, no "Add customer" on the Customers page).
2. **#87** (P1.19 udhaar views; `feat/p1.19-udhaar-buckets`, built on #85). After #85 merges: merge `main` in (expect a one-line `index.ts` conflict: `whatsAppLink` now on main), check, merge. Owner to confirm: **four buckets** (1–30, 31–60, 61–90, 90+) where `03` #12 says "30 / 60 / 90+"; "collected this week" = last 7 days.
3. **Lane 3, done by its agent, not reviewed, never opened in a browser:**
   - **#86** P1.20 demo data (`feat/p1.20-demo-data`, worktree `../bs-lane-demo`, CI green): `pnpm seed:demo` drives the real API with a settable clock (42 days, about 1,450 bills, 7.5 MB, about 90 s), one-click demo login, a fresh demo business per reset (D5 option A), 16 `403 demo_refused` rules, `docs/devops/demo-data.md`. Migration `0022`.
   - **#89** P2.9 owner dashboard (`feat/p2.9-owner-dashboard`, built on #86; CI not read): seven widget routes under `/api/dashboard/owner/`, the owner's home page. Migration `0023`.
   - **Merge order:** #85 → #87 → #86 → #89. Migration numbers: printing has `0020`; settle `_journal.json` and the snapshots by hand at each merge.
   - **Owner questions (from the lane):** (1) should the seed also add today's bills up to now, so "today vs yesterday" isn't empty? (recommended); (2) "Present" counts half days; (3) services are left out of gross profit; (4) the branch picker change. Not built: the reset-by-hand GitHub workflow (needs a Terraform change and the owner's OK).
4. **Live run (lane 4), not started:** `aws login` gave the owner an error 400; a `--remote` login was offered and not finished. Then: start RDS, then EC2 (`docs/devops/terraform.md`), approve the deploy run for `main`, read the migrate log (0013–0020 run on RDS for the first time), `scripts/deploy/check-live.sh`, stop both.

**Found, not fixed:** on `/bill` at 1024 px, item names wrap onto three lines and the table scrolls sideways (P1.13's page). Polish for Day 14.

**Next step:** `/start-session` (Day 14, the buffer): items 1–4 above, then PROGRESS (sessions 33–34 are not recorded there), the Phase 1 journal, and the final review. Tell the owner what is moved to the backlog (Days 9–12 tasks not built: P2.4, P1.16, P2.5, P1.17, P2.1, stages 9–10, P2.10, P3.x).

**Watch out for:**
- **Local test business:** "Print Check Kirana" (login in the session's scratchpad only; not in git). Its bill language is now Hindi.
- **The dev server leaves `dist/main.js` running on port 3000** after its task is stopped; find it with `netstat -ano | grep :3000` and stop it.
- **Locale conflicts:** merge them as JSON three ways (base, ours, theirs), not as text: two lanes adding keys to neighbouring objects nest wrongly in a text merge.
- From before: worktrees by hand (`git worktree add ../bs-lane-x -b branch origin/main`, copy `.env`); `gh pr create --head --base`; no AI attribution in commits or PRs; `backup.test.ts` times out sometimes under a full local `pnpm check` (passes alone); leftover `../bs-lane-*` folders wait for the owner's OK to delete.
