# 0056 — The assistant: general lookups, money set aside before each call, answers streamed as lines

- **Date:** 2026-12-25
- **Status:** Accepted

## Context

ADR 0015 chose Claude with tool calling over our own read functions. Building it (P3.2, P3.3, P3.5; Module 09; design: `docs/plans/2026-12-25-p3-assistant-design.md`) left five choices open: how many functions, how to keep the monthly caps exact, how an answer reaches the page, what is kept, and what to do about numbers Claude gets wrong.

## Options considered

The lookups:

- **One function for each question** in Module 09. Easy to test, but about 30 tool descriptions to read and pay for with every question, and the next question needs code.
- **One general "query" tool** (table, filters, grouping). Close to letting the model write SQL, which ADR 0015 refused: permissions would depend on parsing what it asks.
- **Eleven lookups by subject**, each with a few filters (chosen).

The caps:

- **Add up the cost after each call.** Two questions at the same moment both see money left, and both spend it.
- **A limit in the Claude Console only.** One for the whole key: one busy shop would switch the assistant off for all.
- **Set the highest possible cost aside first** (chosen).

The stream:

- **Server-Sent Events.** The browser's `EventSource` only sends GET, so the question would go in the address and in logs.
- **WebSocket.** Its own login check, and a second kind of connection to look after, for one answer.
- **A POST that answers one JSON event a line** (chosen).

## Decision

- **Lookups** (`apps/api/src/assistant/tools`) are grouped by subject. Each checks the person's permissions itself, runs in a read-only transaction, and answers with amounts and percentages already written out. A refusal says only `refused`. Everyone gets the same list of lookups, so that Anthropic can cache it; what a person may see is decided when one runs, not by hiding it from the list.
- **Money.** Before a call the API sets aside the most it could cost: every byte counted as a token, plus the longest answer. Afterwards it gives back what wasn't used. A call Anthropic refuses or never gets costs nothing; one that breaks half-way or takes over 60 seconds may be billed, so it keeps its money aside until the month ends. So the total can be too high, never too low. For the same reason the SDK's own retries are off: it would ask again after a timeout, and only the last try would be counted. The totals live in schema `auth` behind `app_assistant_spend`, because the $15 cap crosses businesses. That function answers this business's total and what is left, nothing about the others. All demo shops count as one business, or each weekly reset would bring a fresh $5.
- **The stream** is `application/x-ndjson`: `lookup`, `text`, `restart`, `done`. Anything that can refuse a question does so before the stream starts, as a normal error. If the reader leaves, the answer is finished and saved, and the same request key finds it.
- **Kept:** the question, the answer, which lookups ran and with which period and filters. Not what they returned: the figures would be a second copy of the books. A chat sends Claude its last six questions and answers as plain text.
- **Numbers are checked after the answer.** Any number in it that no lookup, question or earlier answer contained is named under the answer. The answer isn't blocked, because a rightly rounded number can be named too.
- **Settings for the model:** `claude-sonnet-5-5` (decision D3), effort `low`, thinking adaptive, at most 4,000 tokens for each call and 8 lookups for each question. The eval (P3.4) decides whether they stay.
- **No fallback model.** The API can hand a declined question to another model. The questions it covers (cyber security, AI research) have nothing to do with a shop, so a declined question just says so.

## Why

- A general lookup answers questions nobody listed ("sales by hour on Sundays in November"), and there is still only one place to check permissions and numbers.
- A cap that can be passed by asking twice at once isn't a cap. Setting money aside is what a hotel does with a card deposit.
- Keeping the refusal in the lookup means a trick in the question, or in an item's name, has nothing to gain: Claude doesn't have what it was never given.

## Consequences

- The last few cents of a month can't be used: a question needs about $0.08 set aside to start, though it usually costs around one cent.
- Changing the model means changing the prices beside it (`apps/api/src/assistant/cost.ts`).
- The count of running questions and the demo's hourly limit are in the API's memory. A second API process would need them in PostgreSQL (as ADR 0038 says for logins).
- The number check knows whether a number was in the data, not whether it is the right one. That is what the eval is for.
