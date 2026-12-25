# 0052 — Suppliers and purchase entries are append-only; cancelling replays the average cost, and the supplier's row lock orders the saves

- **Date:** 2026-12-25
- **Status:** Accepted

## Context

P2.1 records a supplier's bill: it adds stock at its real cost, keeps the GST for the CA and records what was paid (`04` #1–#15; design `docs/plans/2026-12-25-p2.1-purchases-design.md`). A saved entry is never edited, only cancelled (`04` #11). The same bill must not go in twice, counting only entries that aren't cancelled (`04` #7). A wrongly typed cost must not stay in the item's average cost, which all later profit uses.

## Options considered

For the entry:

- **Append-only tables, a cancellation as its own row** (chosen, like ADRs 0047 and 0051).
- **An editable entry with a history.** Stock and average cost would have to be recalculated through every later sale.
- **Drafts.** Nobody asked for them.

For the average cost after a cancellation:

- **Take the entry's value back out with one sum,** `(quantity × average − cancelled value) ÷ quantity left`. The stored average is rounded to the paisa, and dividing by a small quantity makes that rounding bigger: in 200,000 random cases it was wrong 90% of the time, by up to ₹9.99 a unit.
- **Replay the movements with the costs written on them,** without the cancelled purchase. Stock found in a count, or given back by a customer, was written down at the spoiled average of that day, so the mistake stayed: an example that should give ₹100 gave ₹250.
- **Replay the history and work those costs out again** (chosen).

For the same bill entered twice:

- **A unique key.** It can't say "ignoring cancelled entries", which are in another table.
- **An advisory lock on the supplier** (the first design).
- **A row lock on the supplier** (chosen).

## Decision

`purchases`, `purchase_lines`, `purchase_payments` and `purchase_cancellations` are append-only (UPDATE revoked, DELETE never granted); `suppliers` is edited and archived. Cancelling takes the goods out at the cost they came in at, then sets the average to `averageWithout`: the item's movements at that branch played again without this purchase and any cancelled earlier, with counts, write-offs and sales costed at the running average, and returns and cancelled bills at the cost of the replayed sale. The same replay sets the average when sold goods come back, by a return or a cancelled bill, to an item that has a cancelled purchase at any branch.

A branch with no cost of its own borrows the item's last purchase price, which any branch's entry may have set. The replay turns each borrowed cost into what that price would have been without the entries cancelled since (`priceWithoutCancelled`, the same rule that puts the last price back), and cancelling replays the other branches that borrowed one as well. (Added later on 2026-12-25; until then only the entry's own branch was put right.) Going back past several mistakes, each step looks at the entries as they stood when that price was set, so one already cancelled by then is passed over.

Saving and cancelling lock the supplier's row (`SELECT … FOR UPDATE`) first.

## Why

- A supplier's bill is a record the CA reads, so a mistake is a new row, not a change.
- Replaying gives the average the shop would have had without the mistake. A random test compares the two for 3,000 histories.
- The app may UPDATE `suppliers` (it edits them), so it can row-lock them. `bills` it can't, which is why ADR 0051 needed an advisory lock. A row lock needs no made-up lock key, and every change to that supplier already waits on it.

## Consequences

- Lock order: the supplier, then the items `FOR UPDATE` in id order, then their stock rows. The items are locked for update before `moveStock` takes its shared lock, or two purchases of one item would deadlock while changing its price.
- Making an in-store barcode locks the business row with `FOR NO KEY UPDATE`, not `FOR UPDATE`: every insert holds a key share on that row, so the stronger lock could deadlock with a save waiting for the same item.
- The item's last purchase price goes back the same way: to the price before this entry, past entries cancelled earlier, and not at all while a later entry stands or someone has set another.
- The same bill is also refused under another supplier record with the same GSTIN (archived and added again).
- One supplier's bills are saved one at a time. That is rare enough not to matter.
- A cancellation reads every movement of each of its items at that branch, so it gets slower as history grows.
- Only purchases are left out of the replay. A cancelled bill stays in it, as a sale and the goods coming back.
- Past bills keep their profit (`04` #11). Goods sold while the mistake stood therefore come back, even after the purchase was cancelled, with the cost on their bill written on the movement, so that bill's profit is undone exactly; only the average ignores it.
- An item with a cancelled purchase is replayed on every later return, not only once. Other items keep the quick sum.
- Other branches are put right without locking their stock rows first. That is safe because cancelling holds the item's row `FOR UPDATE`, and every stock movement needs a share of that lock.
- The cancellation's row is written after the items are locked, so its id sorts after everything that used the mistaken price. The replay compares those ids to know what the price was at each moment.
- Whether a cost was borrowed is told by its amount: it equals the price a cancelled entry had set. A price typed by hand to exactly the same paisa, while the mistake stood, would be taken for the mistake.
- At the entry's own branch, stock counted while the mistake stood and nothing else had a cost ends with no average (unknown), not a guessed one. The next movement borrows the last price again.
- A later correction of purchases (debit notes, P2.2) must take the same supplier lock.

## Interview note

A purchase entry is never edited: cancelling adds a record and takes the stock back out. The hard part was the average cost, because a rounded average can't be un-mixed, so I replay the item's history as if the entry had never existed, including what had been priced from the wrong average. To stop one bill being entered twice I lock the supplier's row, because a unique key can't look at the cancellations table.
