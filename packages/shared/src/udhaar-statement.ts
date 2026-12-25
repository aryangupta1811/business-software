// A customer's statement (P1.15 PR 2; `03` #14): their udhaar ledger between two days, with what
// they owed before it and the balance after every line.
import { z } from 'zod';
import { calendarDate, type BillLanguage, type BillSellerView } from './printing.js';
import type { UdhaarEntryView } from './udhaar.js';

/** `?from=&to=` or the same as a body: business days, both included. */
export const statementPeriodSchema = z
  .strictObject({ from: calendarDate(), to: calendarDate() })
  .refine(({ from, to }) => from <= to, { path: ['to'], error: 'before_from' });
export type StatementPeriod = z.infer<typeof statementPeriodSchema>;

/** One ledger line as the customer may see it: never the owner's own note on it. */
export type StatementLine = Pick<
  UdhaarEntryView,
  | 'businessDate'
  | 'kind'
  | 'amountPaise'
  | 'balanceAfterPaise'
  | 'billNumber'
  | 'creditNoteNumber'
  | 'mode'
  | 'reference'
>;

export interface StatementFigures {
  /** The balance before `from`: above 0 the customer owes, below 0 it is an advance. */
  openingPaise: number;
  lines: StatementLine[];
  /** Everything that added to the balance, and everything that took off it, both above 0. */
  addedPaise: number;
  paidPaise: number;
  /** The balance at the end of `to`. */
  closingPaise: number;
}

/** `GET /api/udhaar/customers/:id/statement`, and what its PDF prints. */
export interface UdhaarStatementView extends StatementPeriod, StatementFigures {
  /** The shop as it is now, at the branch that made the statement. */
  seller: BillSellerView;
  customer: { name: string; phone: string | null };
  language: BillLanguage;
}

/**
 * Splits a customer's whole ledger (oldest first) at a period. Each line's balance is added up here
 * instead of read from the entry, so the paper adds up from top to bottom even if a computer's
 * clock once put an entry on the wrong day.
 */
export function statementFigures(
  entries: readonly StatementLine[],
  { from, to }: StatementPeriod,
): StatementFigures {
  const sum = (lines: readonly StatementLine[]) =>
    lines.reduce((total, line) => total + line.amountPaise, 0);
  const openingPaise = sum(entries.filter((entry) => entry.businessDate < from));
  let balance = openingPaise;
  const lines = entries
    .filter((entry) => entry.businessDate >= from && entry.businessDate <= to)
    .sort((a, b) => a.businessDate.localeCompare(b.businessDate))
    .map((entry): StatementLine => {
      balance += entry.amountPaise;
      const { businessDate, kind, amountPaise, billNumber, creditNoteNumber } = entry;
      const { mode, reference } = entry;
      return {
        businessDate,
        kind,
        amountPaise,
        balanceAfterPaise: balance,
        billNumber,
        creditNoteNumber,
        mode,
        reference,
      };
    });
  return {
    openingPaise,
    lines,
    addedPaise: sum(lines.filter((line) => line.amountPaise > 0)),
    paidPaise: 0 - sum(lines.filter((line) => line.amountPaise < 0)),
    closingPaise: balance,
  };
}
