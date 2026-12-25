# 0054 — A finalized salary month is a frozen copy; advances and payments are a two-balance ledger

- **Date:** 2026-12-25
- **Status:** Accepted

## Context

P2.4 pays people from their attendance (`05` #10–#23; design `docs/plans/2026-12-25-p2.4-salary-design.md`). One day's pay is a fraction (₹10,000 ÷ 31), but money is whole paise (ADR 0008). A finalized month must not change when a weekly off, a holiday or a salary changes later, and its attendance must lock. An advance and an unpaid salary are both money owed, in opposite directions, and a retry must never pay twice.

## Options considered

### Option A — work every month out again whenever it is read
- Pros: nothing to store.
- Cons: a holiday added today changes what was paid last year.

### Option B — store a finalized month whole, in an append-only row, with its days
- Pros: the slip is what was agreed, for good; the register can read the locked days from it.
- Cons: a mistake needs a bonus or deduction on the next month.

For the money: one signed balance per person, or two (**advance**, what they owe the shop; **due**, what the shop owes them).

For the rounding: round one day's pay first, round each line alone, or round the running total.

For the race between the register and finalizing: an advisory lock per month, serializable transactions, or a row lock on the person.

## Decision

- **Option B**, in `salary_months`; a month not finalized is worked out when read, by the same pure function (`monthPay`).
- **Two balances** on one locked row per person (`salary_accounts`), changed only by `moveSalary`, with an append-only ledger (`salary_entries`) behind them, as udhaar has (ADR 0050).
- Lines are exact fractions. **The running total after each line is rounded to the paisa**, a line is the difference of two running totals, and the payable amount goes to the nearest rupee on its own line.
- Everything a month's pay depends on **locks the person's `users` row first**, `FOR NO KEY UPDATE`, then the salary account.
- Finalizing sends the payable amount the screen showed. If the server's own figure differs, nothing is saved.

## Why

- Rounding a day's pay first and multiplying by 31 can be 15 paise wrong. Rounding each line alone can leave a slip that doesn't add up. A running total does neither.
- With one balance, giving an advance would silently pay an old salary, and the 50% cap on recovery (`05` #21) could not be kept.
- The person's row always exists, so the lock also covers a first mark that has no row of its own yet. `FOR UPDATE` would deadlock: two managers recording things about each other each hold their person and wait for the `created_by` foreign key on the other. `FOR NO KEY UPDATE` lets foreign keys through.

## Consequences

- There is no "unfinalize". A correction is an addition or deduction next month, and after someone has left, in the month after.
- Any new thing that changes a month's pay must take the person's lock and check for a finalized month.
- Which month is still unpaid is worked out from the balance (`unpaidMonths`), never stored.
- A person who leaves and comes back needs the gap kept (`staff_breaks`); otherwise every day away counts as present.
- P2.5 prints the slip from `salary_months` alone.

## Interview note

A draft salary is computed; a finalized one is a stored copy, so later changes can't rewrite what was paid. I keep fractions exact and round only running totals, so the slip always adds up and is within half a paisa of the true figure before the rupee round-off. To stop someone changing attendance while the month is being finalized, both take a lock on the person's row, in a mode that doesn't clash with foreign keys. The screen also sends the amount it showed, so the owner never finalizes a figure they didn't see.
