// Invoice numbers are unique per business and financial year (`bills_number_unique`), and each
// branch counts its own series (`invoice_counters`). So a label (a branch code, or the one-branch
// prefix) that another branch already used this year would hand out numbers that are taken: the
// branch's first bill might save, and every later one would fail for the rest of the year.
import { and, bills, eq, ne, sql, type Transaction } from '@business-software/db';
import { ConflictException } from '@nestjs/common';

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
  // A label is 1 to 4 capital letters or digits, so `LABEL/` and `YY-YY/` can't be confused.
  const withLabel =
    label === null
      ? sql`${bills.number} ~ '^[0-9]{2}-[0-9]{2}/'`
      : sql`starts_with(${bills.number}, ${`${label}/`})`;
  const [taken] = await tx
    .select({ id: bills.id })
    .from(bills)
    .where(
      and(
        eq(bills.financialYear, financialYear),
        withLabel,
        branchId === null ? undefined : ne(bills.branchId, branchId),
      ),
    )
    .limit(1);
  if (taken !== undefined) throw new ConflictException({ code: 'label_used_this_year' });
}
