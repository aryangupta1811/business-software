// The only way stock changes (ADR 0007 rules 3, 4 and 6; P1.8 design §6). It takes a
// transaction, never the database, so the movements commit or roll back with the action that
// caused them, its entry log row included.
import {
  averageAfter,
  averageWithout,
  belowZeroOutcome,
  movementValue,
  stockQuantityProblem,
  type AdjustmentReason,
  type BuiltInUnit,
  type CostMovement,
  type NegativeStockSetting,
  type Paise,
  type StockMovementKind,
} from '@business-software/shared';
import { and, asc, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import { syncStockAlerts } from './alerts.js';
import { priceWithoutCancelled, readPriceSteps } from './last-price.js';
import {
  creditNotes,
  items,
  itemStock,
  purchaseCancellations,
  purchaseLines,
  stockMovements,
} from './schema.js';
import type { Transaction } from './tenancy.js';

export interface StockLine {
  itemId: string;
  kind: StockMovementKind;
  /** Signed thousandths of the item's stock unit. */
  quantity: number;
  /**
   * Paise per stock unit for stock coming in (opening stock, purchases). Left out or null: the
   * branch's average cost, else the item's purchase price; for a `sale_cancelled` and a
   * `sale_return` it is the cost the goods left at, and none means it was never known. Stock
   * going out leaves at the average (Module 01 #4), except a `purchase_cancelled`, which takes
   * out exactly what the purchase brought in.
   */
  unitCost?: Paise | null;
  /** Adjustments only (Module 01 #11). */
  reason?: AdjustmentReason;
  note?: string | null;
}

export interface MoveStockInput {
  branchId: string;
  actorId: string;
  /** The IST day the action belongs to (`06` #7); see `businessDate()` in shared. */
  businessDate: string;
  /**
   * What a line that takes stock below zero does: `refuse` for write-offs (owner answer 2A),
   * or the business's `negative_stock` setting for sales (#12).
   */
  belowZero: 'refuse' | NegativeStockSetting;
  /** Idempotency (ADR 0007 rule 7), for a call with one line. Bills key the bill instead. */
  requestKey?: string;
  /** The bill a `sale` or `sale_cancelled` belongs to: every line of the call is that bill's. */
  billId?: string;
  /**
   * The credit note of a return: every `sale_return` of the call is its, and an adjustment beside
   * one writes off what came back damaged.
   */
  creditNoteId?: string;
  /** The supplier's bill of a `purchase` or `purchase_cancelled`: every line of the call is its. */
  purchaseId?: string;
  lines: readonly StockLine[];
}

export interface MovedLine {
  movementId: string;
  itemId: string;
  quantity: number;
  balanceBefore: number;
  balanceAfter: number;
  unitCost: Paise | null;
  value: Paise | null;
  /** The branch's average cost after this line. */
  averageCost: Paise | null;
  /** Taken below zero under the `warn` setting: the counter shows a warning. */
  warned: boolean;
}

export type StockRuleCode =
  | 'not_found'
  | 'archived'
  | 'service_has_no_stock'
  | 'invalid'
  | 'whole_units_only'
  | 'opening_exists'
  | 'cost_required'
  | 'below_zero';

/** A line broke a stock rule; nothing was written. The API turns `code` into its answer. */
export class StockRuleError extends Error {
  constructor(
    readonly code: StockRuleCode,
    readonly itemId: string,
  ) {
    super(`Stock rule ${code} for item ${itemId}`);
    this.name = 'StockRuleError';
  }
}

interface ItemFacts {
  kind: string;
  stockUnit: BuiltInUnit;
  purchasePrice: Paise | null;
  archived: boolean;
}

/** A map entry the code above has just made sure of. */
function entry<T>(map: ReadonlyMap<string, T>, key: string): T {
  const value = map.get(key);
  if (value === undefined) throw new Error(`No entry for ${key}`);
  return value;
}

/** Goods a bill took, coming back at the cost they left at: the bill was cancelled, or returned. */
function isSoldGoodsBack(line: StockLine): boolean {
  return line.kind === 'sale_cancelled' || line.kind === 'sale_return';
}

/** An item's movements at a branch, and the purchases its average cost must forget (`04` #11). */
interface CostReplay {
  movements: CostMovement[];
  cancelled: Set<string>;
}

/** Kinds that take the item's last purchase price when the branch has no cost of its own. */
const BORROWS_PRICE = ['opening', 'adjustment', 'sale'] as const satisfies StockMovementKind[];
const borrowsPrice = (kind: StockMovementKind) =>
  (BORROWS_PRICE as readonly StockMovementKind[]).includes(kind);

/** Read under the item's stock row lock, one item at a time: a popular item has many movements. */
async function readCostReplay(
  tx: Transaction,
  { branchId, itemId }: { branchId: string; itemId: string },
): Promise<CostReplay> {
  const rows = await tx
    .select({
      id: stockMovements.id,
      kind: sql<StockMovementKind>`${stockMovements.kind}`,
      quantity: stockMovements.quantity,
      unitCost: stockMovements.unitCost,
      billId: sql<string | null>`coalesce(${stockMovements.billId}, ${creditNotes.billId})`,
      purchaseId: stockMovements.purchaseId,
    })
    .from(stockMovements)
    .leftJoin(
      creditNotes,
      and(
        eq(creditNotes.businessId, stockMovements.businessId),
        eq(creditNotes.id, stockMovements.creditNoteId),
      ),
    )
    .where(and(eq(stockMovements.branchId, branchId), eq(stockMovements.itemId, itemId)))
    .orderBy(asc(stockMovements.id));
  const cancelled = new Set<string>();
  for (const { kind, purchaseId } of rows) {
    if (kind === 'purchase_cancelled' && purchaseId !== null) cancelled.add(purchaseId);
  }
  const prices = await readPriceSteps(tx, [itemId]);
  // The replay uses these costs only where the branch had none, so there they were borrowed.
  const movements = rows.map(({ id, ...row }) =>
    borrowsPrice(row.kind)
      ? { ...row, unitCost: priceWithoutCancelled(prices, id, row.unitCost) }
      : row,
  );
  return { movements, cancelled };
}

/**
 * The items of `lines` whose average can't simply be mixed on: a purchase being cancelled now,
 * and sold goods coming back to an item that had one cancelled at any branch, as their bill may
 * carry the mistaken cost.
 */
async function costReplays(
  tx: Transaction,
  { branchId, purchaseId, lines }: MoveStockInput,
): Promise<Map<string, CostReplay>> {
  const idsOf = (wanted: (line: StockLine) => boolean) => [
    ...new Set(lines.filter(wanted).map((line) => line.itemId)),
  ];
  const itemIds = idsOf((line) => line.kind === 'purchase_cancelled');
  if (itemIds.length > 0 && purchaseId === undefined) {
    throw new Error('A cancelled purchase needs its purchase');
  }
  const comingBack = idsOf(isSoldGoodsBack);
  if (comingBack.length > 0) {
    const rows = await tx
      .selectDistinct({ itemId: stockMovements.itemId })
      .from(stockMovements)
      .where(
        and(
          inArray(stockMovements.itemId, comingBack),
          eq(stockMovements.kind, 'purchase_cancelled'),
        ),
      );
    itemIds.push(...rows.map((row) => row.itemId));
  }
  const replays = new Map<string, CostReplay>();
  for (const itemId of itemIds) {
    const replay = await readCostReplay(tx, { branchId, itemId });
    if (purchaseId !== undefined) replay.cancelled.add(purchaseId);
    replays.set(itemId, replay);
  }
  return replays;
}

/**
 * Works out again the average cost at the other branches that borrowed a cancelled purchase's
 * price: the ones where something was written down since at the cost of an entry now cancelled
 * (this one or another, as one mistake may stand on the next). Their stock can't change
 * meanwhile: whoever cancels a purchase has locked its items for update, and every `moveStock`
 * needs a share of that lock.
 */
async function returnBorrowedCosts(
  tx: Transaction,
  { branchId, purchaseId, itemIds }: { branchId: string; purchaseId: string; itemIds: string[] },
): Promise<void> {
  const borrowers = await tx
    .selectDistinct({ itemId: stockMovements.itemId, branchId: stockMovements.branchId })
    .from(stockMovements)
    .innerJoin(
      purchaseLines,
      and(
        eq(purchaseLines.itemId, stockMovements.itemId),
        eq(purchaseLines.costPerStockUnitPaise, stockMovements.unitCost),
      ),
    )
    .innerJoin(
      purchaseCancellations,
      eq(purchaseCancellations.purchaseId, purchaseLines.purchaseId),
    )
    .where(
      and(
        inArray(stockMovements.itemId, itemIds),
        ne(stockMovements.branchId, branchId),
        gt(stockMovements.id, purchaseId),
        inArray(stockMovements.kind, BORROWS_PRICE),
      ),
    )
    .orderBy(asc(stockMovements.itemId), asc(stockMovements.branchId));
  for (const borrower of borrowers) {
    const { movements, cancelled } = await readCostReplay(tx, borrower);
    await tx
      .update(itemStock)
      .set({ averageCost: averageWithout(movements, cancelled), updatedAt: new Date() })
      .where(and(eq(itemStock.branchId, borrower.branchId), eq(itemStock.itemId, borrower.itemId)));
  }
}

/** The bill the call's sold goods come back from. */
async function returnedBill(
  tx: Transaction,
  { billId, creditNoteId }: MoveStockInput,
): Promise<string | null> {
  if (creditNoteId === undefined) return billId ?? null;
  const [note] = await tx
    .select({ billId: creditNotes.billId })
    .from(creditNotes)
    .where(eq(creditNotes.id, creditNoteId));
  return note?.billId ?? null;
}

interface Balance {
  quantity: number;
  averageCost: Paise | null;
  lastMovementId: string | null;
}

/**
 * Applies `lines` at one branch: locks each item's stock row in item-ID order (so two calls
 * can never deadlock), checks the rules, writes one movement per line and updates the totals.
 * Throws `StockRuleError` before writing any movement if a line breaks a rule; the caller's
 * transaction should still roll back. A line that crosses an item's low-stock level or empties
 * it raises, changes or clears its alert here too.
 */
export async function moveStock(tx: Transaction, input: MoveStockInput): Promise<MovedLine[]> {
  if (input.requestKey !== undefined && input.lines.length !== 1) {
    throw new Error('moveStock takes a request key for one line only');
  }
  const itemIds = [...new Set(input.lines.map((line) => line.itemId))].sort();
  if (itemIds.length === 0) return [];

  // FOR SHARE: no one archives or edits these items until this transaction ends. Shared
  // locks don't block each other, so two bills with the same items both proceed.
  const itemRows = await tx
    .select({
      id: items.id,
      kind: items.kind,
      stockUnit: items.stockUnit,
      purchasePrice: items.purchasePrice,
      archivedAt: items.archivedAt,
    })
    .from(items)
    .where(inArray(items.id, itemIds))
    .orderBy(asc(items.id))
    .for('share');
  const facts = new Map<string, ItemFacts>(
    itemRows.map((row) => [
      row.id,
      {
        kind: row.kind,
        stockUnit: row.stockUnit as BuiltInUnit,
        purchasePrice: row.purchasePrice,
        archived: row.archivedAt !== null,
      },
    ]),
  );
  // Rules that need only the item, before any stock row is created.
  for (const line of input.lines) {
    const item = facts.get(line.itemId);
    if (item === undefined) throw new StockRuleError('not_found', line.itemId);
    const comesBack = isSoldGoodsBack(line);
    if (comesBack || line.kind === 'purchase_cancelled' || input.creditNoteId !== undefined) {
      // What a bill took goes back however the item has been edited since: archived, counted in
      // another unit, made a service. Refusing would leave a bill nobody can cancel or return. The
      // same holds for writing off what came back damaged, and for cancelling a purchase.
      const rightWay = comesBack ? line.quantity > 0 : line.quantity < 0;
      if (!Number.isSafeInteger(line.quantity) || !rightWay) {
        throw new StockRuleError('invalid', line.itemId);
      }
      continue;
    }
    if (item.kind !== 'goods') throw new StockRuleError('service_has_no_stock', line.itemId);
    if (item.archived) throw new StockRuleError('archived', line.itemId);
    const problem = stockQuantityProblem(item.stockUnit, line.quantity);
    if (problem !== null) throw new StockRuleError(problem, line.itemId);
    if (line.kind === 'opening' && line.quantity < 0) {
      throw new StockRuleError('invalid', line.itemId);
    }
  }

  // The first movement of an item at a branch makes its row. Rows are inserted and then
  // locked in item-ID order, the order every caller uses (ADR 0007 rule 6).
  await tx
    .insert(itemStock)
    .values(itemIds.map((itemId) => ({ branchId: input.branchId, itemId })))
    .onConflictDoNothing({ target: [itemStock.businessId, itemStock.branchId, itemStock.itemId] });
  const stockRows = await tx
    .select({
      itemId: itemStock.itemId,
      quantity: itemStock.quantity,
      averageCost: itemStock.averageCost,
      lastMovementId: itemStock.lastMovementId,
    })
    .from(itemStock)
    .where(and(eq(itemStock.branchId, input.branchId), inArray(itemStock.itemId, itemIds)))
    .orderBy(asc(itemStock.itemId))
    .for('update');
  const balances = new Map<string, Balance>(stockRows.map((row) => [row.itemId, { ...row }]));

  const replays = await costReplays(tx, input);
  const billId = replays.size > 0 ? await returnedBill(tx, input) : null;

  // Every line's rules are checked before any movement is written, so a refusal leaves no
  // movement behind even for a caller that catches it (only empty stock rows, which hold).
  const planned: (Omit<MovedLine, 'movementId'> & { line: StockLine })[] = [];
  const moved = new Set<string>();
  for (const line of input.lines) {
    const item = entry(facts, line.itemId);
    const balance = entry(balances, line.itemId);
    if (line.kind === 'opening' && (balance.lastMovementId !== null || moved.has(line.itemId))) {
      throw new StockRuleError('opening_exists', line.itemId);
    }
    const balanceAfter = balance.quantity + line.quantity;
    const outcome = belowZeroOutcome(input.belowZero, line.quantity, balanceAfter);
    if (outcome === 'refuse') throw new StockRuleError('below_zero', line.itemId);

    const known = balance.averageCost ?? item.purchasePrice;
    const unitCost =
      isSoldGoodsBack(line) || line.kind === 'purchase_cancelled'
        ? (line.unitCost ?? null)
        : line.quantity > 0
          ? (line.unitCost ?? known)
          : known;
    if (line.kind === 'opening' && unitCost === null) {
      throw new StockRuleError('cost_required', line.itemId);
    }
    const replay = replays.get(line.itemId);
    replay?.movements.push({
      kind: line.kind,
      quantity: line.quantity,
      unitCost,
      billId: isSoldGoodsBack(line) ? billId : null,
      purchaseId: input.purchaseId ?? null,
    });
    const averageCost =
      replay === undefined
        ? averageAfter(balance.quantity, balance.averageCost, line.quantity, unitCost)
        : averageWithout(replay.movements, replay.cancelled);
    planned.push({
      line,
      itemId: line.itemId,
      quantity: line.quantity,
      balanceBefore: balance.quantity,
      balanceAfter,
      unitCost,
      value: unitCost === null ? null : movementValue(line.quantity, unitCost),
      averageCost,
      warned: outcome === 'warn',
    });
    moved.add(line.itemId);
    balances.set(line.itemId, { ...balance, quantity: balanceAfter, averageCost });
  }

  const results: MovedLine[] = [];
  for (const { line, ...result } of planned) {
    const [row] = await tx
      .insert(stockMovements)
      .values({
        branchId: input.branchId,
        itemId: line.itemId,
        kind: line.kind,
        quantity: line.quantity,
        unitCost: result.unitCost,
        value: result.value,
        balanceAfter: result.balanceAfter,
        businessDate: input.businessDate,
        reason: line.reason ?? null,
        note: line.note ?? null,
        actorId: input.actorId,
        requestKey: input.requestKey ?? null,
        billId: input.billId ?? null,
        creditNoteId: line.kind === 'sale_return' ? (input.creditNoteId ?? null) : null,
        purchaseId: input.purchaseId ?? null,
      })
      .returning({ id: stockMovements.id });
    if (row === undefined) throw new Error('No movement row returned');
    results.push({ movementId: row.id, ...result });
    entry(balances, line.itemId).lastMovementId = row.id;
  }

  for (const itemId of itemIds) {
    const balance = entry(balances, itemId);
    await tx
      .update(itemStock)
      .set({
        quantity: balance.quantity,
        averageCost: balance.averageCost,
        lastMovementId: balance.lastMovementId,
        updatedAt: new Date(),
      })
      .where(and(eq(itemStock.branchId, input.branchId), eq(itemStock.itemId, itemId)));
  }
  if (input.purchaseId !== undefined && input.lines[0]?.kind === 'purchase_cancelled') {
    const { branchId, purchaseId } = input;
    await returnBorrowedCosts(tx, { branchId, purchaseId, itemIds });
  }
  // Alerts follow the new balances in this same transaction (ADR 0046).
  await syncStockAlerts(tx, { itemIds, branchId: input.branchId });
  return results;
}

export interface StockMismatch {
  branchId: string;
  itemId: string;
  quantity: number;
  /** The sum of the item's movements at the branch. */
  moved: number;
  /** The balance after the movement the row says came last; null if there is none. */
  lastBalance: number | null;
}

/**
 * Totals that disagree with their ledger, in the current business: a total that isn't the sum
 * of its movements, or isn't the balance after its last one. Empty means the ledger holds.
 * Tests run it after every stock test; it is also the evening check's one-line audit.
 */
export async function findStockMismatches(tx: Transaction): Promise<StockMismatch[]> {
  const { rows } = await tx.execute<{
    branch_id: string;
    item_id: string;
    quantity: string;
    moved: string;
    last_balance: string | null;
  }>(sql`
    select s.branch_id, s.item_id, s.quantity,
           coalesce((select sum(m.quantity) from stock_movements m
                      where m.branch_id = s.branch_id and m.item_id = s.item_id), 0) as moved,
           (select m.balance_after from stock_movements m where m.id = s.last_movement_id)
             as last_balance
      from item_stock s
     where s.quantity <> coalesce((select sum(m.quantity) from stock_movements m
                                    where m.branch_id = s.branch_id and m.item_id = s.item_id), 0)
        or s.quantity is distinct from coalesce(
             (select m.balance_after from stock_movements m where m.id = s.last_movement_id), 0)
    union all
    select m.branch_id, m.item_id, 0, sum(m.quantity), null
      from stock_movements m
     where not exists (select 1 from item_stock s
                        where s.branch_id = m.branch_id and s.item_id = m.item_id)
     group by m.branch_id, m.item_id`);
  return rows.map((row) => ({
    branchId: row.branch_id,
    itemId: row.item_id,
    quantity: Number(row.quantity),
    moved: Number(row.moved),
    lastBalance: row.last_balance === null ? null : Number(row.last_balance),
  }));
}
