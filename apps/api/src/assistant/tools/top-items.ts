// `09` #1, #2, #6: items ranked, from the same bill lines the dashboard's best sellers and profit
// are added up from (08 #7).
import type { Database } from '@business-software/db';
import { grossProfit } from '@business-software/shared';
import { z } from 'zod';
import { soldLines, type SoldLine } from '../../dashboard/figures.js';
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
  percent,
  periodInput,
  periodsOf,
  pick,
  pickBranch,
  readCategories,
  readCustomers,
  readItems,
  REFUSED,
  say,
  share,
  sumOf,
  top,
  withNotes,
} from './common.js';
import type { Lookup } from './lookup.js';

const input = z
  .strictObject({
    period: periodInput('The days to add up'),
    by: z
      .enum(['sales', 'quantity', 'profit', 'margin'])
      .describe(
        'What to rank by: sales (money, the usual meaning of "sold most"), quantity, profit (money), or margin (profit as a part of the sale)',
      ),
    order: z
      .enum(['best', 'worst'])
      .optional()
      .describe('best (default) or worst first, among items that sold'),
    item: nameInput('Only this item: how much of it was sold').optional(),
    category: nameInput('Only items of this category').optional(),
    customer: nameInput('Only what this named customer bought').optional(),
    branch: branchInput.optional(),
  })
  .refine(({ item, category }) => item === undefined || category === undefined, {
    path: ['category'],
    error: 'Leave out when item is given',
  });

export function topItemsLookup(database: Database): Lookup<z.infer<typeof input>> {
  return {
    name: 'top_items',
    description:
      'Items ranked by sales, quantity, profit or margin in a period, best or worst first, for the shop, one item, one category or one customer. Goods returned are taken off. Items that did not sell at all are in stock (not_sold), not here.',
    input,
    run(caller, { period, by, order = 'best', item: wanted, category, customer, branch }, now) {
      // One item's profit gives away its cost, and one customer's buying is in their records: each
      // needs what the app's own pages need for it (`09` #10, #11).
      const allowed =
        may(caller, 'dashboard.sales', 'items.view') &&
        (by === 'sales' ||
          by === 'quantity' ||
          may(caller, 'dashboard.profit', 'items.view_cost')) &&
        (customer === undefined || may(caller, 'customers.view'));
      if (!allowed) return Promise.resolve(REFUSED);
      return inReadOnly(database, caller, async (tx) => {
        const place = await pickBranch(tx, caller, branch);
        if ('answer' in place) return place.answer;
        const goods = await readItems(tx);
        const only = wanted === undefined ? undefined : pick(goods, wanted);
        if (only !== undefined && 'answer' in only) return only.answer;
        const group = category === undefined ? undefined : pick(await readCategories(tx), category);
        if (group !== undefined && 'answer' in group) return group.answer;
        const buyer = customer === undefined ? undefined : pick(await readCustomers(tx), customer);
        if (buyer !== undefined && 'answer' in buyer) return buyer.answer;
        const about = [only?.one.name, buyer?.one.name, group?.one.name].filter(
          (name) => name !== undefined,
        );
        const where = {
          ...at(place.one),
          by,
          ...(about.length > 0 && { name: about.join(', ') }),
        };
        const periods = periodsOf(period, undefined, now);
        if (periods === null) return say({ ...period, ...where }, NOT_STARTED);

        const lines = await soldLines(tx, periods.current, place.one.id);
        const byItem = new Map<string, SoldLine[]>();
        for (const line of lines) {
          if (buyer !== undefined && line.customerId !== buyer.one.id) continue;
          const own = byItem.get(line.itemId);
          if (own === undefined) byItem.set(line.itemId, [line]);
          else own.push(line);
        }
        const sold = goods
          .filter((item) => only === undefined || item.id === only.one.id)
          .filter((item) => group === undefined || item.categoryId === group.one.id)
          .flatMap((item) => {
            const own = byItem.get(item.id);
            if (own === undefined) return [];
            return [
              {
                item,
                paise: sumOf(own, (line) => line.totalPaise),
                quantity: sumOf(own, (line) => line.stockQuantity ?? 0),
                profit: grossProfit(own),
              },
            ];
          });
        // An item that came back whole isn't a seller (as on the dashboard); one whose cost isn't
        // known has no profit to rank.
        const value = {
          sales: (row: (typeof sold)[number]) => (row.paise > 0 ? row.paise : null),
          quantity: (row: (typeof sold)[number]) => (row.quantity > 0 ? row.quantity : null),
          profit: (row: (typeof sold)[number]) =>
            row.profit.salesPaise > 0 ? row.profit.profitPaise : null,
          margin: (row: (typeof sold)[number]) =>
            row.profit.salesPaise > 0 ? row.profit.profitPaise / row.profit.salesPaise : null,
        }[by];
        const direction = order === 'best' ? -1 : 1;
        const ranked = sold
          .flatMap((row) => {
            const rank = value(row);
            return rank === null ? [] : [{ ...row, rank }];
          })
          .sort(
            (a, b) =>
              direction * (a.rank - b.rank) ||
              b.paise - a.paise ||
              a.item.name.localeCompare(b.item.name),
          );
        const costly = by === 'profit' || by === 'margin';
        const uncosted = costly ? sumOf(sold, (row) => row.profit.uncostedSalesPaise) : 0;
        const notes = [...periods.notes];
        if (by === 'quantity') notes.push("Each quantity is in the item's own unit.");
        if (uncosted !== 0) {
          notes.push(
            `Sales of ${money(uncosted)} are not counted in the profit, because their cost is not known.`,
          );
        }
        return say(
          { ...periods.scope, ...where },
          {
            ...(group !== undefined && {
              netSalesOfCategory: money(sumOf(sold, (row) => row.paise)),
            }),
            order: `${order} first`,
            ...top(ranked, ({ item, paise, quantity, profit }) => ({
              ...itemNames(item),
              netSales: money(paise),
              ...(item.kind === 'goods' && { quantity: amountOf(quantity, item.unit) }),
              ...(costly && {
                grossProfit: money(profit.profitPaise),
                margin: percent(share(profit.profitPaise, profit.salesPaise)),
              }),
            })),
            ...withNotes(notes),
          },
        );
      });
    },
  };
}
