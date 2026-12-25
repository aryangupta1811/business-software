# Business Software

[![CI](https://github.com/aryangupta1811/business-software/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/aryangupta1811/business-software/actions/workflows/ci.yml)
[![Images](https://github.com/aryangupta1811/business-software/actions/workflows/images.yml/badge.svg?branch=main)](https://github.com/aryangupta1811/business-software/actions/workflows/images.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![PostgreSQL 18](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)
![AWS Mumbai](https://img.shields.io/badge/AWS-ap--south--1-FF9900?logo=amazonaws&logoColor=white)
![Terraform](https://img.shields.io/badge/IaC-Terraform-844FBA?logo=terraform&logoColor=white)

**One web app that runs an Indian shop end to end:** GST billing at the counter, inventory, purchases, returns, udhaar (customer credit), staff attendance and salaries, a GST summary for the accountant, alerts and dashboards, in English and Hindi. Many shops can sign up; the database itself keeps each shop's data apart, and nothing is ever hard-deleted.

**Live demo:** https://business-software.duckdns.org → **Try as the owner** opens a seeded kirana shop with six weeks of history: about 1,300 bills, supplier bills, returns, attendance and a paid salary month. It runs on the AWS Free plan with a ₹0 budget, so the server is switched off when idle; if it doesn't load, it's asleep.

## Why it's interesting

The feature list is ordinary. Getting it **exactly right** is the hard part, so most of the work went there:

- **A bill is one transaction.** Invoice, stock change, udhaar entry and audit-log row save together or not at all. A dropped connection retries with the same idempotency key and gets the same bill back, never a duplicate.
- **Two counters can't sell the last unit.** Stock is an append-only ledger; rows are locked in item order, so there are no oversells and no deadlocks.
- **GST to the paisa.** One pure function prices every bill (inclusive and exclusive prices, CGST + SGST or IGST, composition, discounts, round-off), with money stored as whole paise. Invoice numbers come from a locked counter: no gaps, within CGST Rule 46's 16 characters.
- **Tenant isolation in the database, not just the code.** Forced PostgreSQL Row-Level Security on every table. A guard test reads the catalogue and fails CI if any table misses its policy, grants too much or has a foreign key that could cross businesses.
- **Zero data loss.** The app's database user has no `DELETE` permission; bills and the audit log are append-only; RDS point-in-time restore, plus nightly dumps to an S3 bucket that refuses overwrites, with a restore drill.

## What's built

| Area | What a shop can do |
| --- | --- |
| Signup & settings | Create a business with its head-office branch, GSTIN and scheme; a recovery key shown once |
| Logins & staff | Owner by email, staff by username on a remembered counter computer; per-person permission switches; auto-lock |
| Items & stock | Items with packs, barcodes and in-store EAN-13 codes; opening stock, adjustments with a reason, low-stock levels per branch |
| Billing | Scan-first counter screen with keyboard shortcuts; held bills; discounts with the owner's OK; cash / UPI / card / split / udhaar; printed receipts and A4 tax invoices |
| Returns | A bill cancelled on its own day; goods taken back in part or whole on a GST credit note, with the refund going to udhaar first |
| Suppliers & purchases | A supplier's bill typed in from the keyboard: free goods, discounts, GST, part payment; stock and average cost follow, also when it is cancelled |
| GST summary | A month or quarter laid out like GSTR-1, with HSN totals and the purchase register, as an Excel file for the accountant |
| Udhaar | Customer ledgers, credit limits, ageing buckets, who is late, WhatsApp click-to-chat reminders |
| PDFs | Bills, credit notes, udhaar statements and salary slips as A4 PDFs in the bill language, made in the background worker |
| Branches | Several branches, each with its own stock and invoice series |
| Staff attendance | Daily register, month view, shop holidays, salary rates |
| Salary & advances | Each month worked out from the register with overtime, bonuses and fines; advances recovered at most 50% a month; part payments; a finalized month is locked for good |
| Alerts | Low and out-of-stock alerts raised in the same transaction as the stock change |
| Dashboards | The owner: sales, profit, collections, udhaar, low stock, salaries due, and branches side by side. Staff: their own day, plus what the owner switches on |
| Audit log | Every change, with who, why and before → after, written in the action's own transaction |

**Built, not live yet: an AI assistant.** A shop asks in English or Hindi and gets an answer from its own records. Claude never sees the database: it can only ask for one of eleven read-only lookups, each checked against that person's permissions, inside a monthly spending cap. It goes live once it passes a set of about 50 questions with known answers.

Planned and already specified: supplier ledgers, Excel import, batches and expiry. See [`docs/requirements/ideas-backlog.md`](docs/requirements/ideas-backlog.md).

## Architecture

```mermaid
flowchart LR
  subgraph shop["Shop counter"]
    scanner["Barcode scanner"] --> browser["Chrome<br/>React + Vite app"]
    browser --> printer["Receipt / A4 printer"]
  end

  subgraph aws["AWS Mumbai (ap-south-1), Free plan, built with Terraform"]
    subgraph ec2["EC2 t4g.small (ARM64), Docker Compose"]
      caddy["Caddy<br/>HTTPS + web app"]
      api["api<br/>NestJS"]
      worker["worker<br/>pg-boss jobs"]
    end
    rds[("RDS PostgreSQL 18<br/>Row-Level Security<br/>point-in-time restore")]
    s3[("S3<br/>nightly backups")]
    ssm["SSM Parameter Store<br/>secrets"]
  end

  browser -- "HTTPS, one domain" --> caddy
  caddy -- "/api" --> api
  api --> rds
  worker --> rds
  rds -. "nightly pg_dump" .-> s3
  ssm -. "at start" .-> ec2

  subgraph gh["GitHub"]
    ci["Actions: 5 required checks"] --> ghcr["GHCR<br/>images tagged by commit"]
    ghcr --> deploy["Deploy job<br/>owner approval, OIDC, backup first"]
  end
  deploy -- "Systems Manager Run Command<br/>(no SSH)" --> ec2
```

- **Modular monolith, not microservices:** a bill touches five tables and must be one transaction, not a saga.
- **One image, three commands:** `migrate` (the only role allowed to change the schema) runs first, then `api` and `worker`; if migrations fail, nothing new starts.
- **Shipping:** every PR runs lint, types and about 3,600 tests against a real PostgreSQL, a secret scan of the whole history, a migration-order check and a smoke test of the real images. A merge to `main` builds ARM64 images, then a deploy waits for approval, signs in to AWS through OIDC with no stored key, backs up the database, deploys one commit and rolls back on a failed health check.

More diagrams (startup order, the save-a-bill sequence, the four layers of access): [`docs/architecture.md`](docs/architecture.md).

## Stack

| Layer | Choice | Why (ADR) |
| --- | --- | --- |
| Language | TypeScript everywhere, pnpm monorepo; shared money and GST code used by screen and server | [0002](docs/decisions/0002-typescript-monorepo.md) |
| Web | React + Vite SPA, Tailwind with design tokens, shadcn/ui restyled | [0003](docs/decisions/0003-frontend-react-vite-spa.md), [0025](docs/decisions/0025-design-system.md) |
| API | NestJS modular monolith + worker | [0004](docs/decisions/0004-backend-nestjs-modular-monolith.md) |
| Database | PostgreSQL 18 + Drizzle, Row-Level Security | [0005](docs/decisions/0005-database-postgresql-drizzle.md), [0006](docs/decisions/0006-multi-tenancy-row-level-security.md) |
| Jobs | pg-boss (PostgreSQL is the queue, no Redis) | [0010](docs/decisions/0010-jobs-outbox-whatsapp.md) |
| Tests | Vitest + Testcontainers (real PostgreSQL) | [0013](docs/decisions/0013-testing-strategy.md) |
| CI/CD | GitHub Actions, GHCR, deploy over Systems Manager | [0024](docs/decisions/0024-ci-pipeline.md), [0034](docs/decisions/0034-image-registry-and-demo-deploy.md) |
| Cloud | AWS EC2 + RDS + S3 in Mumbai, Terraform | [0011](docs/decisions/0011-hosting-aws-terraform.md), [0033](docs/decisions/0033-new-aws-account-mumbai.md) |

Every choice has a written decision record with the options rejected: [55 ADRs](docs/decisions/).

## By the numbers

| | |
| --- | --- |
| Automated tests | 3,903 (shared, print, web, db, api) |
| Architecture Decision Records | 55 |
| Interface languages | 2 (English, Hindi) |
| Bill save target | under 1 second |
| Max data loss in a disaster | 5 minutes (RDS point-in-time restore) |
| Hosting | about $0.04 per running hour, on a ₹0 budget |

## Run it locally

Needs Node 24+, pnpm 12 and Docker Desktop.

```bash
pnpm install
cp .env.example .env      # then replace the change-me values
pnpm db:up                # PostgreSQL in Docker
pnpm db:migrate
pnpm dev                  # web: http://127.0.0.1:5173, API: http://127.0.0.1:3000/api/health
```

Or the whole stack in containers: `pnpm app:up` (web at http://127.0.0.1:8080). The demo shop: `pnpm build`, then `pnpm seed:demo`. Before a commit: `pnpm check` (format, lint, type-check, tests).

All the commands are in [`CLAUDE.md`](CLAUDE.md); the database runbook is [`docs/devops/local-database.md`](docs/devops/local-database.md).

## How it was built

Built solo as a learning and portfolio project, with Claude Code as a pair programmer. The process is in the repo: a requirement file per module, a design and the owner's OK before code, one small PR per task with a code review, and every bug fixed test-first.

| Where | What |
| --- | --- |
| [`docs/architecture.md`](docs/architecture.md) | How the system fits together, with diagrams |
| [`docs/requirements/`](docs/requirements/) | What each module must do |
| [`docs/decisions/`](docs/decisions/) | Architecture Decision Records |
| [`docs/devops/`](docs/devops/) | DevOps roadmap, git workflow, Terraform, backups, secrets |
| [`docs/journal/`](docs/journal/) | Build journal per phase and the interview log |
| [`docs/PROGRESS.md`](docs/PROGRESS.md) | Where the project stands |
