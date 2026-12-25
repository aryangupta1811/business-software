// `09` #2: named customers. A bill without a customer's name is nobody's, and the answer says so.
import { and, bills, isNotNull, sql, type Database, type Transaction } from '@business-software/db';
import { addDays, businessDate, daysBetween } from '@business-software/shared';
import { z } from 'zod';
import { billsWhere, NO_SALES, salesBy, type Sales, type Span } from '../../dashboard/figures.js';
import {
  at,
  branchInput,
  EVER,
  inReadOnly,
  may,
  money,
  nameInput,
  NOT_STARTED,
  periodInput,
  periodsOf,
  pick,
  pickBranch,
  readCustomers,
  REFUSED,
  say,
  sumOf,
  top,
  withNotes,
} from './common.js';
import type { Lookup } from './lookup.js';

const DEFAULT_DAYS = 30;

const input = z
  .strictObject({
    kind: z
      .enum(['by_sales', 'by_bills', 'not_come', 'new_and_repeat'])
      .describe(
        'by_sales: who bought the most. by_bills: who came most often. not_come: who used to buy but has no bill for `days` days. new_and_repeat: how many bought for the first time ever, and how many had bought before.',
      ),
    period: periodInput('The days to look at. Needed for every kind except not_come.').optional(),
    days: z
      .int()
      .min(1)
      .max(3650)
      .optional()
      .describe(`Only for not_come: at least this many days (default ${String(DEFAULT_DAYS)})`),
    customer: nameInput(
      'Only this customer: what they bought in the period, or with not_come when they last came',
    ).optional(),
    branch: branchInput.optional(),
  })
  .superRefine(({ kind, period, days, customer }, context) => {
    const wrong = (path: string, message: string) => {
      context.addIssue({ code: 'custom', path: [path], message });
    };
    if (kind === 'new_and_repeat' && customer !== undefined) {
      wrong('customer', 'Leave out for new_and_repeat');
    }
    if (kind === 'not_come') {
      if (period !== undefined)
        wrong('period', 'Leave out for not_come: it counts back from today');
      return;
    }
    if (period === undefined) wrong('period', `Needed for ${kind}`);
    if (days !== undefined) wrong('days', `Leave out for ${kind}`);
  });

const NAMED_ONLY = 'Only named customers count; bills without a customer name are left out.';

export function customersLookup(database: Database): Lookup<z.infer<typeof input>> {
  return {
    name: 'customers',
    description:
      'The shop\'s named customers: the top ones by sales or by number of bills in a period, who has not come for some days, and new against repeat customers. For what one customer buys use top_items with "customer"; for what customers owe use udhaar.',
    input,
    run(caller, { kind, period, days = DEFAULT_DAYS, customer, branch }, now) {
      if (!may(caller, 'dashboard.sales', 'customers.view')) return Promise.resolve(REFUSED);
      return inReadOnly(database, caller, async (tx) => {
        const place = await pickBranch(tx, caller, branch);
        if ('answer' in place) return place.answer;
        const today = businessDate(now);
        const only = customer === undefined ? undefined : pick(await readCustomers(tx), customer);
        if (only !== undefined && 'answer' in only) return only.answer;
        const where = {
          ...at(place.one),
          by: kind,
          ...(only !== undefined && { name: only.one.name }),
        };
        if (kind === 'not_come' || period === undefined) {
          if (only !== undefined) {
            return say(where, await lastCame(tx, place.one.id, today, only.one));
          }
          return say({ ...where, days }, await notCome(tx, place.one.id, today, days));
        }
        const periods = periodsOf(period, undefined, now);
        if (periods === null) return say({ ...period, ...where }, NOT_STARTED);
        const { current, notes } = periods;
        const sold = await salesByCustomer(tx, current, place.one.id);
        if (only !== undefined) {
          const sales = sold.get(only.one.id) ?? NO_SALES;
          return say(
            { ...periods.scope, ...where },
            {
              customer: only.one.name,
              netSales: money(sales.inclusive),
              bills: sales.bills,
              ...withNotes(notes),
            },
          );
        }
        const unnamed = sold.get('') ?? NO_SALES;
        sold.delete('');
        const names = new Map((await readCustomers(tx)).map((row) => [row.id, row.name]));
        const buyers = [...sold]
          .filter(([, sales]) => sales.bills > 0)
          .map(([id, sales]) => ({ id, name: names.get(id) ?? '', ...sales }));
        const summary = {
          customersWhoBought: buyers.length,
          billsWithoutAName: { bills: unnamed.bills, netSales: money(unnamed.inclusive) },
          notes: [NAMED_ONLY, ...notes],
        };
        const scope = { ...periods.scope, ...where };
        if (kind === 'new_and_repeat') {
          const visits = await visitsOf(tx, { from: EVER, to: current.to }, place.one.id);
          const isNew = ({ id }: { id: string }) => (visits.get(id)?.first ?? '') >= current.from;
          const group = (rows: typeof buyers) => ({
            customers: rows.length,
            netSales: money(sumOf(rows, (row) => row.inclusive)),
            bills: sumOf(rows, (row) => row.bills),
          });
          return say(scope, {
            newCustomers: group(buyers.filter(isNew)),
            repeatCustomers: group(buyers.filter((row) => !isNew(row))),
            ...summary,
            notes: [
              ...summary.notes,
              ...(place.one.name === null ? [] : ['New means their first bill at this branch.']),
            ],
          });
        }
        const ranked = buyers.sort(
          (a, b) =>
            (kind === 'by_bills' ? b.bills - a.bills : 0) ||
            b.inclusive - a.inclusive ||
            a.name.localeCompare(b.name),
        );
        return say(scope, {
          order: kind === 'by_bills' ? 'most bills first' : 'highest sales first',
          ...top(ranked, (row) => ({
            customer: row.name,
            netSales: money(row.inclusive),
            bills: row.bills,
          })),
          ...summary,
        });
      });
    },
  };
}

/** Sales by customer id; '' for the bills with no customer. */
function salesByCustomer(tx: Transaction, span: Span, branch: string): Promise<Map<string, Sales>> {
  const key = sql`coalesce(${bills.customerId}::text, '')`;
  return salesBy(tx, span, branch, { bill: key, creditNote: key });
}

/** Each named customer's first and last bill in a span. */
async function visitsOf(tx: Transaction, span: Span, branch: string) {
  const rows = await tx
    .select({
      id: sql<string>`${bills.customerId}::text`,
      first: sql<string>`min(${bills.businessDate})::text`,
      last: sql<string>`max(${bills.businessDate})::text`,
    })
    .from(bills)
    .where(and(billsWhere(span, branch), isNotNull(bills.customerId)))
    .groupBy(bills.customerId);
  return new Map(rows.map((row) => [row.id, row]));
}

async function lastCame(
  tx: Transaction,
  branch: string,
  today: string,
  { id, name }: { id: string; name: string },
) {
  const last = (await visitsOf(tx, { from: EVER, to: today }, branch)).get(id)?.last;
  if (last === undefined) return { customer: name, notes: ['No bill in this name yet.'] };
  return { customer: name, lastBill: last, daysAgo: daysBetween(last, today) };
}

/** Whoever bought the most in all comes first: they are the ones worth calling back. */
async function notCome(tx: Transaction, branch: string, today: string, days: number) {
  const ever = { from: EVER, to: today };
  const visits = await visitsOf(tx, ever, branch);
  const sold = await salesByCustomer(tx, ever, branch);
  const away = (await readCustomers(tx))
    .filter((row) => !row.archived)
    .flatMap(({ id, name }) => {
      const last = visits.get(id)?.last;
      if (last === undefined || last > addDays(today, -days)) return [];
      return [{ name, last, paise: sold.get(id)?.inclusive ?? 0 }];
    })
    .sort((a, b) => b.paise - a.paise || a.name.localeCompare(b.name));
  return {
    customers: away.length,
    order: 'bought most in all first',
    ...top(away, (row) => ({
      customer: row.name,
      lastBill: row.last,
      daysAgo: daysBetween(row.last, today),
      boughtInAll: money(row.paise),
    })),
    notes: [NAMED_ONLY, 'Customers who never had a bill are not listed.'],
  };
}
