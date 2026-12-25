// `09` #1, #4: net sales as the dashboard has them (08 #6), split the ways people ask about.
import {
  bills,
  branches,
  creditNotes,
  sql,
  type Database,
  type Transaction,
} from '@business-software/db';
import { addDays, weekdayOf } from '@business-software/shared';
import { z } from 'zod';
import {
  billsWhere,
  NO_SALES,
  refundsByMode,
  salesBy,
  salesByBranch,
  salesByMode,
  salesIn,
  type Sales,
  type Span,
} from '../../dashboard/figures.js';
import {
  at,
  average,
  branchInput,
  change,
  EVER,
  inReadOnly,
  lengthOf,
  may,
  money,
  NOT_STARTED,
  periodInput,
  periodsOf,
  pickBranch,
  readPeople,
  REFUSED,
  say,
  sumOf,
  top,
  WEEKDAYS,
  withNotes,
  type Periods,
} from './common.js';
import type { Lookup, LookupData } from './lookup.js';

const SPLITS = ['day', 'weekday', 'hour', 'branch', 'payment_mode', 'person'] as const;

const input = z.strictObject({
  period: periodInput('The days to add up'),
  compare_with: periodInput(
    'Earlier days to compare the totals with. The change is worked out for you.',
  ).optional(),
  by: z
    .enum(SPLITS)
    .optional()
    .describe(
      'Split the period: day (best and lowest day), weekday (average for each Monday, Tuesday and so on), hour (busy hours), branch, payment_mode (what bills were paid with), person (who made the bills). Leave out for totals only.',
    ),
  branch: branchInput.optional(),
});

/** What the bills came to before returns: an old bill's return must not pull the average down. */
const billed = (sales: Sales) => sales.inclusive + sales.returned;

const totals = (sales: Sales) => ({
  netSales: money(sales.inclusive),
  netSalesWithoutGst: money(sales.exclusive),
  bills: sales.bills,
  averageBill: money(average(billed(sales), sales.bills)),
  goodsReturned: money(sales.returned),
});

export function salesLookup(database: Database): Lookup<z.infer<typeof input>> {
  return {
    name: 'sales',
    description:
      'Net sales (bills less goods returned, GST included), number of bills and average bill for a period, and how they changed against an earlier period. Can split by day, weekday, hour, branch, payment mode or the person who made the bills. Use top_items for items, customers for customers and profit for profit.',
    input,
    run(caller, { period, compare_with: compare, by, branch }, now) {
      if (!may(caller, 'dashboard.sales')) return Promise.resolve(REFUSED);
      return inReadOnly(database, caller, async (tx) => {
        const place = await pickBranch(tx, caller, branch);
        if ('answer' in place) return place.answer;
        const where = { ...at(place.one), ...(by !== undefined && { by }) };
        const periods = periodsOf(period, compare, now);
        if (periods === null) return say({ ...period, ...where }, NOT_STARTED);
        const current = await salesIn(tx, periods.current, place.one.id);
        const data: LookupData = totals(current);
        if (periods.previous !== null) {
          const earlier = await salesIn(tx, periods.previous, place.one.id);
          data.earlierPeriod = totals(earlier);
          data.changeInNetSales = change(current.inclusive, earlier.inclusive);
          data.differenceInNetSales = money(current.inclusive - earlier.inclusive);
          data.changeInBills = change(current.bills, earlier.bills);
        }
        const notes = [...periods.notes];
        if (by !== undefined) {
          data.split = await SPLIT[by](tx, periods, place.one.id, notes);
        }
        return say({ ...periods.scope, ...where }, { ...data, ...withNotes(notes) });
      });
    },
  };
}

type Split = (
  tx: Transaction,
  periods: Periods,
  branch: string,
  notes: string[],
) => Promise<LookupData>;

const SPLIT: Record<(typeof SPLITS)[number], Split> = {
  async day(tx, { current }, branch) {
    const sold = await salesByDay(tx, current, branch);
    const write = ([date, sales]: [string, Sales]) => ({
      date,
      weekday: WEEKDAYS[weekdayOf(date)],
      netSales: money(sales.inclusive),
      bills: sales.bills,
    });
    const dates = datesOf(current);
    const withBills = [...sold].filter(([, sales]) => sales.bills > 0).sort(bestFirst);
    const [best, lowest] = [withBills[0], withBills.at(-1)];
    const all = dates.map((date): [string, Sales] => [date, sold.get(date) ?? NO_SALES]);
    const short = top(all, write);
    return {
      ...(best !== undefined && { bestDay: write(best) }),
      ...(lowest !== undefined && { lowestDayWithBills: write(lowest) }),
      daysWithoutBills: dates.length - withBills.length,
      // A long period would lose its last days, so it shows the best ones instead.
      ...('moreRows' in short
        ? { order: 'best day first', ...top(all.toSorted(bestFirst), write) }
        : { order: 'by date', ...short }),
    };
  },

  // A period can hold five Saturdays and four Sundays, so the average says which day is best.
  async weekday(tx, { current }, branch, notes) {
    const [first] = await tx
      .select({ date: sql<string | null>`min(${bills.businessDate})::text` })
      .from(bills)
      .where(billsWhere({ from: EVER, to: current.to }, branch));
    if (first === undefined || first.date === null) return { rows: [] };
    const start = first.date > current.from ? first.date : current.from;
    if (start !== current.from) {
      notes.push(`Averages count the days from ${start}, the day of the first bill.`);
    }
    const sold = await salesByDay(tx, current, branch);
    const dates = datesOf({ from: start, to: current.to });
    const rows = WEEKDAYS.map((weekday, index) => {
      const own = dates.filter((date) => weekdayOf(date) === index);
      const sales = own.map((date) => sold.get(date) ?? NO_SALES);
      return {
        weekday,
        days: own.length,
        paise: sumOf(sales, (one) => one.inclusive),
        bills: sumOf(sales, (one) => one.bills),
      };
    })
      .filter((row) => row.days > 0)
      .sort((a, b) => b.paise / b.days - a.paise / a.days);
    return {
      order: 'best average first',
      rows: rows.map(({ paise, ...row }) => ({
        ...row,
        averageNetSalesPerDay: money(average(paise, row.days)),
        netSales: money(paise),
      })),
    };
  },

  async hour(tx, { current }, branch) {
    const hourOf = (created: typeof bills.createdAt | typeof creditNotes.createdAt) =>
      sql`to_char(${created} at time zone 'Asia/Kolkata', 'HH24')`;
    const sold = await salesBy(tx, current, branch, {
      bill: hourOf(bills.createdAt),
      creditNote: hourOf(creditNotes.createdAt),
    });
    return {
      order: 'best hour first',
      ...top([...sold].sort(bestFirst), ([hour, sales]) => ({
        time: `${hour}:00 to ${String(Number(hour) + 1).padStart(2, '0')}:00`,
        netSales: money(sales.inclusive),
        bills: sales.bills,
      })),
    };
  },

  async branch(tx, periods, branch) {
    const rows = await tx
      .select({ id: branches.id, name: branches.name, archivedAt: branches.archivedAt })
      .from(branches);
    // As the dashboard: an archived branch only where it sold something.
    const names = new Map(rows.map((row) => [row.id, row.name]));
    const live = rows
      .filter((row) => row.archivedAt === null && (branch === 'all' || row.id === branch))
      .map((row) => row.id);
    return compared(periods, live, 'branch', names, (span) => salesByBranch(tx, span, branch));
  },

  async payment_mode(tx, { current }, branch, notes) {
    const paid = await salesByMode(tx, current, branch);
    const refunded = await refundsByMode(tx, current, branch);
    const modes = [...new Set([...paid, ...refunded].map((row) => row.mode))];
    const paise = (rows: typeof paid, mode: string) =>
      rows.find((row) => row.mode === mode)?.amountPaise ?? 0;
    notes.push(
      'Udhaar here is what bills put on credit, and advance is money customers had paid before. Udhaar money collected later is in the udhaar lookup.',
    );
    return {
      rows: modes
        .sort((a, b) => paise(paid, b) - paise(paid, a))
        .map((mode) => ({
          mode,
          billsPaid: money(paise(paid, mode)),
          refunded: money(paise(refunded, mode)),
        })),
    };
  },

  // A return comes off whoever made the bill, whoever took the goods back (08 #10).
  async person(tx, periods, branch) {
    const names = await readPeople(tx);
    const key = sql`${bills.createdBy}::text`;
    return compared(periods, [], 'person', names, (span) =>
      salesBy(tx, span, branch, { bill: key, creditNote: key }),
    );
  },
};

const bestFirst = ([a, one]: [string, Sales], [b, other]: [string, Sales]) =>
  other.inclusive - one.inclusive || other.bills - one.bills || a.localeCompare(b);

function salesByDay(tx: Transaction, span: Span, branch: string): Promise<Map<string, Sales>> {
  return salesBy(tx, span, branch, {
    bill: sql`${bills.businessDate}::text`,
    creditNote: sql`${creditNotes.businessDate}::text`,
  });
}

const datesOf = (span: Span) =>
  Array.from({ length: lengthOf(span) }, (_, index) => addDays(span.from, index));

/** One row for each branch or person, best first, next to its own earlier figure. */
async function compared(
  { current, previous }: Periods,
  always: readonly string[],
  label: 'branch' | 'person',
  names: ReadonlyMap<string, string>,
  read: (span: Span) => Promise<Map<string, Sales>>,
): Promise<LookupData> {
  const now = await read(current);
  const before = previous === null ? null : await read(previous);
  const ids = [...new Set([...always, ...now.keys(), ...(before?.keys() ?? [])])];
  const rows = ids
    .map((id): [string, Sales, Sales | null] => [
      names.get(id) ?? '',
      now.get(id) ?? NO_SALES,
      before === null ? null : (before.get(id) ?? NO_SALES),
    ])
    .sort(([a, one], [b, other]) => bestFirst([a, one], [b, other]));
  return {
    order: 'best first',
    ...top(rows, ([name, sales, earlier]) => ({
      [label]: name,
      netSales: money(sales.inclusive),
      bills: sales.bills,
      averageBill: money(average(billed(sales), sales.bills)),
      ...(earlier !== null && {
        earlierNetSales: money(earlier.inclusive),
        change: change(sales.inclusive, earlier.inclusive),
      }),
    })),
  };
}
