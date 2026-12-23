# Handoff — latest session

Overwritten at the end of every session. Older handoffs are in git history: `git log -p docs/HANDOFF.md`.

**Session:** 39 — the owner's v1 review, a pre-release audit, eight PRs merged (2026-12-23 to 24).

**Done:**
- **#98** fixed the date-based seed test (the time bomb that turned CI red); **#97** session 38's handoff.
- **Owner's review changes:**
  - **#99** Hinglish removed from the app and the bills. Migration `0023_remove_hinglish` moves shops with `bill_language = 'hi-Latn'` to `en` and narrows the check to `en`/`hi`. The UPDATE runs between `NO FORCE` and `FORCE ROW LEVEL SECURITY` (ADR 0027).
  - **#100** quantity controls on bill lines: − / + for counted goods, click the quantity to type it (loose goods too).
  - **#104** counted goods show "1", not "1 piece"; kg, litre and packs keep their unit.
- **Audit agent** (owner's request: "no hidden error"): tested the running app through the API as owner, cashier and a second shop. GST exact on all 3,075 bills, DB invariants hold, RLS forced on 31 tables, staff refused on 60+ owner routes. 10 findings, all fixed with tests:
  - **#100** (second commit): Ctrl+Delete and Esc with the quantity box open, focus after − / +, − below a ₹ discount, vanishing notice.
  - **#101** the counter crashed on a bill the GST engine refuses: typed `BillError` in `packages/shared/src/gst.ts`; `priceOpenBill` in `apps/web/src/billing/open-bill.ts` returns `{ bill, problem }`; API answers 422 `bill_not_priceable` and `invalid_quantity` (half packs); composition shops keep their own state; `Promise.all` on one transaction removed.
  - **#102** a label another branch numbered with this year is refused (409 `label_used_this_year`, `apps/api/src/bills/invoice-labels.ts`); a taken number answers 409 `invoice_number_taken`. Requirement `00` #63.
  - **#103** failed logins counted per login and IP; owner-password checks per person, not session. Requirement `00` #41 changed.
- **Local only:** fresh demo shop (1,255 bills, 2026-11-12 to 12-23); the old one with the audit's data is archived. An "AUDIT Second Shop" business remains in the local DB (nothing is hard-deleted).

**Open:**
- **Deploy:** one run for `5374612` (#104, has everything) waits for the owner's approval; the `348c093` run may still be ahead of it. Superseded runs were cancelled. Migration `0023` runs on RDS with it. EC2 and RDS are probably stopped; start them first.
- **#96** Dependabot (GitHub Actions bump) is open; GitHub reports **3 Dependabot alerts on `main` (2 high, 1 low)**. Not looked at.
- **Flaky test:** `apps/api/src/billing/billing.test.ts` "picks up a change stamped before the last sync but committed after it (the overlap)" failed once in a full local run, passed 3/3 alone. It compares the Docker DB's clock with Node's.
- **Known edge** of #102: unlabelled numbers could still collide after archiving a head office with no prefix; the 409 safety net covers it. A cleaner fix is counters keyed by label, not branch (bigger migration).
- Still open from earlier: `.claude/worktrees/agent-a31bd29638133558b` won't delete ("Filename too long"); seed logs aren't JSON; pg warns about concurrent `client.query()` during the seed; the rest of the Chrome check (#79 at 1024 px and light mode, two counters, a live permission change, Branches).

**Next step:** `/start-session`; ask whether to start EC2/RDS and approve the `5374612` deploy, then whether to handle #96 and the Dependabot alerts, then take the owner's next review changes.

**Watch out for:**
- **The demo has no "today" before 08:00** (owner, 2026-11-29). That's by design, not a timezone bug: reseed after 08:00 if the dashboard should show today's bills.
- **Stacked PRs + squash merges conflict.** Merge `main` into the next branch, resolve toward the branch, and check its diff against `main` equals its own commits before merging. The interview log conflicts every time two branches append to it: keep both.
- **Every merge to `main` starts a deploy run that waits for approval**, and a waiting run blocks later ones. Cancel docs-only and superseded runs (`gh run list --workflow deploy.yml`, `gh run cancel <id>`); never approve an old one.
- **`node_modules` under OneDrive can lose files** (Vite failed on `babel-dead-code-elimination`): `pnpm install --force`.
- PR titles are at most 72 characters (`pr-title` check).
- The `aws-mcp` server timed out at connect again; `aws login --profile business-software` before AWS work.
- No AI attribution in commits or PRs. Never chain a commit after `pnpm check` with `;`.
