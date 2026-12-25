# 0053 — Exports are Excel files made by a small writer of our own

- **Date:** 2026-12-25
- **Status:** Accepted

## Context

The GST summary export (`02` #18, P1.17) gives the shop's accountant about ten tables, among them a "purchase register sheet" (`04` #12). The entry-log export will be an Excel file too (`06` #12). The file holds HSN codes with leading zeros, exact amounts, dates, Hindi names and text typed by customers. A busy month can have 20,000 bills, and the API runs beside the database's clients on a server with 2 GB of memory.

## Options considered

### Option A — CSV, one file per table
- Pros: no library, easy to stream.
- Cons: Excel reads `0401` as 401 and may turn text into dates; text starting with `=` runs as a formula; ten files, or a ZIP of them.

### Option B — a library
- Pros: many features; somebody else knows the format.
- Cons: `exceljs` has had no release since 2024 and brings nine packages of its own; `xlsx` on npm is an old version its makers no longer update there; `write-excel-file` is current, but brings two packages and we would use a tenth of it.

### Option C — our own writer
- Pros: an `.xlsx` is a ZIP of XML files, and Node has both hard parts built in (`zlib`'s deflate and `crc32`). About 200 lines cover what we need: text, amounts, whole numbers, dates, bold headings, column widths, a frozen heading row. Rows are compressed as they arrive.
- Cons: we own the format's rules, and a mistake shows as "Excel found a problem with this file".

## Decision

Option C: `apps/api/src/export/xlsx.ts`. It writes values only, never formulas, charts or styles beyond those above.

## Why

- It takes in rows in batches and keeps only compressed bytes, which is what the big month needs.
- No new package gets to run in the API, for a feature that needs four kinds of cell.
- Text is always a text cell, so a customer's name can't become a formula.
- Measured on 2026-12-25 on a laptop, for one month of 20,010 bills with 80,040 lines: the summary takes 0.7 s, the file 1.5 s (0.9 MB), with about 40 MB of memory at the peak and no pause of the server longer than 40 ms. A quarter, about 60,000 bills, takes 3.2 s. ADR 0041 expected a separate connection pool for long reports; no single query here comes near its 10 s limit, so the ordinary pool stays.

## Consequences

- Tests read every file back with an unzipper that checks each CRC. A change to the writer must also be opened once in real Excel.
- If an export ever needs formulas, pictures or charts, take a library instead of growing this file.
- ZIP limits: under 4 GB and 65,535 files, and Excel's 1,048,576 rows a sheet. The writer refuses more rows than that.

## Interview note

I needed an Excel export, and the popular library hadn't been released for two years and brought nine dependencies. An xlsx is just zipped XML, and Node already ships deflate and CRC-32, so I wrote a small writer that only does typed cells. It compresses rows as the database cursor delivers them, so memory stays flat, and because names are written as text cells, formula injection can't happen.
