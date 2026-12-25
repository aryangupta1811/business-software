import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  and,
  asc,
  businesses,
  eq,
  inArray,
  moveStock,
  purchaseCancellations,
  purchaseLines,
  purchases,
  recordEntry,
  sql,
  StockRuleError,
  type Database,
  type Transaction,
} from '@business-software/db';
import {
  businessDate,
  purchaseCancelBlock,
  type CancelPurchaseInput,
  type NegativeStockSetting,
  type PurchaseView,
} from '@business-software/shared';
import { CLOCK, type Clock } from '../auth/clock.js';
import { DATABASE } from '../database.module.js';
import type { Caller } from '../http/session.js';
import { brokenUniqueKey, inBusiness } from '../items/conflicts.js';
import { purchasesVisibleTo, purchaseView } from './purchases-read.service.js';
import { lockItems, writeItemPrices } from './purchases.service.js';
import { lockSupplier } from './suppliers.service.js';

interface PriceStep {
  itemId: string;
  purchaseId: string;
  /** What the line made the item's last purchase price, and what it was before. */
  cost: number;
  previousPrice: number | null;
  cancelled: boolean;
}

/** Every purchase line of the items, at any branch, oldest first. */
function priceHistory(tx: Transaction, itemIds: readonly string[]): Promise<PriceStep[]> {
  return tx
    .select({
      itemId: purchaseLines.itemId,
      purchaseId: purchaseLines.purchaseId,
      cost: purchaseLines.costPerStockUnitPaise,
      previousPrice: purchaseLines.previousPurchasePrice,
      cancelled: sql<boolean>`${purchaseCancellations.id} is not null`,
    })
    .from(purchaseLines)
    .leftJoin(purchaseCancellations, eq(purchaseCancellations.purchaseId, purchaseLines.purchaseId))
    .where(inArray(purchaseLines.itemId, [...itemIds]))
    .orderBy(asc(purchaseLines.purchaseId), asc(purchaseLines.lineNo));
}

/**
 * The item's last purchase price once `purchaseId` is cancelled (`04` #9): the price from before
 * it, going back past entries cancelled earlier. It stays when a later entry still stands, or
 * when it isn't this entry's any more because someone has set another.
 */
function priceWithout(
  lines: readonly PriceStep[],
  purchaseId: string,
  price: number | null,
): number | null {
  const last = lines.findLastIndex((line) => line.purchaseId === purchaseId);
  if (lines.slice(last + 1).some((line) => !line.cancelled)) return price;
  let before = price;
  for (const line of lines.slice(0, last + 1).reverse()) {
    if (!line.cancelled || line.cost !== before) break;
    before = line.previousPrice;
  }
  return before;
}

/**
 * Cancelling a purchase entry (P2.1; `04` #11, #15; ADR 0052): one transaction that writes the
 * cancellation, takes the goods out again at what they cost, puts the average cost and the last
 * purchase price back, and logs it. The entry itself is never touched.
 */
@Injectable()
export class CancelPurchaseService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async cancel(caller: Caller, id: string, input: CancelPurchaseInput): Promise<PurchaseView> {
    try {
      return await inBusiness(this.database, caller, (tx) => this.once(tx, caller, id, input));
    } catch (error) {
      if (brokenUniqueKey(error) === 'purchase_cancellations_request_key_unique') {
        throw new UnprocessableEntityException({ code: 'key_reused' });
      }
      if (error instanceof StockRuleError && error.code === 'below_zero') {
        throw new ConflictException({ code: 'below_zero', itemId: error.itemId });
      }
      throw error;
    }
  }

  private async once(
    tx: Transaction,
    caller: Caller,
    purchaseId: string,
    { requestKey, reason }: CancelPurchaseInput,
  ): Promise<PurchaseView> {
    const [purchase] = await tx
      .select()
      .from(purchases)
      .where(and(eq(purchases.id, purchaseId), purchasesVisibleTo(caller)));
    if (purchase === undefined) throw new NotFoundException({ code: 'not_found' });

    // Whoever else saves or cancels this supplier's bills finishes first; only then look.
    await lockSupplier(tx, purchase.supplierId);
    const [replayed] = await tx
      .select({ purchaseId: purchaseCancellations.purchaseId })
      .from(purchaseCancellations)
      .where(eq(purchaseCancellations.requestKey, requestKey));
    if (replayed !== undefined) {
      if (replayed.purchaseId === purchaseId) return purchaseView(tx, caller, purchaseId);
      throw new UnprocessableEntityException({ code: 'key_reused' });
    }
    const [done] = await tx
      .select({ id: purchaseCancellations.id })
      .from(purchaseCancellations)
      .where(eq(purchaseCancellations.purchaseId, purchaseId));
    const block = purchaseCancelBlock({
      cancelled: done !== undefined,
      sameBranch: purchase.branchId === caller.branchId,
    });
    if (block !== null) throw new ConflictException({ code: block });

    const now = this.clock.now();
    const today = businessDate(now);
    await tx.insert(purchaseCancellations).values({
      purchaseId,
      businessDate: today,
      requestKey,
      reason,
      createdBy: caller.userId,
      createdAt: now,
    });
    const [business] = await tx
      .select({ negativeStock: businesses.negativeStock })
      .from(businesses);
    if (business === undefined) throw new Error("The caller's business is missing");
    const lines = await tx
      .select({
        itemId: purchaseLines.itemId,
        stockQuantity: purchaseLines.stockQuantity,
        cost: purchaseLines.costPerStockUnitPaise,
      })
      .from(purchaseLines)
      .where(eq(purchaseLines.purchaseId, purchaseId))
      .orderBy(asc(purchaseLines.lineNo));
    const locked = await lockItems(
      tx,
      lines.map((line) => line.itemId),
    );
    await moveStock(tx, {
      branchId: purchase.branchId,
      actorId: caller.userId,
      businessDate: today,
      belowZero: business.negativeStock as NegativeStockSetting,
      purchaseId,
      lines: lines.map((line) => ({
        itemId: line.itemId,
        kind: 'purchase_cancelled' as const,
        quantity: -line.stockQuantity,
        unitCost: line.cost,
      })),
    });

    const history = await priceHistory(tx, [...locked.keys()]);
    for (const [itemId, { purchasePrice }] of locked) {
      const lines = history.filter((line) => line.itemId === itemId);
      const price = priceWithout(lines, purchaseId, purchasePrice);
      if (price !== purchasePrice) await writeItemPrices(tx, itemId, { purchasePrice: price });
    }
    await recordEntry(tx, {
      actorId: caller.userId,
      action: 'purchase.cancelled',
      entityType: 'purchase',
      entityId: purchaseId,
      branchId: purchase.branchId,
      reason,
      after: {
        supplierName: purchase.supplierName,
        billNumber: purchase.billNumber,
        billDate: purchase.billDate,
        billTotalPaise: purchase.billTotalPaise,
        businessDate: today,
      },
    });
    return purchaseView(tx, caller, purchaseId);
  }
}
