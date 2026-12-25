# Handoff — latest session

Overwritten at the end of every session. Older handoffs are in git history: `git log -p docs/HANDOFF.md`.

**Session:** 41 — v2: suppliers and purchases, the GST summary, salaries, dashboards, PDFs, demo data, the security scans and the AI assistant (2026-12-25).

**How the owner wants v2 run:** finish it without asking about small details. Take the recommended choice, write it down, and merge a PR once it is reviewed, tried in the running app and green. Ask first only for: AWS or anything that costs money, anything that could lose data, changing one of the owner's decisions, and sign-ins or keys only the owner has. The list and the order: `docs/plans/2026-12-25-v2-roadmap.md`.

**Done: P2.1 Suppliers and purchases** (ADR 0052, migration `0026`, #112). A supplier's bill goes in from the keyboard: free goods, discounts, GST, freight, part payment, new MRP and selling price, a new item or supplier without leaving the page. Saving adds the stock and mixes the average cost. Cancelling takes the goods back out and works the average cost out again, also when some were already sold or come back later on a credit note. Reviewed by a second agent (8 server bugs and about 12 screen bugs, all fixed) and tried in the running app in English and Hindi, light and dark, at 1920 and 1024 px.

**Done: P1.17 GST summary export** (ADR 0053, no migration). An owner-only page and an Excel file for the accountant, by month or quarter and by GSTIN, laid out like GSTR-1 with HSN, document numbers and the purchase register. It only adds up saved amounts and refuses to make a file that is a paisa off. Checked in the running app against plain SQL.

**Fixed: a mistaken purchase now leaves no wrong cost at other branches** (ADR 0052). A branch with no cost of its own borrows the item's last purchase price; cancelling the purchase now corrects that too.

**Done: P2.4 Salary and advances** (ADR 0054, migration `0027`, #115). A month is worked out from the register, with bonuses, fines and overtime; finalizing locks it. Advances come back at most 50% a month, salaries can be paid in parts, and someone who left gets a final settlement. Staff see their own finalized months. Tried in the running app in English and Hindi, light and dark, and at 1024 px: advance, bonus, finalize, part payment.

**Done: P2.10 Staff home page and branches side by side** (no migration, #116). Staff see their own sales, held bills, low stock and attendance; the owner can switch on shop sales, profit or udhaar totals per person. Owners with several branches see them next to each other, and there is a card for salaries and advances. Five dashboard numbers that disagreed with their own pages now agree.

**Done: P1.15 PR 2 PDFs** (ADR 0055, migration `0028`, #117). Bills, credit notes and udhaar statements download as A4 PDFs in the bill language. The API stores the request, the worker draws it with headless Chromium in its own image, and the same paper is made once.

**Done: P2.5 Salary slips** (migration `0029`, #118). A finalized month downloads as an A4 slip in the bill language, for the owner, a manager with "See salaries" at that branch, and the person themselves. Drawn and checked in English and Hindi.

**Fixed: the last purchase price after several mistakes** (#119). A random-history test failed on `main` and was right: with one wrong entry cancelled before the next was typed, the price stayed wrong.

**Done: P2.11 Demo data v2** (no migration; the PR this file came with). The demo shop buys from three suppliers, cancels and takes back a few bills, marks its register and pays November. Also the Phase 2 journal and the README.

**Done: weekly security scans** (DevOps stage 10, the part without AWS, #121). Packages, images and Terraform; what to do when it is red: `docs/devops/security-scans.md`.

**Done: the AI assistant's lookups, chat and guardrails** (P3.2, P3.3, P3.5; ADR 0056, migration `0030`, #122). A shop asks in English or Hindi; Claude can only ask for one of eleven read-only lookups, each checked against that person's permissions. $5 a month per business and $15 for the app, set aside before each call. Off until the owner turns it on; the demo has it on, for the cashier too, so a visitor can see a refusal. Tried in the running app with a stand-in for Claude (English and Hindi, light and dark, owner and cashier, Claude unreachable, the demo's 10 questions an hour); its figures matched plain SQL. Claude's first real answers: see the eval below.

**Fixed: a wrong value in a page's address** (`/salary?month=garbage`) broke Salary, the attendance month and GST, and could blank a tab on Items and Customers.

**Done: P3.1 older months in the demo shop, and P3.4's 50 questions** (no migration; the PR this file came with). The demo starts two weeks before last year's Diwali: 445 days, about 4,200 bills, about 9 minutes to build (time it on the server at the next deploy, `demo-data.md`). `pnpm eval:assistant` checks for free that the lookups hold the right facts, against sums worked out separately: 50 of 50. Two lookups learned to answer about one item or one customer.

**Done: the 50 questions asked to the real Claude** (Sonnet 5.5), through Claude Code on the owner's own plan, because there is no money for an API key: every question right, no invented number, after fixing two false warnings (`docs/devops/assistant-eval.md`, Results). Not covered: the app's own connection to Claude.

**Next step:** DevOps stages 9–10 and a deploy on AWS (the owner's sign-in and an OK). **The assistant stays off on the live site** until there is an API key (new accounts get no free credits, the smallest purchase is $5): without one it says it isn't set up, and everything else works. With a key, first run `pnpm eval:assistant --ask`.

**Watch out for:**
- **`pnpm` doesn't work in the main checkout.** OneDrive blocks the links in `node_modules` ("Access is denied"). Work in a git worktree outside OneDrive and install there. The lasting fix is moving the repo out of OneDrive (owner's OK first).
- **After a squash merge**, a branch built on the merged one shows many false conflicts. If `git rev-parse <old tip>^{tree}` equals `origin/main^{tree}`, use `git merge -s ours origin/main`.
- Build `packages/shared` before `pnpm db:generate`: drizzle-kit reads its `dist`. Then read the SQL.
- Run the db and api test suites one after the other; both start PostgreSQL containers.
- **AWS is on hold** (owner). Deploys waiting for approval are out of date. When it resumes: sign in, cancel the superseded runs, state the cost, start RDS then EC2, take a backup, then one deploy of the newest commit. Migrations `0023` (changes rows) to `0030` go with it.
- **First deploy with PDFs:** make the new package `business-software-worker` public by hand on GitHub, check that the server has about 770 MB more disk free, then measure the worker's memory there.
- `pnpm dev` starts the worker too, so `.env` needs `QUEUE_DATABASE_URL`, or downloads never get ready.
- The local practice database has several "BROWSER-CHECK" shops from testing. Harmless; nothing is hard-deleted.

**Open, smaller:**
- For the owner to confirm (Module 04 #9): the item's last purchase price is stored as the cost of one stock unit after free goods and discount, not the price printed on the supplier's bill.
- Not tried on purchases: the internet dropping during a save, in the real app (tests cover it); a real scanner.
- For the owner to confirm (Module 08): the Customers page shows udhaar totals to staff with "Find customers", which is on by default, while #10 hides them on the dashboard; and #7 says profit is the owner's only, while #10 lets the owner switch it on for a person (built as #10 says).
- A CA should confirm: cancelling only on the same day, the 30 November limit for GST credit notes, and the seven points in section 10 of the GST export design.
- A CA or labour consultant should confirm the salary warnings (deductions above 50%, fines above 3%), and that an absent day isn't counted as a deduction (salary design, section 3).
- Rare and harmless: one salary request key used at the same instant for two people answers a server error; nothing is saved.
- A native Hindi reader should check the new texts, for example "वापस शेल्फ़ पर रखें (ख़राब हो तो टिक हटाएँ)".
- PDFs: a statement of 5,000 lines or more fails in Chromium (4,000 works). `Alt+D` (Download PDF) is also Chrome's address-bar key; it worked in the Chrome we tried. Not tried: the ARM64 image, which GitHub builds after the merge.
- Not tried: a real scanner and a real thermal printer on the cancel and return boxes; `Alt+R` may clash with AMD's Radeon software on some PCs.
- Demo visitors can cancel and return the demo shop's bills until the weekly reset.
- A cancelled amount shows in the green "Paid" column of the customer's ledger. ADR 0043 line 48 is out of date. Other tables may still cut off at 1024 px (bills, attendance, customers, reminders).
- **The assistant's choices to know about:** a customer's or person's phone number is never sent to Claude, also when typed into a name or note (landlines are not caught); so two people with the same name can't be told apart. "What was in stock on 1 December" can't be answered: stock and udhaar are as of now. A new item's pace is divided by 30 days, so its stock looks like it lasts longer. All demo visitors share one $5.
- The model is Claude Sonnet 5.5 (the owner's D3). Sonnet 5.6 costs the same; the eval set can compare them.
