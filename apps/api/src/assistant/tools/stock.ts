// `09` #5: what is on the shelf, what is low, what runs out soon and what doesn't sell. Low stock is
// the dashboard's and the bell's rule (`07` #4). No costs: the question isn't about them.
import {
  and,
  billLines,
  bills,
  branches,
  creditNoteLines,
  creditNotes,
  eq,
  isNull,
  items,
  itemStock,
  sql,
  stockMovements,
  type Database,
  type Transaction,
} from '@business-software/db';
import { addDays, businessDate, daysBetween } from '@business-software/shared';
import { z } from 'zod';
import { billsWhere, creditNotesWhere, lowStock, num } from '../../dashboard/figures.js';
import type { StockService } from '../../stock/stock.service.js';
import {
  amountOf,
  at,
  branchInput,
  EVER,
  inReadOnly,
  itemNames,
  may,
  nameInput,
  pick,
  pickBranch,
  readItems,
  REFUSED,
  say,
  sumOf,
  top,
  type Dates,
  type ItemName,
  type Place,
} from './common.js';
import type { Lookup, LookupAnswer, LookupData } from './lookup.js';

const PACE_DAYS = 30;
/** Sold on fewer days than this in those 30, an average says nothing. */
const MIN_DAYS_SOLD = 3;
const NOT_ENOUGH = 'not enough sales to say';
const PACE_NOTE = `How long stock lasts is the stock divided by the average daily sales of the last ${String(PACE_DAYS)} days. It is not a forecast.`;

const input = z
  .strictObject({
    kind: z
      .enum(['item', 'low', 'running_out', 'not_sold'])
      .describe(
        "item: the stock of the item named in `item`, and how long it lasts. low: at or below the low-stock level the owner set. running_out: will run out within `days` days at the last 30 days' pace. not_sold: in stock, but not sold for `days` days (dead stock).",
      ),
    item: nameInput('Needed for kind item, and only for it').optional(),
    days: z
      .int()
      .min(1)
      .max(3650)
      .optional()
      .describe('Only for running_out (default 7) and not_sold (default 90)'),
    branch: branchInput.optional(),
  })
  .superRefine(({ kind, item, days }, context) => {
    if ((kind === 'item') !== (item !== undefined)) {
      const message = kind === 'item' ? 'Needed for kind item' : `Leave out for ${kind}`;
      context.addIssue({ code: 'custom', path: ['item'], message });
    }
    if ((kind === 'item' || kind === 'low') && days !== undefined) {
      context.addIssue({ code: 'custom', path: ['days'], message: `Leave out for ${kind}` });
    }
  });

export function stockLookup(
  database: Database,
  stock: StockService,
): Lookup<z.infer<typeof input>> {
  return {
    name: 'stock',
    description:
      "Stock on hand now: one item's stock at each branch, items that are low or out, items that will run out soon, and items that are not selling. For what sold best or worst use top_items.",
    input,
    async run(caller, { kind, item: asked, days, branch }, now) {
      if (!may(caller, 'items.view', 'stock.view')) return REFUSED;
      const today = businessDate(now);
      const window = { from: addDays(today, 1 - PACE_DAYS), to: today };
      const found = await inReadOnly(
        database,
        caller,
        async (tx): Promise<LookupAnswer | { item: ItemName; place: Place; pace: Pace }> => {
          const place = await pickBranch(tx, caller, branch);
          if ('answer' in place) return place.answer;
          const where = { ...at(place.one), by: kind };
          if (asked !== undefined) {
            const item = pick(await readItems(tx), asked);
            if ('answer' in item) return item.answer;
            const pace = await paceOf(tx, window, place.one.id);
            return { item: item.one, place: place.one, pace };
          }
          if (kind === 'low') return say(where, await low(tx, place.one));
          if (kind === 'running_out') {
            const within = days ?? 7;
            const pace = await paceOf(tx, window, place.one.id);
            return say({ ...where, days: within }, await runningOut(tx, place.one, pace, within));
          }
          const since = days ?? 90;
          return say({ ...where, days: since }, await notSold(tx, place.one, today, since));
        },
      );
      if ('refused' in found) return found;

      const { item, place, pace } = found;
      const scope = { ...at(place), by: kind, name: item.name };
      if (item.kind !== 'goods') {
        return say(scope, { ...itemNames(item), notes: ['A service has no stock.'] });
      }
      const view = await stock.view(caller, item.id, { branch: place.id });
      const inAll = sumOf(view.branches, (row) => row.quantity);
      return say(scope, {
        ...itemNames(item),
        stockInAll: amountOf(inAll, item.unit),
        ...top(view.branches, (row) => ({
          branch: row.branchName,
          stock: amountOf(row.quantity, item.unit),
          low: row.low,
          ...(row.lowStockLevel !== null &&
            row.lowStockLevel > 0 && { lowStockLevel: amountOf(row.lowStockLevel, item.unit) }),
          ...lasts(row.quantity, pace.get(key(item.id, row.branchId)), item.unit),
        })),
        notes: [PACE_NOTE, ...(item.archived ? ['This item is archived.'] : [])],
      });
    },
  };
}

// ---- Low ----

async function low(tx: Transaction, place: Place): Promise<LookupData> {
  const rows = await lowStock(tx, place.id);
  return {
    itemsLowOrOut: itemsIn(rows.map((row) => row.itemId)),
    itemsOut: itemsIn(rows.filter((row) => row.quantity <= 0).map((row) => row.itemId)),
    order: 'out of stock first, then lowest against its level',
    ...top(rows, (row) => ({
      ...itemNames(row),
      ...(place.name === null && { branch: row.branchName }),
      stock: amountOf(row.quantity, row.stockUnit),
      lowStockLevel: amountOf(row.lowStockLevel, row.stockUnit),
    })),
    notes: ['Only items with a low-stock level are checked.'],
  };
}

/** An item low at two branches is one item, as on the dashboard. */
const itemsIn = (ids: readonly string[]) => new Set(ids).size;

// ---- Running out ----

/** What an item sold at a branch, less what came back, and on how many days. */
interface Sold {
  quantity: number;
  days: number;
}
type Pace = Map<string, Sold>;
const key = (itemId: string, branchId: string) => `${itemId} ${branchId}`;

async function paceOf(tx: Transaction, window: Dates, branch: string): Promise<Pace> {
  const sold = await tx
    .select({
      itemId: billLines.itemId,
      branchId: bills.branchId,
      quantity: num(sql`coalesce(sum(${billLines.stockQuantity}), 0)`),
      days: num(sql`count(distinct ${bills.businessDate})`),
    })
    .from(billLines)
    .innerJoin(bills, eq(bills.id, billLines.billId))
    .where(billsWhere(window, branch))
    .groupBy(billLines.itemId, bills.branchId);
  const returned = await tx
    .select({
      itemId: billLines.itemId,
      branchId: creditNotes.branchId,
      quantity: num(sql`coalesce(sum(${creditNoteLines.stockQuantity}), 0)`),
    })
    .from(creditNoteLines)
    .innerJoin(creditNotes, eq(creditNotes.id, creditNoteLines.creditNoteId))
    .innerJoin(billLines, eq(billLines.id, creditNoteLines.billLineId))
    .where(creditNotesWhere(window, branch))
    .groupBy(billLines.itemId, creditNotes.branchId);
  const pace: Pace = new Map(
    sold.map(({ itemId, branchId, ...own }) => [key(itemId, branchId), own]),
  );
  for (const row of returned) {
    const own = pace.get(key(row.itemId, row.branchId));
    if (own !== undefined) own.quantity -= row.quantity;
  }
  return pace;
}

/** Days the stock lasts, not rounded; null when too little was sold to say. */
function daysLeft(stock: number, sold: Sold | undefined): number | null {
  if (sold === undefined || sold.days < MIN_DAYS_SOLD || sold.quantity <= 0) return null;
  return (Math.max(0, stock) * PACE_DAYS) / sold.quantity;
}

function lasts(stock: number, sold: Sold | undefined, unit: string): LookupData {
  const left = daysLeft(stock, sold);
  if (left === null || sold === undefined) return { lastsAboutDays: NOT_ENOUGH };
  return {
    averageDailySales: amountOf(Math.round(sold.quantity / PACE_DAYS), unit),
    // Cut, not rounded up: 3.99 days is not four.
    lastsAboutDays: Math.floor(left * 10) / 10,
  };
}

async function runningOut(
  tx: Transaction,
  place: Place,
  pace: Pace,
  within: number,
): Promise<LookupData> {
  const rows = (await shelf(tx, place.id)).map((row) => {
    const sold = pace.get(key(row.id, row.branchId));
    return { ...row, sold, left: daysLeft(row.quantity, sold) };
  });
  const soon = rows
    .flatMap((row) => (row.left === null || row.left > within ? [] : [{ ...row, left: row.left }]))
    .sort((a, b) => a.left - b.left || a.name.localeCompare(b.name));
  const unclear = itemsIn(
    rows.filter((row) => row.sold !== undefined && row.left === null).map((row) => row.id),
  );
  return {
    withinDays: within,
    items: itemsIn(soon.map((row) => row.id)),
    order: 'runs out first',
    ...top(soon, (row) => ({
      ...itemNames(row),
      ...(place.name === null && { branch: row.branchName }),
      stock: amountOf(row.quantity, row.unit),
      ...lasts(row.quantity, row.sold, row.unit),
    })),
    ...(unclear > 0 && { itemsWithNotEnoughSalesToSay: unclear }),
    notes: [PACE_NOTE],
  };
}

/** Every live item's stock at each live branch it has been at. */
function shelf(tx: Transaction, branch: string) {
  return tx
    .select({
      id: items.id,
      name: items.name,
      hindiName: items.hindiName,
      unit: items.stockUnit,
      branchId: branches.id,
      branchName: branches.name,
      quantity: itemStock.quantity,
    })
    .from(itemStock)
    .innerJoin(items, eq(items.id, itemStock.itemId))
    .innerJoin(branches, eq(branches.id, itemStock.branchId))
    .where(
      and(
        eq(items.kind, 'goods'),
        isNull(items.archivedAt),
        isNull(branches.archivedAt),
        branch === 'all' ? undefined : eq(itemStock.branchId, branch),
      ),
    );
}

// ---- Not selling ----

/** In stock, first came in at least `days` days ago, and no bill since then. */
async function notSold(
  tx: Transaction,
  place: Place,
  today: string,
  days: number,
): Promise<LookupData> {
  const lastSales = await tx
    .select({ itemId: billLines.itemId, last: sql<string>`max(${bills.businessDate})::text` })
    .from(billLines)
    .innerJoin(bills, eq(bills.id, billLines.billId))
    .where(billsWhere({ from: EVER, to: today }, place.id))
    .groupBy(billLines.itemId);
  const arrivals = await tx
    .select({
      itemId: stockMovements.itemId,
      first: sql<string>`min(${stockMovements.businessDate})::text`,
    })
    .from(stockMovements)
    .where(place.id === 'all' ? undefined : eq(stockMovements.branchId, place.id))
    .groupBy(stockMovements.itemId);
  const lastOf = new Map(lastSales.map((row) => [row.itemId, row.last]));
  const firstOf = new Map(arrivals.map((row) => [row.itemId, row.first]));
  const byItem = new Map<string, Awaited<ReturnType<typeof shelf>>[number]>();
  for (const row of await shelf(tx, place.id)) {
    const own = byItem.get(row.id);
    byItem.set(row.id, { ...row, quantity: row.quantity + (own?.quantity ?? 0) });
  }
  const cutoff = addDays(today, -days);
  const still = [...byItem.values()]
    .map((row) => ({ ...row, last: lastOf.get(row.id) ?? null }))
    .filter(
      (row) =>
        row.quantity > 0 &&
        (firstOf.get(row.id) ?? today) <= cutoff &&
        (row.last === null || row.last <= cutoff),
    )
    .sort((a, b) => (a.last ?? '').localeCompare(b.last ?? '') || a.name.localeCompare(b.name));
  return {
    notSoldForDays: days,
    items: still.length,
    order: 'longest without a sale first',
    ...top(still, (row) => ({
      ...itemNames(row),
      stock: amountOf(row.quantity, row.unit),
      lastSold: row.last ?? 'never',
      ...(row.last !== null && { daysAgo: daysBetween(row.last, today) }),
    })),
    notes: [`Items that first came in less than ${String(days)} days ago are not listed.`],
  };
}
