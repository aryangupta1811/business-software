// `09` #6: who cancelled, took back, repriced or wrote off, and when. The owner's alone: it is how
// they check on their staff.
import {
  and,
  billCancellations,
  bills,
  creditNotes,
  desc,
  entryLog,
  eq,
  gte,
  items,
  lt,
  sql,
  stockMovements,
  type Database,
  type SQL,
  type Transaction,
} from '@business-software/db';
import { addDays, businessDate, type ItemView } from '@business-software/shared';
import { z } from 'zod';
import {
  amountOf,
  at,
  branchInput,
  inReadOnly,
  istTime,
  itemNames,
  money,
  NOT_STARTED,
  periodInput,
  pickBranch,
  readPeople,
  REFUSED,
  say,
  sumOf,
  top,
  untilToday,
  type Dates,
} from './common.js';
import type { Lookup, LookupData } from './lookup.js';

const KINDS = ['cancelled_bills', 'returns', 'price_changes', 'stock_write_offs'] as const;
type Kind = (typeof KINDS)[number];

const input = z
  .strictObject({
    kind: z
      .enum(KINDS)
      .describe(
        'cancelled_bills: bills cancelled. returns: goods taken back. price_changes: selling, wholesale, MRP or pack prices edited. stock_write_offs: stock taken off by hand, such as damaged, expired, stolen or a count that was short.',
      ),
    period: periodInput('The days it was done on'),
    branch: branchInput.optional(),
  })
  .superRefine(({ kind, branch }, context) => {
    if (kind === 'price_changes' && branch !== undefined) {
      const message = 'Prices are the same at every branch: leave branch out';
      context.addIssue({ code: 'custom', path: ['branch'], message });
    }
  });

/** One thing somebody did, before it is written out. */
interface Deed {
  who: string;
  date: string;
  at: Date;
  /** 0 for a price, or stock whose cost isn't known. */
  paise: number;
  what: LookupData;
}

/** What each kind's money is. */
const WORTH: Partial<Record<Kind, string>> = {
  cancelled_bills: 'billsWorth',
  returns: 'refunded',
  stock_write_offs: 'costOfStock',
};

export function activityLookup(database: Database): Lookup<z.infer<typeof input>> {
  return {
    name: 'activity',
    description:
      'Who did what and when, for the owner to check: bills cancelled, goods returned, item prices changed and stock written off in a period, newest first, with a count for each person.',
    input,
    run(caller, { kind, period, branch }, now) {
      if (caller.role !== 'owner') return Promise.resolve(REFUSED);
      return inReadOnly(database, caller, async (tx) => {
        const place = await pickBranch(tx, caller, branch);
        if ('answer' in place) return place.answer;
        const where = { ...at(place.one), by: kind };
        const dates = untilToday(period, businessDate(now));
        if (dates === null) return say({ ...period, ...where }, NOT_STARTED);
        const people = await readPeople(tx);
        const nameOf = (id: string) => people.get(id) ?? 'the app';
        const deeds = await READ[kind](tx, dates, place.one.id, nameOf);
        const label = WORTH[kind];
        const totals = (some: readonly Deed[]) => ({
          count: some.length,
          ...(label !== undefined && { [label]: money(sumOf(some, (deed) => deed.paise)) }),
        });
        const byPerson = [...new Set(deeds.map((deed) => deed.who))]
          .map((id) => ({ id, own: deeds.filter((deed) => deed.who === id) }))
          .sort((a, b) => b.own.length - a.own.length);
        return say(
          { ...dates, ...where },
          {
            ...totals(deeds),
            byPerson: top(byPerson, ({ id, own }) => ({ person: nameOf(id), ...totals(own) })).rows,
            order: 'newest first',
            ...top(deeds, (deed) => ({
              date: deed.date,
              time: istTime(deed.at),
              who: nameOf(deed.who),
              ...deed.what,
            })),
          },
        );
      });
    },
  };
}

/** Done on these days, at this branch. */
function doneIn(
  table: typeof billCancellations | typeof creditNotes | typeof stockMovements,
  { from, to }: Dates,
  branch: string,
): SQL {
  const here = branch === 'all' ? sql`` : sql` and ${table.branchId} = ${branch}`;
  return sql`${table.businessDate} between ${from} and ${to}${here}`;
}

const READ: Record<
  Kind,
  (tx: Transaction, dates: Dates, branch: string, nameOf: (id: string) => string) => Promise<Deed[]>
> = {
  async cancelled_bills(tx, dates, branch, nameOf) {
    const rows = await tx
      .select({
        who: billCancellations.createdBy,
        date: billCancellations.businessDate,
        at: billCancellations.createdAt,
        reason: billCancellations.reason,
        bill: bills.number,
        paise: bills.grandTotalPaise,
        madeBy: bills.createdBy,
      })
      .from(billCancellations)
      .innerJoin(bills, eq(bills.id, billCancellations.billId))
      .where(doneIn(billCancellations, dates, branch))
      .orderBy(desc(billCancellations.createdAt), desc(billCancellations.id));
    return rows.map(({ bill, reason, madeBy, ...row }) => ({
      ...row,
      what: { bill, amount: money(row.paise), reason, billMadeBy: nameOf(madeBy) },
    }));
  },

  async returns(tx, dates, branch) {
    const rows = await tx
      .select({
        who: creditNotes.createdBy,
        date: creditNotes.businessDate,
        at: creditNotes.createdAt,
        number: creditNotes.number,
        bill: bills.number,
        paise: creditNotes.refundPaise,
        reason: creditNotes.reason,
        note: creditNotes.note,
      })
      .from(creditNotes)
      .innerJoin(bills, eq(bills.id, creditNotes.billId))
      .where(doneIn(creditNotes, dates, branch))
      .orderBy(desc(creditNotes.createdAt), desc(creditNotes.id));
    return rows.map(({ number, bill, reason, note, ...row }) => ({
      ...row,
      what: {
        creditNote: number,
        ofBill: bill,
        refund: money(row.paise),
        ...written(reason, note),
      },
    }));
  },

  // From the entry log: an item keeps only its latest price.
  async price_changes(tx, { from, to }) {
    const midnight = (date: string) => new Date(`${date}T00:00:00+05:30`);
    const rows = await tx
      .select({
        who: sql<string>`coalesce(${entryLog.actorId}::text, '')`,
        at: entryLog.createdAt,
        before: entryLog.before,
        after: entryLog.after,
        name: items.name,
        hindiName: items.hindiName,
      })
      .from(entryLog)
      .innerJoin(items, eq(items.id, entryLog.entityId))
      .where(
        and(
          eq(entryLog.action, 'item.updated'),
          gte(entryLog.createdAt, midnight(from)),
          lt(entryLog.createdAt, midnight(addDays(to, 1))),
        ),
      )
      .orderBy(desc(entryLog.createdAt), desc(entryLog.id));
    return rows.flatMap(({ who, at: when, before, after, ...item }) => {
      const changes = priceChanges(before as LoggedPrices, after as LoggedPrices);
      if (changes.length === 0) return [];
      const what = { ...itemNames(item), changes };
      return [{ who, date: businessDate(when), at: when, paise: 0, what }];
    });
  },

  async stock_write_offs(tx, dates, branch) {
    const rows = await tx
      .select({
        who: stockMovements.actorId,
        date: stockMovements.businessDate,
        at: stockMovements.createdAt,
        quantity: stockMovements.quantity,
        value: stockMovements.value,
        reason: stockMovements.reason,
        note: stockMovements.note,
        name: items.name,
        hindiName: items.hindiName,
        unit: items.stockUnit,
      })
      .from(stockMovements)
      .innerJoin(items, eq(items.id, stockMovements.itemId))
      .where(
        and(
          eq(stockMovements.kind, 'adjustment'),
          lt(stockMovements.quantity, 0),
          doneIn(stockMovements, dates, branch),
        ),
      )
      .orderBy(desc(stockMovements.createdAt), desc(stockMovements.id));
    return rows.map(({ who, date, at: when, quantity, value, reason, note, unit, ...item }) => ({
      who,
      date,
      at: when,
      paise: -(value ?? 0),
      what: {
        ...itemNames(item),
        quantity: amountOf(-quantity, unit),
        cost: value === null ? 'not known' : money(-value),
        ...written(reason ?? '', note),
      },
    }));
  },
};

/** "own_use" is "own use"; what somebody typed stays as they typed it. */
const written = (reason: string, note: string | null) => ({
  reason: reason.replaceAll('_', ' '),
  ...(note !== null && { note }),
});

type LoggedPrices = Partial<
  Pick<ItemView, 'sellingPrice' | 'wholesalePrice' | 'mrp' | 'packs'>
> | null;

const PRICES = [
  ['sellingPrice', 'selling price'],
  ['wholesalePrice', 'wholesale price'],
  ['mrp', 'MRP'],
] as const;

/** The log holds only what a save changed, so a price is there when it is a new one. */
function priceChanges(before: LoggedPrices, after: LoggedPrices): LookupData[] {
  if (before === null || after === null) return [];
  const own = PRICES.flatMap(([field, label]) => changed(label, before[field], after[field]));
  const packs = (after.packs ?? []).flatMap((pack) => {
    const old = before.packs?.find((candidate) => candidate.id === pack.id);
    if (old === undefined) return [];
    const unit = pack.unitName ?? pack.unitCode ?? 'pack';
    return [
      ...changed(`${unit} price`, old.sellingPrice, pack.sellingPrice),
      ...changed(`${unit} MRP`, old.mrp, pack.mrp),
    ];
  });
  return [...own, ...packs];
}

type Price = number | null | undefined;

function changed(price: string, from: Price, to: Price): LookupData[] {
  const write = (paise: Price) => (paise == null ? 'none' : money(paise));
  return (from ?? null) === (to ?? null) ? [] : [{ price, from: write(from), to: write(to) }];
}
