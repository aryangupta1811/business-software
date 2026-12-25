// The sums behind the dashboard's sales, profit, payments and low stock (Module 08), as plain
// functions: the assistant's lookups (`09`) read the same ones, so the two can't differ.
import {
  and,
  asc,
  billLines,
  billPayments,
  bills,
  branches,
  creditNoteLines,
  creditNoteRefunds,
  creditNotes,
  eq,
  gte,
  isNull,
  itemBranchLevels,
  items,
  itemStock,
  lte,
  sql,
  udhaarEntries,
  type SQL,
  type Transaction,
} from '@business-software/db';
import {
  grossProfit,
  isLow,
  type BillDocument,
  type BuiltInUnit,
  type LowStockRow,
  type Profit,
  type ProfitLine,
} from '@business-software/shared';

/** What bills came to less credit notes, and the credit notes' share of it. */
export interface Sales {
  bills: number;
  inclusive: number;
  exclusive: number;
  returned: number;
}

export const NO_SALES: Sales = { bills: 0, inclusive: 0, exclusive: 0, returned: 0 };

/** One side of a comparison: which days, and for today's yesterday, up to what time. */
export interface Span {
  from: string;
  to: string;
  /** Bills and credit notes made after this instant don't count (only yesterday's side of "today"). */
  until?: Date;
}

export const num = (expression: SQL) => expression.mapWith(Number);

/** A line of a bill, or of a credit note with its amounts below zero. */
export interface SoldLine extends ProfitLine {
  branchId: string;
  itemId: string;
  customerId: string | null;
}

/** What the bills of a span were paid with; `udhaar` is what went on the account (08 #5). */
export function salesByMode(tx: Transaction, span: Span, branch: string) {
  return tx
    .select({
      mode: billPayments.mode,
      amountPaise: num(sql`sum(${billPayments.amountPaise})`),
    })
    .from(billPayments)
    .innerJoin(bills, eq(bills.id, billPayments.billId))
    .where(billsWhere(span, branch))
    .groupBy(billPayments.mode)
    .orderBy(asc(billPayments.mode));
}

/** Given back on the credit notes of a span. */
export function refundsByMode(tx: Transaction, span: Span, branch: string) {
  return tx
    .select({
      mode: creditNoteRefunds.mode,
      amountPaise: num(sql`sum(${creditNoteRefunds.amountPaise})`),
    })
    .from(creditNoteRefunds)
    .innerJoin(creditNotes, eq(creditNotes.id, creditNoteRefunds.creditNoteId))
    .where(creditNotesWhere(span, branch))
    .groupBy(creditNoteRefunds.mode)
    .orderBy(asc(creditNoteRefunds.mode));
}

/** Udhaar money taken in a span; from one customer if asked. */
export function collectedByMode(tx: Transaction, span: Span, branch: string, customerId?: string) {
  const mode = sql<string>`coalesce(${udhaarEntries.mode}, 'cash')`;
  return tx
    .select({
      mode,
      amountPaise: num(sql`sum(-${udhaarEntries.amountPaise})`),
      payments: num(sql`count(*)`),
    })
    .from(udhaarEntries)
    .where(
      and(
        ...collectionsWhere(span.from, span.to),
        branch === 'all' ? undefined : eq(udhaarEntries.branchId, branch),
        customerId === undefined ? undefined : eq(udhaarEntries.customerId, customerId),
      ),
    )
    .groupBy(mode)
    .orderBy(asc(mode));
}

/**
 * Items at or below their branch's low-stock level (`07` #4), out of stock first, then the lowest
 * against its level. An item low at two branches is there twice.
 */
export async function lowStock(tx: Transaction, branch: string): Promise<LowStockRow[]> {
  const rows = await tx
    .select({
      itemId: items.id,
      name: items.name,
      hindiName: items.hindiName,
      stockUnit: items.stockUnit,
      branchId: branches.id,
      branchName: branches.name,
      quantity: sql<number>`coalesce(${itemStock.quantity}, 0)`.mapWith(Number),
      lowStockLevel: itemBranchLevels.lowStockLevel,
    })
    .from(itemBranchLevels)
    .innerJoin(items, eq(items.id, itemBranchLevels.itemId))
    .innerJoin(branches, eq(branches.id, itemBranchLevels.branchId))
    .leftJoin(
      itemStock,
      and(
        eq(itemStock.itemId, itemBranchLevels.itemId),
        eq(itemStock.branchId, itemBranchLevels.branchId),
      ),
    )
    .where(
      and(
        eq(items.kind, 'goods'),
        isNull(items.archivedAt),
        isNull(branches.archivedAt),
        branch === 'all' ? undefined : eq(itemBranchLevels.branchId, branch),
      ),
    );
  return rows
    .map((row) => ({ ...row, stockUnit: row.stockUnit as BuiltInUnit }))
    .filter((row) => isLow(row.quantity, row.lowStockLevel))
    .sort(
      (a, b) =>
        Number(a.quantity > 0) - Number(b.quantity > 0) ||
        a.quantity / a.lowStockLevel - b.quantity / b.lowStockLevel ||
        a.name.localeCompare(b.name) ||
        a.branchName.localeCompare(b.branchName),
    );
}

/** The branches' sales added up, so the total can't differ from the branches next to each other. */
export async function salesIn(tx: Transaction, span: Span, branch: string): Promise<Sales> {
  const byBranch = await salesByBranch(tx, span, branch);
  return [...byBranch.values()].reduce(
    (sum, one) => ({
      bills: sum.bills + one.bills,
      inclusive: sum.inclusive + one.inclusive,
      exclusive: sum.exclusive + one.exclusive,
      returned: sum.returned + one.returned,
    }),
    NO_SALES,
  );
}

export function salesByBranch(
  tx: Transaction,
  span: Span,
  branch: string,
): Promise<Map<string, Sales>> {
  return salesBy(tx, span, branch, {
    bill: sql`${bills.branchId}::text`,
    creditNote: sql`${creditNotes.branchId}::text`,
  });
}

/**
 * What the bills came to, less the credit notes made on these days; the count is the bills'. Split
 * by a text of the bill, and by one of the credit note, which may use the bill it is for.
 */
export async function salesBy(
  tx: Transaction,
  span: Span,
  branch: string,
  key: { bill: SQL; creditNote: SQL },
): Promise<Map<string, Sales>> {
  const billed = await tx
    .select({
      key: key.bill.mapWith(String),
      bills: num(sql`count(*)`),
      inclusive: num(sql`sum(${bills.grandTotalPaise})`),
      exclusive: num(sql`sum(${bills.taxablePaise})`),
    })
    .from(bills)
    .where(billsWhere(span, branch))
    .groupBy(key.bill);
  const returned = await tx
    .select({
      key: key.creditNote.mapWith(String),
      inclusive: num(sql`sum(${creditNotes.refundPaise})`),
      exclusive: num(sql`sum(${creditNotes.taxablePaise})`),
    })
    .from(creditNotes)
    .innerJoin(bills, eq(bills.id, creditNotes.billId))
    .where(creditNotesWhere(span, branch))
    .groupBy(key.creditNote);
  const found = new Map<string, Sales>(
    billed.map(({ key: own, ...sales }) => [own, { ...sales, returned: 0 }]),
  );
  for (const { key: own, inclusive, exclusive } of returned) {
    const sales = found.get(own) ?? NO_SALES;
    found.set(own, {
      bills: sales.bills,
      inclusive: sales.inclusive - inclusive,
      exclusive: sales.exclusive - exclusive,
      returned: inclusive,
    });
  }
  return found;
}

export async function profitIn(tx: Transaction, span: Span, branch: string): Promise<Profit> {
  return grossProfit(await soldLines(tx, span, branch));
}

/** Every line sold in a span, and every line that came back in it as a sale the other way. */
export async function soldLines(tx: Transaction, span: Span, branch: string): Promise<SoldLine[]> {
  const sold = await tx
    .select({
      branchId: bills.branchId,
      itemId: billLines.itemId,
      customerId: bills.customerId,
      document: bills.document,
      taxablePaise: billLines.taxablePaise,
      totalPaise: billLines.totalPaise,
      stockQuantity: billLines.stockQuantity,
      unitCost: billLines.unitCost,
    })
    .from(billLines)
    .innerJoin(bills, eq(bills.id, billLines.billId))
    .where(billsWhere(span, branch));
  // What came back is a sale the other way: at the bill line's own cost, so it undoes the profit.
  const returned = await tx
    .select({
      branchId: creditNotes.branchId,
      itemId: billLines.itemId,
      customerId: bills.customerId,
      document: bills.document,
      taxablePaise: num(sql`-${creditNoteLines.taxablePaise}`),
      totalPaise: num(sql`-${creditNoteLines.totalPaise}`),
      stockQuantity: sql<number | null>`-${creditNoteLines.stockQuantity}`.mapWith(Number),
      unitCost: billLines.unitCost,
    })
    .from(creditNoteLines)
    .innerJoin(creditNotes, eq(creditNotes.id, creditNoteLines.creditNoteId))
    .innerJoin(bills, eq(bills.id, creditNotes.billId))
    .innerJoin(billLines, eq(billLines.id, creditNoteLines.billLineId))
    .where(creditNotesWhere(span, branch));
  return [...sold, ...returned].map(({ document, ...line }) => ({
    ...line,
    scheme: schemeOf(document as BillDocument),
  }));
}

/** The bill's own GST scheme is what its document says (`00` #6), not `tax`, the kind of tax. */
function schemeOf(document: BillDocument): ProfitLine['scheme'] {
  if (document === 'tax_invoice') return 'regular';
  return document === 'bill_of_supply' ? 'composition' : 'unregistered';
}

/**
 * Bills in a span, at one branch or all. A cancelled one counts nowhere (08 #6, ADR 0051), not
 * even up to a time of day before it was cancelled: it is cancelled on its own day (`02` #35), so
 * yesterday's side of "today" shows what yesterday came to.
 */
export function billsWhere(span: Span, branch: string): SQL | undefined {
  return and(
    gte(bills.businessDate, span.from),
    lte(bills.businessDate, span.to),
    span.until === undefined ? undefined : lte(bills.createdAt, span.until),
    branch === 'all' ? undefined : eq(bills.branchId, branch),
    sql`not exists (select 1 from bill_cancellations c where c.bill_id = ${bills.id})`,
  );
}

/**
 * Credit notes in a span, at one branch or all: each counts on its own day, not its bill's
 * (08 #6). A cancelled bill never has one, so nothing is taken off twice.
 */
export function creditNotesWhere(span: Span, branch: string): SQL | undefined {
  return and(
    gte(creditNotes.businessDate, span.from),
    lte(creditNotes.businessDate, span.to),
    span.until === undefined ? undefined : lte(creditNotes.createdAt, span.until),
    branch === 'all' ? undefined : eq(creditNotes.branchId, branch),
  );
}

/**
 * Udhaar payments on the days, except those taken back: a payment with a reversal never
 * happened (`03` #21). `payment_reversal` rows themselves are not payments.
 */
export function collectionsWhere(from: string, to: string): (SQL | undefined)[] {
  return [
    eq(udhaarEntries.kind, 'payment'),
    gte(udhaarEntries.businessDate, from),
    lte(udhaarEntries.businessDate, to),
    sql`not exists (select 1 from udhaar_entries r where r.reverses_entry_id = ${udhaarEntries.id})`,
  ];
}
