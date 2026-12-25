# Business Software — instructions for Claude Code

## What we're building

One app that runs an Indian product-selling business end to end: GST billing, inventory, udhaar (customer credit), suppliers, staff attendance and salary, entry logs, alerts, a dashboard and an AI assistant. Used on a shop's counter computer. Many businesses can sign up; each sees only its own data.

This is my portfolio project for campus placements, and the project I use to learn DevOps and cloud.

## About me

- College student. I haven't built a full project on my own before. Teach me the process as we go, and explain the why behind each choice in simple words.
- I'm learning DevOps and cloud. For DevOps or cloud work, explain what it is, why we need it, how it works, and how I'd explain it in an interview. When I say "I'll do it", give me the steps instead of running them.
- The tech stack is open. It doesn't have to be limited to what I already know.

## Where everything lives

Read files when a task needs them. Don't load everything at once.

| File | What it holds | When to read |
| --- | --- | --- |
| `docs/PROGRESS.md` | Where the project stands, the build plan, what's next | Start of every session |
| `docs/HANDOFF.md` | Notes from the last session | Start of every session |
| `docs/requirements/README.md` | Index of modules and their status | Choosing what to work on |
| `docs/requirements/product-overview.md` | Original brief, scope, non-functional requirements, open questions | Architecture or cross-module work |
| `docs/requirements/NN-*.md` | One file per module | Only the module being worked on |
| `docs/decisions/` | Architecture Decision Records (ADRs) | Before proposing any tech choice |
| `docs/architecture.md` | How the system fits together, with diagrams | Any code or infra work |
| `docs/plans/` | Implementation plan per code task | When executing that task |
| `docs/devops/DEVOPS_PLAN.md` | DevOps & cloud roadmap | DevOps / infra work |
| `docs/devops/local-database.md` | Local PostgreSQL: setup, commands, resets, gotchas | Database or Docker Compose work |
| `docs/devops/git-workflow.md` | Branches, commit messages, PRs, secrets, GitHub settings | Unsure about a branch name, commit message or PR |
| `docs/devops/aws-account.md` | AWS account setup, sign-in and Free plan rules | AWS console or cloud work |
| `docs/devops/terraform.md` | Terraform plan/apply, start and stop, server access, database facts, errors seen | Any Terraform or AWS resource work |
| `docs/devops/demo-data.md` | The demo shop: what the seed makes, the command, the weekly reset, what visitors may not do | Demo data or the demo login |
| `docs/devops/assistant-eval.md` | The assistant's 50 test questions: commands, cost, how answers are marked, results | Any change to the assistant, its lookups or its model |
| `docs/devops/backup-restore.md` | Nightly backups to S3, the restore drill, getting data back | Any backup, restore or database-recovery work |
| `docs/devops/secrets.md` | Where secrets live and the five ways they leak (git, images, browser, CI, logs) | Anything touching a password, key or token |
| `docs/devops/security-scans.md` | The weekly scan of packages, images and Terraform: what to do when it is red | A red `security` run, or a Dockerfile change |
| `docs/journal/` | Build journal per phase, for interviews | End of each phase |
| `docs/journal/INTERVIEW_LOG.md` | Running interview-prep record of every decision, concept, bug and gotcha | Add to it during every session |

## Stack

TypeScript monorepo (pnpm): React + Vite web app, NestJS modular monolith (api + worker), PostgreSQL + Drizzle with Row-Level Security, Docker Compose locally, GitHub Actions CI/CD, AWS Mumbai Free plan (one EC2 server + RDS, ₹0 budget; never upgrade the plan, ADRs 0030 and 0033) via Terraform. Reasons: `docs/architecture.md` and ADRs 0001–0018.

AWS work also follows these rules (Agent Toolkit for AWS, with this project's overrides on top): @docs/devops/aws-agent-rules.md

## Rules

1. **Files are the memory, not the chat.** Every decision, requirement change and important finding goes into the right file before the session ends. Never rely on chat history.
2. **DECIDED requirements are the owner's decisions.** Never change them silently. If something is unclear or conflicts, ask me. After I answer, update the file and add a line to its Change log.
3. **DRAFT modules are not built until finalized** with `/finalize-module NN`.
4. **Every tech decision gets an ADR** (`/record-decision`). Don't reopen an accepted ADR unless I ask; if new information suggests changing one, raise it with me.
5. **Plan before code.** For any feature, propose a short plan and wait for my OK. During the fast track (`docs/plans/2026-11-17-fast-track.md`), the day's plans come together each morning and one OK covers them.
6. **Few PRs, few commits.** One branch and one pull request per complete feature (database, API and screens together); its docs, plans and session notes go in the same PR, and a session's small fixes share one. Data-changing migrations, GST maths, login and AWS changes get their own (`docs/devops/git-workflow.md`, How many pull requests). `main` only changes through a squash-merged PR. Commit only at real checkpoints (a working, tested slice, or before pushing), about one to three per PR, with a Conventional Commit message (`docs/devops/git-workflow.md`). Never force-push, rewrite git history, or delete anything under `docs/` without asking. No AI attribution in commits or PRs: no `Co-Authored-By: Claude` lines, no "Generated with Claude Code".
7. **Zero data loss** is the top non-functional requirement (see `product-overview.md`). Business records are never hard-deleted. Nothing destructive — dropping data, destructive migrations, deleting cloud resources — runs without my explicit OK and a fresh backup.
8. **Quality bar.** The frontend must look designed, not like a generic template. The backend: no bugs, no unnecessary code, and tests for every business rule (GST math, stock, udhaar balances, salary and advances).
9. **One task per session.** When the task is done, or `/context` shows the window getting full, run `/end-session`. During the fast track (2026-11-17 to 2026-11-29): one day per session, up to four tasks in parallel git worktrees, each task still its own branch and PR, merged one at a time.
10. **Interview log.** Whenever we make a decision, learn a concept, hit an error, fix a bug or discover a gotcha, however small, add an entry to `docs/journal/INTERVIEW_LOG.md` in the same session, in its format. Update its Pitch and Numbers when the project grows.
11. **The repo is public.** Never commit secrets, personal data (phone numbers, personal emails, ID numbers, home paths) or real customer data. Real values go in `.env` (git-ignored); personal notes in `CLAUDE.local.md`. Scan staged changes before committing (`docs/devops/git-workflow.md`, Secrets). Secrets never go into images, the browser bundle or logs (`docs/devops/secrets.md`).
12. Keep this file under 150 lines. Details go in `docs/`.

## Commands

Run from the repo root. Node 24+, pnpm 12.

- Install: `pnpm install`
- Run the app on this computer: `pnpm db:up`, then `pnpm dev` (API and web app, both reload on save; open http://127.0.0.1:5173, API at http://127.0.0.1:3000/api/health)
- Run everything in containers: `pnpm app:up` (database, migrations, api, worker, web at http://127.0.0.1:8080); stop with `docker compose stop`
- Build: `pnpm build` (TypeScript project references → `dist/`)
- Database: `pnpm db:up` (PostgreSQL in Docker Compose), `pnpm db:migrate`, `pnpm db:generate`. First time: copy `.env.example` to `.env` (`docs/devops/local-database.md`)
- Demo shop: `pnpm seed:demo [--force]` after `pnpm build` (`docs/devops/demo-data.md`)
- Assistant eval: `pnpm eval:assistant` (free); `--ask` talks to Claude and costs money (`docs/devops/assistant-eval.md`)
- Test: `pnpm test` (Vitest, every package; Docker Desktop must be running for the integration tests)
- Lint: `pnpm lint` (ESLint with type-aware rules)
- Type-check: `pnpm typecheck`
- Format: `pnpm format` (Prettier; `pnpm format:check` only reports)
- Everything, before a commit: `pnpm check`
- AWS sign-in (ADRs 0031, 0033): `aws login --profile business-software`, as the admin IAM user, never root. Always name the profile; Region `ap-south-1`. The AWS MCP server (`aws-mcp`) is read-only. Claude runs Terraform (`terraform plan`, cost stated, `apply` after my OK)
- CI: five required checks on every PR (GitHub Actions, ADR 0024); how to read and reproduce a red one: `docs/devops/git-workflow.md`, CI
