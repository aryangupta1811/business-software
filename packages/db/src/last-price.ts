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
 * purchases cancelled since. Goes back one entry at a time: to the price from before it, as it was
 * when that entry was made, so an entry cancelled by then is passed over, having given its price
 * back already. It stops at an entry that still stands, or at a price someone typed.
 * `at` is the id of the record made then: ids (UUIDv7) sort by time.
 */
export function priceWithoutCancelled(
  steps: readonly PriceStep[],
  at: string,
  price: Paise | null,
): Paise | null {
  let moment = at;
  let right = price;
  for (const { purchaseId, cancellationId, cost, previousPrice } of steps.toReversed()) {
    // Another line of the same purchase has the moment's own id, and counts.
    if (purchaseId > moment || (cancellationId !== null && cancellationId < moment)) continue;
    if (cancellationId === null || cost !== right) break;
    right = previousPrice;
    moment = purchaseId;
  }
  return right;
}
