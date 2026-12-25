# P3.2, P3.3 and P3.5 — The AI assistant

- **Date:** 2026-12-25
- **Module:** 09 (DECIDED). Decisions behind it: ADR 0015 (Claude, tool calling, never SQL written by the model), ADR 0056 (this design's choices).
- **Not here:** more history for "this Diwali vs last" (P3.1) and the eval set (P3.4) come in the next pull request. Real answers need the owner's API key; everything else is built and tested against a stand-in model.

## 1. How a question is answered

1. The browser posts the question. The API checks: the person may use the assistant, the owner has turned it on, a key is configured, the month's money isn't used up, and (demo) not too many questions from one computer.
2. The API sends Claude the fixed instructions, the list of lookups, the last few questions and answers of this chat, and today's date.
3. Claude asks for lookups. Each is one of our own functions. It runs as the person asking, inside their business, and checks their permissions itself. At most 8 lookups and 5 rounds for a question.
4. Claude writes the answer. It streams to the screen as it is written.
5. The question, the answer, the lookups used and the cost are saved.

## 2. The lookups (`apps/api/src/assistant/tools/`)

A few general ones, so that many questions are covered by a filter and not by a new function.

| Name | Answers | Needs |
| --- | --- | --- |
| `sales` | Net sales, bills and average bill of a period, compared with another; split by day, weekday, hour, branch, payment mode or the person who billed | `dashboard.sales` |
| `top_items` | Items ranked by quantity, sales, profit or margin, best or worst first; within a category or for one customer | `dashboard.sales`; profit and margin also `dashboard.profit` |
| `profit` | Gross profit of a period, compared with another | `dashboard.profit` |
| `customers` | Named customers ranked by sales or bills; who hasn't come for N days; new against repeat | `dashboard.sales` and `customers.view` |
| `udhaar` | Who owes, how much, since when; overdue by at least N days; collected in a period | `dashboard.udhaar` |
| `attendance` | Leave, absence, half days, late days and overtime, for one person or all | one's own: anyone; others: `attendance.view_all` |
| `salaries` | A month's pay, what is still due, advances left | one's own finalized months: anyone; others: `salary.view` |
| `stock` | One item's stock; what is low; what runs out within N days at the last 30 days' pace; what hasn't sold for N days | `items.view` and `stock.view` |
| `purchases` | What was bought from whom, and still unpaid when it was entered | `purchases.enter` and `items.view_cost` |
| `activity` | Bills cancelled, goods returned, prices changed, stock written off, with who and when | owner only |
| `festival_dates` | The dates of Diwali, Holi, Eid al-Fitr and Dussehra | — |

Rules every lookup follows:

- **Read-only.** Its own queries run in a transaction set to `READ ONLY`, so a mistake can't write either; from the app's services it calls only the reading methods.
- **The same numbers as the app.** It uses the services and shared functions behind the pages, not its own sums.
- **A refusal is an answer:** `{ "refused": true }`. Nothing says which permission is missing or that the data exists.
- **Costs, salaries and phone numbers** are left out of an answer unless the question is about them and the person may see them. Phone numbers are never sent (**Claude's call**: no question in Module 09 needs one).
- **Amounts are ready to read** (`₹1,23,456.78`, `12.5 kg`), so the model copies numbers and doesn't work them out.
- **Names are looked up by us.** Two matches come back as a list, and the assistant asks which one (`09` #13).
- **Short:** at most 20 rows, and it says how many more there are.
- **Staff see their own branch**; the owner sees all branches together, or one by name. That is the rule of the app.

## 3. Limits and money

- **Model:** `claude-sonnet-5-5` (the owner's decision D3), effort `low`, thinking adaptive. The eval set decides whether that is enough.
- **Before each call** the most it could cost is reserved, and after it the difference is given back. So two questions at the same moment can't both pass the last cent. A call that dies half-way keeps its reservation: the count can only be too high, never too low.
- **Caps:** $5 a business, $15 for the whole app, per calendar month in Indian time (`09` #19). At 80% the owner sees a warning; at 100% the assistant pauses until the 1st.
- **The whole app's total crosses businesses**, which Row-Level Security forbids. It lives in schema `auth`, behind one `SECURITY DEFINER` function that adds an amount for the current business and returns the totals, never another business's figure.
- **The demo:** 10 questions an hour per computer (ADR 0016's note).

## 4. What is saved

- `assistant_questions` (append-only): who asked, the chat it belongs to, question, answer, lookups with what they looked at (period, filters), how it ended. Shown to that person only, for 90 days, then hidden (`09` #18). Results of lookups are not saved.
- `assistant_calls` (append-only): tokens and cost of each call to Claude.
- The entry log gets `assistant.refused` for a refused question, and the settings change when the owner turns it on or off.

## 5. Safety

- Text from the shop's data reaches Claude only inside lookup results, as JSON. The instructions say it is data. Nothing it could trick the model into does harm: every lookup is read-only and checks permissions itself.
- After an answer, every number in it is looked for in the lookups' results and in the question. If one is missing, the answer is shown with a note: "Check this number" (**Claude's call**; `09` #12).
- The key is read by the `api` only, as `ANTHROPIC_API_KEY`, and never logged. Without it, the page says the assistant isn't set up on this server.
- A question can be up to 500 characters.

## 6. The screen

A page of its own, "Assistant", in the menu for people who may use it. Past chats on the left, the conversation in the middle, the question box at the bottom with a few example questions. While it works it says what it is looking at ("Looking at sales…"). Under each answer, folded: the period, filters and lookups used. The owner turns it on in Settings, under a notice that questions and the data needed to answer them go to Anthropic (`09` #17). Staff need the switch "Ask the assistant", off by default (`09` #10).

## 7. Tests

- Each lookup against numbers worked out by plain SQL, with each permission missing, and with another business's data beside it.
- The chat with a scripted stand-in model: rounds, limits, refusals, retry with the same key, caps with two questions at once, a stream that breaks.
- One test runs the real SDK against a small local server that answers like Claude's API.
