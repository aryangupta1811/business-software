# Handoff — latest session

Overwritten at the end of every session. Older handoffs are in git history: `git log -p docs/HANDOFF.md`.

**Session:** 37 — portfolio polish and a cleanup (2026-11-29).

**Done:**
- **#94 merged:** the README rewritten for the portfolio. It has:
  - the live demo and "Try as the owner" at the top;
  - "Why it's interesting" (five correctness problems);
  - the v1 feature table, each claim checked against the code;
  - a Mermaid architecture diagram (counter → Caddy → api/worker → RDS, S3 backups, SSM, GitHub Actions → GHCR → OIDC deploy over Systems Manager);
  - the stack table with ADR links, the numbers, how to run it;
  - badges: CI, images, TypeScript, PostgreSQL 18, AWS Mumbai, Terraform.
- **Cleanup (owner's OK):** cancelled the stuck deploy runs for `bb2c3df`, `23a582e` and `74186bf` (all docs-only; servers stopped). Deleted all 15 local branches (merged PRs or superseded copies). Their hashes, if one is ever needed (`git branch <name> <hash>`, within ~90 days): `backup/p1.3-before-rewrite cdd8660`, `docs/phase-1-journal c304a53`, `tmp/p2.9-on-main 312c99d`, `tmp/p2.9-replay fc60fc5`; the rest were merged PRs.
- **Owner's decision:** `main`'s history is not rewritten. Its 97 squash-merged commits stay, because a force-push would break PR links and the commit-tagged images and deploy records. GitHub itself was already clean: only `main`, no open PRs, no tags.

**Open:**
- **README screenshots** (billing, dashboard) are not in yet: Docker Desktop wasn't running. Steps: `pnpm db:up`, `pnpm build`, `pnpm seed:demo`, `pnpm dev`, capture them, save under `docs/images/`, and link them in the README under "What's built".
- **No LICENSE file**, so no license badge. Ask the owner (MIT is the usual choice for a portfolio).
- `.claude/worktrees/agent-a31bd29638133558b` still won't delete ("Filename too long"). Git no longer tracks it, so it's only a folder; retry after a reboot.
- **Found, not fixed** (from session 36): the seed logs in Nest's coloured text format, not JSON; pg warns "Calling client.query() when the client is already executing a query" during the seed.
- The rest of the Chrome check from earlier sessions: #79 at 1024 px and in light mode; two counters; a live permission change; Branches.

**Next step:** `/start-session`. Then the README screenshots (with Docker Desktop on), or the owner picks the next item from `docs/requirements/ideas-backlog.md` ("Deferred from v1").

**Watch out for:**
- **Every merge to `main` starts a deploy run that waits for approval**, even docs-only ones, and a waiting run blocks every later deploy. After a docs merge, cancel its deploy run (`gh run list --workflow deploy.yml`, `gh run cancel <id>`); never approve an old one. A `paths-ignore` for docs on the images/deploy workflows would stop this (needs the owner's OK).
- **`drizzle-kit generate` crashing in `schema.ts` with "reading 'map'"** means `packages/shared/dist` is stale: run `pnpm build` first.
- **Two branches adding migrations:** renumber one and rebuild its snapshot on the other's (`prevId` chain), then `generate` must say "No schema changes".
- **Chrome:** screenshots often time out; read the DOM instead, and test 1024 px in a same-origin `<iframe>`. The owner lock is 5 minutes.
- **Never chain a commit after `pnpm check` with `;`.** The AWS CLI session will have expired: `aws login --profile business-software`. No AI attribution in commits or PRs.
