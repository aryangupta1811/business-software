// Invoice numbers (P1.14; ADR 0007 rule 5): one counter row per branch per financial year,
// taken inside the bill's own transaction. The row stays locked until that transaction ends,
// so a save that rolls back gives its number back: no gaps, no duplicates. A database sequence
// isn't used because it never gives a number back. Credit notes count the same way in a table of
// their own (P1.16; ADR 0051): GST asks for a separate series.
import { sql } from 'drizzle-orm';
import { creditNoteCounters, invoiceCounters } from './schema.js';
import type { Transaction } from './tenancy.js';

interface Series {
  branchId: string;
  financialYear: string;
}

/**
 * The next number in a branch's series for a financial year (`2026-27`), starting at 1. Take it
 * after every check that can refuse the bill: other counters of the branch wait on this row
 * until the transaction ends. Two branches never wait on each other.
 */
export function takeInvoiceSequence(tx: Transaction, input: Series): Promise<number> {
  return takeNext(tx, invoiceCounters, input);
}

/** The same for a branch's credit notes: `ABC/26-27/C1` is its first, whatever its bills are at. */
export function takeCreditNoteSequence(tx: Transaction, input: Series): Promise<number> {
  return takeNext(tx, creditNoteCounters, input);
}

async function takeNext(
  tx: Transaction,
  counters: typeof invoiceCounters | typeof creditNoteCounters,
  input: Series,
): Promise<number> {
  const [row] = await tx
    .insert(counters)
    .values({ branchId: input.branchId, financialYear: input.financialYear, lastNumber: 1 })
    .onConflictDoUpdate({
      target: [counters.businessId, counters.branchId, counters.financialYear],
      set: { lastNumber: sql`${counters.lastNumber} + 1`, updatedAt: sql`now()` },
    })
    .returning({ lastNumber: counters.lastNumber });
  if (row === undefined) throw new Error('No counter row returned');
  return row.lastNumber;
}
