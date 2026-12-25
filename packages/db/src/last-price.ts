// An item's last purchase price, and what it was before a mistaken purchase (`04` #9, #11;
// ADR 0052). A branch with no cost of its own borrows this price for stock it finds or sells, so
// cancelling the purchase has to put right what was borrowed, too.
import type { Paise } from '@business-software/shared';
import { asc, eq, inArray } from 'drizzle-orm';
import { purchaseCancellations, purchaseLines } from './schema.js';
import type { Transaction } from './tenancy.js';

/** A purchase line made the item's last purchase price `cost`; before, it was `previousPrice`. */
export interface PriceStep {
  itemId: string;
  purchaseId: string;
  cancellationId: string | null;
  cost: Paise;
  previousPrice: Paise | null;
}

/** Every purchase line of the items, at any branch, oldest first. */
export function readPriceSteps(tx: Transaction, itemIds: readonly string[]): Promise<PriceStep[]> {
  return tx
    .select({
      itemId: purchaseLines.itemId,
      purchaseId: purchaseLines.purchaseId,
      cancellationId: purchaseCancellations.id,
      cost: purchaseLines.costPerStockUnitPaise,
      previousPrice: purchaseLines.previousPurchasePrice,
    })
    .from(purchaseLines)
    .leftJoin(purchaseCancellations, eq(purchaseCancellations.purchaseId, purchaseLines.purchaseId))
    .where(inArray(purchaseLines.itemId, [...itemIds]))
    .orderBy(asc(purchaseLines.purchaseId), asc(purchaseLines.lineNo));
}

/**
 * What `price`, the item's last purchase price at the moment of `at`, would have been without the
 * purchases cancelled since: the price from before them, going back past ones cancelled earlier.
 * It stays when an entry that still stands set it, or when no entry did because someone typed it.
 * `at` is the id of the record made then: ids (UUIDv7) sort by time.
 */
export function priceWithoutCancelled(
  steps: readonly PriceStep[],
  at: string,
  price: Paise | null,
): Paise | null {
  const before = steps.filter((step) => step.purchaseId < at);
  // Newer entries cancelled by then had already given the price back.
  const last = before.findLastIndex(
    ({ cancellationId }) => cancellationId === null || cancellationId >= at,
  );
  let right = price;
  for (const step of before.slice(0, last + 1).reverse()) {
    if (step.cancellationId === null || step.cost !== right) break;
    right = step.previousPrice;
  }
  return right;
}
