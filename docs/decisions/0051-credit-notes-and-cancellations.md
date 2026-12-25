# 0051 — Cancellations and credit notes are their own append-only records; a refund is a running share of the bill

- **Date:** 2026-12-25
- **Status:** Accepted

## Context

P1.16 lets a shop cancel a bill or take goods back (`02` #13, #15, #35–#42; design `docs/plans/2026-12-25-p1.16-cancel-and-returns-design.md`). A saved bill never changes (ADR 0047), money is whole paise (ADR 0008), and stock and udhaar move only through their ledgers (ADRs 0007, 0050). Several partial returns of one bill must add up to exactly what the bill charged, and two counters must not refund the same goods twice.

## Options considered

### Option A — `bill_cancellations` and `credit_notes` as their own append-only tables
- Pros: the bill stays the printed copy; a credit note gets its own number, as GST asks; every existing rule on `bills` stays strict.
- Cons: reports join one or two more tables.

### Option B — a credit note as a negative bill in `bills`
- Pros: totals add up by themselves.
- Cons: the "above zero" checks on bills must be loosened, and every list of bills must remember to leave these out.

### Option C — cancel and bill again only
- Pros: least work.
- Cons: no partial returns, and no way to correct a bill from an earlier day (`02` #15 asks for credit notes).

For the refund: re-pricing the returned goods with the GST engine, or taking a share of the bill's stored amounts. For stopping double refunds: a row lock on the bill, or an advisory lock.

## Decision

Option A. A credit note's amounts are a share of the bill line's stored amounts, by running totals: after `q` of `Q` have come back, `round(amount × q ÷ Q)`, minus what earlier credit notes took. The refund's rounding to the rupee works the same way. Both actions take a transaction-level advisory lock on the bill first.

## Why

- Re-pricing would use today's settings and round each part alone, so three returns of one piece could differ from the bill by a paisa. Running totals always end on the bill's own number.
- The app's role has no UPDATE right on `bills`, and PostgreSQL requires one for `SELECT … FOR UPDATE`. Granting it would undo ADR 0047; an advisory lock needs no grant. A unique key on `bill_cancellations.bill_id` stands behind it.

## Consequences

- Sales, profit, payments and best sellers must leave out cancelled bills and take off credit notes on their own day (`08` #6).
- `unpaidEntries` treats a cancelled bill as one that never happened, and a credit note as coming off its own bill first.
- An advisory lock protects only code that takes it: every future action that corrects a bill must call the same function first.
- Lock order: the bill, then the number series, then stock, then the udhaar account (ADR 0050's order with the bill in front).

## Interview note

A saved bill is a legal document, so I never edit it: a cancellation or a credit note is a new record pointing at it. For partial returns I don't re-calculate prices; I take a running share of the stored amounts, so any number of returns adds up to the bill to the paisa. My app can't even lock the bill row, because I revoked its update right, so I use an advisory lock with a unique constraint behind it.
