// `09` #6: gross profit as the dashboard has it (08 #7, #8).
import type { Database } from '@business-software/db';
import type { Profit } from '@business-software/shared';
import { z } from 'zod';
import { profitIn } from '../../dashboard/figures.js';
import {
  at,
  branchInput,
  change,
  inReadOnly,
  may,
  money,
  NOT_STARTED,
  percent,
  periodInput,
  periodsOf,
  pickBranch,
  REFUSED,
  say,
  share,
  withNotes,
} from './common.js';
import type { Lookup, LookupData } from './lookup.js';

const input = z.strictObject({
  period: periodInput('The days to add up'),
  compare_with: periodInput(
    'Earlier days to compare with. The change is worked out for you.',
  ).optional(),
  branch: branchInput.optional(),
});

const figures = (profit: Profit) => ({
  grossProfit: money(profit.profitPaise),
  salesCounted: money(profit.salesPaise),
  costOfThoseSales: money(profit.costPaise),
  margin:
    profit.salesPaise > 0 ? percent(share(profit.profitPaise, profit.salesPaise)) : 'no sales',
});

export function profitLookup(database: Database): Lookup<z.infer<typeof input>> {
  return {
    name: 'profit',
    description:
      'Gross profit of the whole shop or one branch for a period: sales without GST less the cost of the goods sold, with the margin, and how it changed against an earlier period. For the profit of single items use top_items.',
    input,
    run(caller, { period, compare_with: compare, branch }, now) {
      if (!may(caller, 'dashboard.profit')) return Promise.resolve(REFUSED);
      return inReadOnly(database, caller, async (tx) => {
        const place = await pickBranch(tx, caller, branch);
        if ('answer' in place) return place.answer;
        const periods = periodsOf(period, compare, now);
        if (periods === null) return say({ ...period, ...at(place.one) }, NOT_STARTED);
        const current = await profitIn(tx, periods.current, place.one.id);
        const data: LookupData = figures(current);
        const notes = [
          ...periods.notes,
          'Rent, salaries and other expenses are not taken off: this is gross profit.',
        ];
        if (current.uncostedSalesPaise !== 0) {
          notes.push(
            `Sales of ${money(current.uncostedSalesPaise)} are not counted, because their cost is not known.`,
          );
        }
        if (periods.previous !== null) {
          const earlier = await profitIn(tx, periods.previous, place.one.id);
          data.earlierPeriod = figures(earlier);
          data.changeInGrossProfit = change(current.profitPaise, earlier.profitPaise);
          data.differenceInGrossProfit = money(current.profitPaise - earlier.profitPaise);
          if (earlier.uncostedSalesPaise !== 0) {
            notes.push(
              `In the earlier period, sales of ${money(earlier.uncostedSalesPaise)} are not counted.`,
            );
          }
        }
        return say({ ...periods.scope, ...at(place.one) }, { ...data, ...withNotes(notes) });
      });
    },
  };
}
