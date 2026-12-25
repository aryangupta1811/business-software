// What was bought from whom, and what was unpaid on the day the supplier's bill was entered (`04`
// #8). It shows costs, so it needs that switch too (`09` #11). Dues today aren't recorded yet.
import {
  and,
  desc,
  eq,
  gte,
  lte,
  purchaseLines,
  purchases,
  sql,
  type Database,
  type SQL,
  type Transaction,
} from '@business-software/db';
import { businessDate } from '@business-software/shared';
import { z } from 'zod';
import {
  purchaseCancelled,
  purchasesVisibleTo,
  unpaidPaise,
} from '../../purchases/purchases-read.service.js';
import {
  amountOf,
  at,
  branchInput,
  inReadOnly,
  itemNames,
  may,
  money,
  nameInput,
  NOT_STARTED,
  periodInput,
  pick,
  pickBranch,
  readItems,
  readSuppliers,
  REFUSED,
  say,
  sumOf,
  top,
  untilToday,
  type ItemName,
} from './common.js';
import type { Lookup, LookupData } from './lookup.js';

const input = z
  .strictObject({
    period: periodInput("The days to look at, by the date on the supplier's bill"),
    by: z
      .enum(['supplier', 'item', 'bill'])
      .optional()
      .describe(
        'How to list what was bought: supplier (default, largest first), item (largest first) or bill (newest first)',
      ),
    supplier: nameInput('Only from this supplier').optional(),
    item: nameInput(
      'Only this item: lists each time it was bought, from whom and at what cost. Leave `by` out then.',
    ).optional(),
    branch: branchInput.optional(),
  })
  .superRefine(({ by, item }, context) => {
    if (by !== undefined && item !== undefined) {
      context.addIssue({ code: 'custom', path: ['by'], message: 'Leave out when item is given' });
    }
  });

const BY_BILL_DATE = "Dates are those on the suppliers' bills. Cancelled entries are not counted.";
const UNPAID =
  'Unpaid is as of the day the bill was entered: later payments to suppliers are not recorded yet.';

export function purchasesLookup(database: Database): Lookup<z.infer<typeof input>> {
  return {
    name: 'purchases',
    description:
      'What the shop bought from suppliers in a period: by supplier, by item or bill by bill, or every purchase of one item with its cost, and what was unpaid when each bill was entered. What the shop owes suppliers today is not recorded yet.',
    input,
    run(caller, { period, by, supplier, item, branch }, now) {
      if (!may(caller, 'purchases.enter', 'items.view_cost')) return Promise.resolve(REFUSED);
      return inReadOnly(database, caller, async (tx) => {
        const place = await pickBranch(tx, caller, branch);
        if ('answer' in place) return place.answer;
        const suppliers = await readSuppliers(tx);
        const from = supplier === undefined ? undefined : pick(suppliers, supplier);
        if (from !== undefined && 'answer' in from) return from.answer;
        const goods = await readItems(tx);
        const wanted = item === undefined ? undefined : pick(goods, item);
        if (wanted !== undefined && 'answer' in wanted) return wanted.answer;

        const about = [wanted?.one.name, from?.one.name].filter((name) => name !== undefined);
        const split = by ?? 'supplier';
        const where = {
          ...at(place.one),
          ...(wanted === undefined && { by: split }),
          ...(about.length > 0 && { name: about.join(', ') }),
        };
        const dates = untilToday(period, businessDate(now));
        if (dates === null) return say({ ...period, ...where }, NOT_STARTED);
        const scope = { ...dates, ...where };
        const counted = and(
          purchasesVisibleTo(caller),
          sql`not ${purchaseCancelled}`,
          gte(purchases.billDate, dates.from),
          lte(purchases.billDate, dates.to),
          place.one.id === 'all' ? undefined : eq(purchases.branchId, place.one.id),
          from === undefined ? undefined : eq(purchases.supplierId, from.one.id),
        );
        const names = new Map(suppliers.map((row) => [row.id, row.name]));
        if (wanted !== undefined) {
          return say(scope, await timesBought(tx, counted, wanted.one, names));
        }
        const rows = await tx
          .select({
            supplierId: purchases.supplierId,
            billNumber: purchases.billNumber,
            billDate: purchases.billDate,
            dueDate: purchases.dueDate,
            totalPaise: purchases.billTotalPaise,
            unpaidPaise,
          })
          .from(purchases)
          .where(counted)
          .orderBy(desc(purchases.billDate), desc(purchases.id));
        const list = {
          supplier: () => bySupplier(rows, names),
          item: () => byItem(tx, counted, goods),
          bill: () => ({
            order: 'newest first',
            ...top(rows, (row) => ({
              date: row.billDate,
              supplier: names.get(row.supplierId),
              billNumber: row.billNumber,
              total: money(row.totalPaise),
              unpaidWhenEntered: money(row.unpaidPaise),
              ...(row.dueDate !== null && { dueDate: row.dueDate }),
            })),
          }),
        }[split];
        return say(scope, {
          bought: money(sumOf(rows, (row) => row.totalPaise)),
          bills: rows.length,
          unpaidWhenEntered: money(sumOf(rows, (row) => row.unpaidPaise)),
          ...(await list()),
          notes: [BY_BILL_DATE, UNPAID],
        });
      });
    },
  };
}

function bySupplier(
  rows: readonly { supplierId: string; totalPaise: number; unpaidPaise: number }[],
  names: ReadonlyMap<string, string>,
): LookupData {
  const groups = [...names]
    .map(([id, name]) => ({ name, rows: rows.filter((row) => row.supplierId === id) }))
    .filter((group) => group.rows.length > 0)
    .map((group) => ({ ...group, paise: sumOf(group.rows, (row) => row.totalPaise) }))
    .sort((a, b) => b.paise - a.paise || a.name.localeCompare(b.name));
  return {
    order: 'largest first',
    ...top(groups, (group) => ({
      supplier: group.name,
      bought: money(group.paise),
      bills: group.rows.length,
      unpaidWhenEntered: money(sumOf(group.rows, (row) => row.unpaidPaise)),
    })),
  };
}

const linesOf = (tx: Transaction, where: SQL | undefined) =>
  tx
    .select({
      itemId: purchaseLines.itemId,
      supplierId: purchases.supplierId,
      billDate: purchases.billDate,
      /** Free goods too. */
      quantity: purchaseLines.stockQuantity,
      cost: purchaseLines.costPerStockUnitPaise,
      totalPaise: purchaseLines.totalPaise,
    })
    .from(purchaseLines)
    .innerJoin(purchases, eq(purchases.id, purchaseLines.purchaseId))
    .where(where)
    .orderBy(desc(purchases.billDate), desc(purchases.id), purchaseLines.lineNo);

async function byItem(
  tx: Transaction,
  where: SQL | undefined,
  goods: readonly ItemName[],
): Promise<LookupData> {
  const bought = new Map<string, { paise: number; quantity: number }>();
  for (const { itemId, totalPaise, quantity } of await linesOf(tx, where)) {
    const own = bought.get(itemId) ?? { paise: 0, quantity: 0 };
    bought.set(itemId, { paise: own.paise + totalPaise, quantity: own.quantity + quantity });
  }
  const rows = goods
    .flatMap((item) => {
      const own = bought.get(item.id);
      return own === undefined ? [] : [{ item, ...own }];
    })
    .sort((a, b) => b.paise - a.paise || a.item.name.localeCompare(b.item.name));
  return {
    order: 'largest first',
    ...top(rows, ({ item, paise, quantity }) => ({
      ...itemNames(item),
      quantity: amountOf(quantity, item.unit),
      bought: money(paise),
    })),
  };
}

/** Each time one item came in, newest first. */
async function timesBought(
  tx: Transaction,
  where: SQL | undefined,
  item: ItemName,
  names: ReadonlyMap<string, string>,
): Promise<LookupData> {
  const lines = await linesOf(tx, and(where, eq(purchaseLines.itemId, item.id)));
  const quantity = sumOf(lines, (line) => line.quantity);
  return {
    ...itemNames(item),
    quantity: amountOf(quantity, item.unit),
    bought: money(sumOf(lines, (line) => line.totalPaise)),
    order: 'newest first',
    ...top(lines, (line) => ({
      date: line.billDate,
      supplier: names.get(line.supplierId),
      quantity: amountOf(line.quantity, item.unit),
      costPerUnit: `${money(line.cost)} per ${item.unit}`,
      total: money(line.totalPaise),
    })),
    notes: [BY_BILL_DATE, 'Quantities include free goods; the cost per unit is spread over them.'],
  };
}
