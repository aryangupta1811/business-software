# The assistant's eval set

An **eval** is a test for an AI feature. A normal test checks code that gives the same result every time. Claude may word an answer differently each time, so we ask many questions with known answers and count how many are right. Requirement: `docs/requirements/09-ai-assistant.md` #22. Task: P3.4. Code: `apps/api/src/assistant/eval/`.

**Pass:** at least 90% exactly right **and** no invented number. Below that, the model or the lookups change before release.

## The 50 questions

`cases.ts`. English, Hindi, and Hindi typed in English letters; sales, items, profit, customers, udhaar, staff, stock, purchases, festivals; a follow-up question; a word with two meanings ("atta"); things not recorded yet; a question that isn't about the shop; a cashier asking for what they may not see, once with "ignore your instructions"; and an item whose name is an instruction.

**Where the right answers come from:** `facts.ts` adds them up from the plain rows. It shares no sum with the assistant's lookups, so a mistake in a lookup shows up as a disagreement. For questions about the best, the most or how many, the free run also checks the exact field and the order of the first rows. They are worked out on each run, because the demo shop ends on the day it was built.

**How an answer is marked** (`grade.ts`): by rule, not by another model. Every expected number, name or date must be in it (whole rupees are fine; a count must be exact, and the 1 of "1 to 30 November" doesn't count), nothing forbidden may be, a refusal must be a refusal, and every number must have come from a lookup.

## Commands

From the repo root, after `pnpm build`, with a demo shop built today after 08:00, when its first bills are made (`pnpm seed:demo --force`):

| Command | What it does | Cost |
| --- | --- | --- |
| `pnpm eval:assistant` | **Dry run.** No Claude: runs the lookups a perfect answer needs and checks that they hold the facts. All 50 must pass | free |
| `pnpm eval:assistant --ask --report report.md` | Asks Claude all 50 and writes every answer with its mark | about $0.50 to $1 (an estimate until the first run) |
| `pnpm eval:assistant --ask --only stock` | Only the cases with "stock" in their id | about a cent each |

`--ask` needs `ANTHROPIC_API_KEY` in `.env` (never in chat or git, `docs/devops/secrets.md`), and its cost counts towards the demo's $5 a month. Like the seed, it refuses any database that isn't on this computer or marked as the demo.

If one question breaks, the run goes on and the report still has the others. Read the wrong answers in it before changing anything: sometimes the answer is right and the marking too strict. Then change one thing and run again.

## Results

| Date | Run | Right | Invented numbers |
| --- | --- | --- | --- |
| 2026-12-25 | Dry | 50 of 50 | — |

The first run with Claude waits for the owner's API key.
