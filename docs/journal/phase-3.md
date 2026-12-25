# Phase 3 — The AI assistant

Built: 2026-12-25 (#122 and the pull request this file came with). The detailed diary is `INTERVIEW_LOG.md`.

**In one line:** a shop owner asks "who owes me the most?" in English or Hindi and gets the answer from the shop's own records, and the model can neither see more than that person may see nor spend more than $5 a month.

**The result:** the real Claude (Sonnet 5.5) got the 50 test questions right, with no invented number. 48 at first; the other two were false warnings, fixed and asked again.

**Not done yet:** it isn't on the live site. That needs a paid API key, and the app's own connection to Claude has only been tried with a stand-in.

## What we built

- **Eleven lookups (P3.2).** Sales, items, profit, customers, udhaar, attendance, salaries, stock, purchases, activity and festival dates. Each is read-only, checks the person's permissions itself and uses the same sums as the dashboard.
- **The chat (P3.3).** Answers come word by word. Under each one, folded, are the dates and filters it used. Chats are kept 90 days for the person who asked.
- **Guardrails (P3.5).** Money is set aside before each call; $5 a month per business, $15 for the app. Numbers that no lookup returned are marked "check this number". Off until the owner turns it on.
- **Older months in the demo shop (P3.1).** Back to two weeks before last year's Diwali, so "this Diwali against last" has an answer.
- **50 questions with known answers (P3.4).** With a free half that needs no Claude: do the lookups hold the right facts? 50 of 50 do.

## Stack choices vs alternatives

| Choice | Instead of | Why |
| --- | --- | --- |
| Claude picks from fixed lookups ([ADR 0056](../decisions/0056-assistant-lookups-and-money.md)) | Letting it write SQL | A wrong or tricked query could read or show anything. A lookup is tested code with its own permission check |
| Permissions inside each lookup | Rules in the prompt | A prompt can be talked round. Code can't |
| Setting the highest cost aside before the call | Adding up costs afterwards | Ten questions at once would all pass a check made afterwards |
| Marking answers by rule | Asking another model to judge | Free, and the same answer always gets the same mark |
| Our own small loop around the API | An agent framework | About 100 lines, and every limit is where I can see it |

## Mistakes and what I learned

- **A library's helpful default can break your rule.** The SDK asks again by itself after a timeout. A paid call may then happen twice and be counted once. Found by a review, not by a test.
- **A timeout has to say what it covers.** Ours ended when the answer *started*, so a stuck answer could block a person for minutes.
- **Doubt has to be remembered.** A made-up number was marked once, then trusted when the next answer repeated it.
- **Two parts that each work can still miss each other.** The page gave up after 60 quiet seconds, and the server was quiet while Claude was thinking.
- **A test that passes may be one that can't fail.** My first marking took the "1" of "1 to 30 November" for "late on 1 day". Now the marking has tests of its own, made of wrong answers.
- **Write the test questions before calling the tools finished.** "How much sugar did we sell?" had no good lookup. I found that before the first paid call.

## What was measured

| What | Value |
| --- | --- |
| Most one question can cost before it is asked | about $0.08 set aside; the real cost is about $0.01 at API prices |
| Test questions | 50; the free run agrees with separate sums on all of them, and Claude got all 50 right after two false warnings were fixed |
| The demo shop | 445 days, 4,143 bills, about 22 MB, 9 minutes to build on the laptop |
| Decision records | 56 (0056 in this phase) |
| Migrations | 0030; not on the live server yet |

## Interview questions I can now answer

- Q: How do you stop an AI assistant from showing a cashier the owner's profit?
  A: The model never has the data. It can only ask for a lookup, and the lookup checks the person's permissions in code. "Ignore your instructions" changes what the model asks for, not what it gets.
- Q: How do you keep it from making numbers up?
  A: The prompt forbids it, but I don't rely on that. After each answer, code compares every number in it with what the lookups returned and marks the ones that came from nowhere.
- Q: How do you cap the cost when many people ask at once?
  A: Like a hotel holds money on a card: one database statement sets the highest possible cost aside and refuses if that crosses the cap. Afterwards the unused part goes back.
- Q: How do you test something that answers differently each time?
  A: In two halves. Whether the data is right is an ordinary test, free, on every change. Whether the model uses it right is an eval: 50 questions with known answers and a pass mark.
- Q: What does prompt caching change in your code?
  A: The order. What is the same for everyone comes first, and the date and the question come last. One date at the top would make every request pay the full price.

## Looking back

- **What worked:** building the dashboard first. The lookups reuse its sums, so the assistant and the screen can't disagree.
- **What I would do differently:** have someone else read the code that spends money before calling it done.
- **What comes next:** putting it all on the live server.
