// Reading purchase entries (P2.1; `04` #12, #14). An entry is append-only (ADR 0052), so nothing
// here writes one; a cancelled entry stays in the list, marked.
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  branches,
  desc,
  eq,
  gte,
  items,
  lt,
  lte,
  purchaseCancellations,
  purchaseLines,
  purchasePayments,
  purchases,
  sql,
  stockMovements,
  users,
  type Database,
  type SQL,
  type Transaction,
} from '@business-software/db';
import {
  purchaseCancelBlock,
  type BuiltInUnit,
  type PurchaseCancellationView,
  type PurchaseListItem,
  type PurchaseListPage,
  type PurchaseListQuery,
  type PurchasePaymentMode,
  type PurchaseView,
} from '@business-software/shared';
import { branchScope } from '../branches/scope.js';
import { DATABASE } from '../database.module.js';
import { likeText } from '../http/like.js';
import type { Caller } from '../http/session.js';
import { inBusiness } from '../items/conflicts.js';

/** Entries per page of the list. */
export const PURCHASES_PAGE_SIZE = 30;

const enteredBy = sql<string | null>`coalesce(${users.name}, ${users.username})`;

/**
 * Of a bill's total, what wasn't paid when it was entered. The table's name is written out in both:
 * Drizzle leaves it off a column when a query has no join, and then `id` is the inner table's.
 */
export const unpaidPaise =
  sql<number>`${purchases.billTotalPaise} - (select coalesce(sum(p.amount_paise), 0)
    from purchase_payments p where p.purchase_id = purchases.id)`.mapWith(Number);

export const purchaseCancelled = sql<boolean>`exists (select 1 from purchase_cancellations c
    where c.purchase_id = purchases.id)`;

const listColumns = {
  id: purchases.id,
  supplierName: purchases.supplierName,
  billNumber: purchases.billNumber,
  billDate: purchases.billDate,
  businessDate: purchases.businessDate,
  branchId: purchases.branchId,
  branchCode: branches.code,
  billTotalPaise: purchases.billTotalPaise,
  unpaidPaise,
  dueDate: purchases.dueDate,
  cancelled: purchaseCancelled,
} satisfies Record<keyof PurchaseListItem, unknown>;

const itsBranch = and(
  eq(branches.businessId, purchases.businessId),
  eq(branches.id, purchases.branchId),
);

/**
 * The entries a caller may open: the owner every branch's, staff those of the branch they are at.
 * An entry shows what things cost, so without the purchase-price switch it is only the ones they
 * typed themselves (`04` #14).
 */
export function purchasesVisibleTo(caller: Caller): SQL | undefined {
  if (caller.role === 'owner') return undefined;
  return and(
    eq(purchases.branchId, caller.branchId),
    caller.permissions.includes('items.view_cost')
      ? undefined
      : eq(purchases.createdBy, caller.userId),
  );
}

@Injectable()
export class PurchasesReadService {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  /** A page of entries, newest first (the ids are time-ordered, so the id is the cursor). */
  list(caller: Caller, query: PurchaseListQuery): Promise<PurchaseListPage> {
    const scope = branchScope(caller, query.branch, 'all');
    return inBusiness(this.database, caller, async (tx) => {
      const like = query.q == null ? null : likeText(query.q);
      const rows = await tx
        .select(listColumns)
        .from(purchases)
        .innerJoin(branches, itsBranch)
        .where(
          and(
            purchasesVisibleTo(caller),
            scope === 'all' ? undefined : eq(purchases.branchId, scope),
            query.supplier === undefined ? undefined : eq(purchases.supplierId, query.supplier),
            query.from === undefined ? undefined : gte(purchases.billDate, query.from),
            query.to === undefined ? undefined : lte(purchases.billDate, query.to),
            query.after === undefined ? undefined : lt(purchases.id, query.after),
            like === null
              ? undefined
              : sql`(${purchases.billNumber} ilike ${like} or ${purchases.supplierName} ilike ${like})`,
          ),
        )
        .orderBy(desc(purchases.id))
        .limit(PURCHASES_PAGE_SIZE + 1);
      const page = rows.slice(0, PURCHASES_PAGE_SIZE);
      return {
        purchases: page,
        next: rows.length > PURCHASES_PAGE_SIZE ? (page.at(-1)?.id ?? null) : null,
      };
    });
  }

  one(caller: Caller, id: string): Promise<PurchaseView> {
    return inBusiness(this.database, caller, (tx) => purchaseView(tx, caller, id));
  }
}

/** One entry with everything on it, as saving, cancelling and opening it answer. */
export async function purchaseView(
  tx: Transaction,
  caller: Caller,
  id: string,
): Promise<PurchaseView> {
  const [row] = await tx
    .select({ ...listColumns, purchase: purchases, enteredBy })
    .from(purchases)
    .innerJoin(branches, itsBranch)
    .innerJoin(
      users,
      and(eq(users.businessId, purchases.businessId), eq(users.id, purchases.createdBy)),
    )
    .where(and(eq(purchases.id, id), purchasesVisibleTo(caller)));
  if (row === undefined) throw new NotFoundException({ code: 'not_found' });
  const { purchase, ...listed } = row;
  const lines = await tx
    .select({
      lineNo: purchaseLines.lineNo,
      itemId: purchaseLines.itemId,
      itemName: purchaseLines.itemName,
      itemHindiName: purchaseLines.itemHindiName,
      unit: purchaseLines.unit,
      hsn: purchaseLines.hsn,
      quantityThousandths: purchaseLines.quantityThousandths,
      freeThousandths: purchaseLines.freeThousandths,
      unitCostPaise: purchaseLines.unitCostPaise,
      discountPaise: purchaseLines.discountPaise,
      rateBasisPoints: purchaseLines.rateBasisPoints,
      costPerStockUnitPaise: purchaseLines.costPerStockUnitPaise,
      taxablePaise: purchaseLines.taxablePaise,
      cgstPaise: purchaseLines.cgstPaise,
      sgstPaise: purchaseLines.sgstPaise,
      igstPaise: purchaseLines.igstPaise,
      totalPaise: purchaseLines.totalPaise,
    })
    .from(purchaseLines)
    .where(eq(purchaseLines.purchaseId, id))
    .orderBy(asc(purchaseLines.lineNo));
  const payments = await tx
    .select({
      mode: sql<PurchasePaymentMode>`${purchasePayments.mode}`,
      amountPaise: purchasePayments.amountPaise,
      reference: purchasePayments.reference,
    })
    .from(purchasePayments)
    .where(eq(purchasePayments.purchaseId, id))
    .orderBy(asc(purchasePayments.id));
  return {
    ...listed,
    supplierId: purchase.supplierId,
    supplierGstin: purchase.supplierGstin,
    supplierStateCode: purchase.supplierStateCode,
    tax: purchase.tax as PurchaseView['tax'],
    pricesIncludeTax: purchase.pricesIncludeTax,
    createdAt: purchase.createdAt.toISOString(),
    taxablePaise: purchase.taxablePaise,
    cgstPaise: purchase.cgstPaise,
    sgstPaise: purchase.sgstPaise,
    igstPaise: purchase.igstPaise,
    roundOffPaise: purchase.roundOffPaise,
    lines,
    otherCharges: chargesOf(purchase),
    payments,
    cancellation: listed.cancelled ? await cancellationOf(tx, id) : null,
    cancelBlock: purchaseCancelBlock({
      cancelled: listed.cancelled,
      sameBranch: listed.branchId === caller.branchId,
    }),
  };
}

/** The six columns are all set or all null (`purchases_charges_check`). */
function chargesOf(purchase: typeof purchases.$inferSelect): PurchaseView['otherCharges'] {
  if (purchase.chargesTotalPaise === null) return null;
  return {
    rateBasisPoints: purchase.chargesRateBasisPoints ?? 0,
    taxablePaise: purchase.chargesTaxablePaise ?? 0,
    cgstPaise: purchase.chargesCgstPaise ?? 0,
    sgstPaise: purchase.chargesSgstPaise ?? 0,
    igstPaise: purchase.chargesIgstPaise ?? 0,
    totalPaise: purchase.chargesTotalPaise,
  };
}

async function cancellationOf(
  tx: Transaction,
  purchaseId: string,
): Promise<PurchaseCancellationView | null> {
  const [row] = await tx
    .select({
      businessDate: purchaseCancellations.businessDate,
      createdAt: purchaseCancellations.createdAt,
      cancelledBy: enteredBy,
      reason: purchaseCancellations.reason,
    })
    .from(purchaseCancellations)
    .innerJoin(users, eq(users.id, purchaseCancellations.createdBy))
    .where(eq(purchaseCancellations.purchaseId, purchaseId));
  if (row === undefined) return null;
  // The last movement of each item is where the cancellation left it.
  const left = await tx
    .selectDistinctOn([stockMovements.itemId], {
      itemId: stockMovements.itemId,
      itemName: items.name,
      unit: sql<BuiltInUnit>`${items.stockUnit}`,
      balanceThousandths: stockMovements.balanceAfter,
    })
    .from(stockMovements)
    .innerJoin(items, eq(items.id, stockMovements.itemId))
    .where(
      and(eq(stockMovements.purchaseId, purchaseId), eq(stockMovements.kind, 'purchase_cancelled')),
    )
    .orderBy(asc(stockMovements.itemId), desc(stockMovements.id));
  const { createdAt, ...cancellation } = row;
  return {
    ...cancellation,
    cancelledAt: createdAt.toISOString(),
    belowZero: left
      .filter(({ balanceThousandths }) => balanceThousandths < 0)
      .map(({ itemName, unit, balanceThousandths }) => ({ itemName, unit, balanceThousandths })),
  };
}
