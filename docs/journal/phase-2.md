# Phase 2 — Running the whole shop

Done: 2026-12-25 for the app's features (pull requests #98 to #119 and the one this file came with). Some of Phase 2's tasks were built earlier, during the fast track: attendance, alerts and the owner's dashboard are in [`phase-1.md`](phase-1.md). The detailed diary is `INTERVIEW_LOG.md`.

**In one line:** the shop can now undo a sale, buy from suppliers, pay its staff, hand the accountant one file and give anyone a PDF, and every number still adds up to the paisa.

**Not done yet:** the new version isn't on the live server (deploys are on hold), and DevOps stages 9 and 10 and the AI assistant wait for an AWS sign-in and a Claude API key.

## What we built

- **Cancel a bill (P1.16, #110).** Only on its own day. The bill never changes: a cancellation is a new row, and the same transaction brings the stock back and takes the udhaar off.
- **Returns and credit notes (P1.16, #111).** Goods come back in part or whole. The refund comes off the bill's udhaar first, then cash, UPI, card or an advance.
- **Suppliers and purchases (P2.1, #112, #114).** A supplier's bill typed in from the keyboard: free goods, discounts, GST, freight, part payment. Stock and the average cost follow, and a cancelled entry leaves no trace in the cost, at any branch.
- **GST summary (P1.17, #113).** A page and an Excel file for the accountant, laid out like GSTR-1, with the purchase register.
- **Salary and advances (P2.4, #115).** A month worked out from the register. Finalizing it locks a copy. Advances come back at most 50% a month.
- **Dashboards (P2.10, #116).** A home page for staff, and branches side by side for the owner.
- **PDFs (P1.15 PR 2, #117) and salary slips (P2.5, #118).** Drawn by headless Chromium in the worker's own image, in English or Hindi.
- **Demo data v2 (P2.11).** The demo shop now buys, takes goods back, marks its register and pays its staff.
- **Before all that (#98 to #109):** the owner's own review of v1 and an audit of it: Hinglish removed, quantity buttons on the bill, and ten audit findings fixed, each with a test.

## Stack choices vs alternatives

| Choice | Instead of | Why |
| --- | --- | --- |
| A cancellation and a credit note are their own append-only rows ([ADR 0051](../decisions/0051-credit-notes-and-cancellations.md)) | A "cancelled" flag on the bill | The bill a customer holds must stay what was saved; every later report can see both facts and their dates |
| Cancelling a purchase replays the average cost ([ADR 0052](../decisions/0052-purchase-entries.md)) | Un-mixing it with one formula | The average is rounded at every step, so the formula is off by paise, and goods sold or found in between carry the mistake too |
| A small Excel writer of our own ([ADR 0053](../decisions/0053-excel-export-own-writer.md)) | CSV, or a large library | CSV can turn text into formulas and loses leading zeros; we need only sheets, numbers and text, streamed |
| A finalized salary month is a frozen copy ([ADR 0054](../decisions/0054-salary-months-and-ledger.md)) | Working it out each time it is read | A holiday added today must not change what was paid last year |
| Headless Chromium in the worker, asked by a row and a `NOTIFY` ([ADR 0055](../decisions/0055-pdfs-in-the-worker.md)) | A PDF library, or giving the API the queue's password | One layout for screen, print and PDF, with Hindi shaping done right; the API keeps no extra right |

## Mistakes and what I learned

- **A balance can be right while the story behind it is wrong.** A cancelled udhaar bill first acted like a payment, so an old overdue bill looked paid. The total was correct. Tests now check who owes *what*, not only how much.
- **An undo has to follow the mistake everywhere it went.** The wrong purchase cost was fixed four times: in the average, in goods that came back later, at another branch that had borrowed the price, and after several mistakes cancelled in a mixed order (#119).
- **Inside a transaction `now()` is when it began.** After waiting for a lock it can be earlier than something that already happened. `clock_timestamp()` is the real time.
- **`FOR UPDATE` can deadlock through a foreign key.** `FOR NO KEY UPDATE` still keeps other writers out and lets foreign keys through.
- **Green tests are not a review.** A second reviewer, told to prove each bug by running it, found eight in the purchases API after every test had passed.
- **A random test must print its seed.** The last of those four was found by a test that makes random histories. It failed once in CI, and its seed let me replay that one failure at once.
- **An overloaded laptop looks like broken code.** 17 unrelated tests failed on time limits because too much ran at once. A failed run on a busy machine says nothing: run it again on a quiet one.
- **CI is a third environment.** A Chrome option that worked on Windows and in the container stopped Chrome on GitHub's Linux machine.

## What was measured

| What | Value |
| --- | --- |
| Tests | 2,854 at the end of Phase 1, 3,903 now: 1,369 shared, 198 print, 1,037 web, 478 db, 821 api |
| Decision records | 55 (0051 to 0055 in this phase) |
| Migrations | 0023 to 0029 in this phase; not on the live server yet |
| A salary slip as a PDF | 2.5 s from the click to the finished file, on the laptop |
| The demo shop | 43 days, 1,293 bills, 18 supplier bills that count, 4 returns, 3 cancelled bills, 2 finalized salary months: 130 s on the laptop |

**Not measured or tried yet:** a real barcode scanner or thermal printer on the new boxes, the internet dropping during a purchase save in the real app, and the worker's memory on the server while it draws a PDF. A CA hasn't looked at the GST file, or a labour consultant at the salary warnings.

## Interview questions I can now answer

- Q: How do you cancel a bill in a system where nothing may be changed or deleted?
  A: With a new row that points at it. One transaction writes the cancellation, returns the stock at the cost it left at and reverses the udhaar. The invoice number stays used, so the series has no gap. (ADR 0051)
- Q: A bill is returned in three parts. How do you make sure the refunds add up?
  A: Each credit note gives back "what should have been returned by now, minus what already was", as whole paise. Rounding each part alone could refund ₹99 or ₹101 of ₹100.
- Q: How do you stop the same supplier bill being entered twice at the same moment?
  A: The save locks the supplier's row first, then looks for the same bill number in the same financial year. The second one waits, then sees the first. (ADR 0052)
- Q: A request timed out. How does the screen know if it was saved?
  A: It sends the same request key again. The server looks the key up before any other rule and returns the first answer, even if the action wouldn't be allowed any more.
- Q: Why does the GST report never multiply?
  A: Value times rate, rounded again, can differ from the printed bill by a paisa. The report only adds amounts saved with the bills, and refuses to make a file whose lines and totals disagree. (ADR 0053)
- Q: How does your web server ask for a PDF if it may not touch the queue?
  A: It saves a row and rings a bell with PostgreSQL's `NOTIFY` in the same transaction. The worker hears it and queues the job. A lost bell is harmless: every "is it ready?" rings again. (ADR 0055)
- Q: Where does the demo data come from?
  A: A script drives the real API over HTTP with a clock it can set, so the data obeys every rule. It also works as a large end-to-end test.

## Looking back

- **What worked:** the ledger pattern from Phase 1 (append-only rows and one locked balance row) carried returns, purchases and salaries almost unchanged. So did writing the maths once in `packages/shared`, so the screen and the server always agree. The salary slip needed nothing new in the PDF maker, which showed the line was drawn in the right place.
- **What I would do differently:** ask "where else did this number go?" before calling an undo finished. And try a new option on every kind of machine it will run on before merging.
- **What carries into the next phase:** the AI assistant can ask about sales, purchases, returns and salaries, because each now has real data behind it.
