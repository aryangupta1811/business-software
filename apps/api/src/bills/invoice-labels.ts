// Invoice numbers are unique per business and financial year (`bills_number_unique`), and each
// branch counts its own series (`invoice_counters`). So a label (a branch code, or the one-branch
// prefix) that another branch already used this year would hand out numbers that are taken: the
// branch's first bill might save, and every later one would fail for the rest of the year. Credit
// notes (P1.16) take the same label into a series of their own, so both tables count.
import {
  and,
  bills,
  branches,
  creditNotes,
  eq,
  isNull,
  ne,
  sql,
  type Transaction,
} from '@business-software/db';
import { invoiceLabel } from '@business-software/shared';
import { ConflictException } from '@nestjs/common';

/** What starts the numbers a branch gives out now (`00` #58, #60, #61). */
export async function labelNow(
  tx: Transaction,
  { prefix, branchCode }: { prefix: string | null; branchCode: string },
): Promise<string | null> {
  const [active] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(branches)
    .where(isNull(branches.archivedAt));
  return invoiceLabel({ prefix, branchCode, branchCount: active?.count ?? 1 });
}

/**
 * Refuses `label` (`null`: numbers with no label, like `26-27/5`) when a branch other than
 * `branchId` gave out a number with it in `financialYear`. `branchId` null: any branch counts.
 */
export async function refuseLabelTakenThisYear(
  tx: Transaction,
  label: string | null,
  financialYear: string,
  branchId: string | null,
): Promise<void> {
  for (const table of [bills, creditNotes]) {
    // A label is 1 to 4 capital letters or digits, so `LABEL/` and `YY-YY/` can't be confused.
    const withLabel =
      label === null
        ? sql`${table.number} ~ '^[0-9]{2}-[0-9]{2}/'`
        : sql`starts_with(${table.number}, ${`${label}/`})`;
    const [taken] = await tx
      .select({ id: table.id })
      .from(table)
      .where(
        and(
          eq(table.financialYear, financialYear),
          withLabel,
          branchId === null ? undefined : ne(table.branchId, branchId),
        ),
      )
      .limit(1);
    if (taken !== undefined) throw new ConflictException({ code: 'label_used_this_year' });
  }
}
