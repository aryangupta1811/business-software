// `09` #3: what customers owe, how late it is and what was collected. Everything unpaid comes from
// `unpaidEntries`, as on the Udhaar page. A balance belongs to the whole business (ADR 0050).
import { eq, udhaarAccounts, type Database, type Transaction } from '@business-software/db';
import { businessDate, daysBetween, unpaidEntries } from '@business-software/shared';
import { z } from 'zod';
import { collectedByMode } from '../../dashboard/figures.js';
import type { Caller } from '../../http/session.js';
import { asLedgerEntry, owingLedgers, type OwingLedger } from '../../udhaar/owing.js';
import {
  at,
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
  type Dates,
} from './common.js';
import type { Lookup, LookupAnswer, LookupData } from './lookup.js';

const ONE_BALANCE = 'what a customer owes is one balance for all branches';
const NOTES = [`As of now, and ${ONE_BALANCE}.`];

const input = z
  .strictObject({
    kind: z
      .enum(['owing', 'overdue', 'collected'])
      .describe(
        'owing: who owes now, how much and since when. overdue: what is past its due date by at least `days` days. collected: udhaar money customers paid back in `period`.',
      ),
    customer: nameInput('Only this customer').optional(),
    days: z
      .int()
      .min(1)
      .max(3650)
      .optional()
      .describe('Only for overdue: at least this many days late (default 1)'),
    period: periodInput('Needed for collected, and only for it').optional(),
    branch: nameInput(
      'Only for collected: the branch that took the money. What a customer owes is one balance for all branches.',
    ).optional(),
  })
  .superRefine(({ kind, period, days, branch }, context) => {
    const wrong = (path: string, message: string) => {
      context.addIssue({ code: 'custom', path: [path], message });
    };
    if (kind !== 'overdue' && days !== undefined) wrong('days', `Leave out for ${kind}`);
    if (kind === 'collected') {
      if (period === undefined) wrong('period', 'Needed for collected');
      return;
    }
    if (period !== undefined) wrong('period', `Leave out for ${kind}: it is as of now`);
    if (branch !== undefined) wrong('branch', `Leave out for ${kind}: ${ONE_BALANCE}`);
  });

export function udhaarLookup(database: Database): Lookup<z.infer<typeof input>> {
  return {
    name: 'udhaar',
    description:
      'Udhaar (customer credit): who owes how much and since when, who is overdue and by how many days, and how much udhaar was collected in a period. For what bills put on credit in a period use sales by payment_mode.',
    input,
    run(caller, asked, now) {
      if (!may(caller, 'dashboard.udhaar')) return Promise.resolve(REFUSED);
      return inReadOnly(database, caller, async (tx) => {
        const who =
          asked.customer === undefined ? undefined : pick(await readCustomers(tx), asked.customer);
        if (who !== undefined && 'answer' in who) return who.answer;
        const customer = who?.one;
        const scope = {
          by: asked.kind,
          ...(customer !== undefined && { name: customer.name }),
        };
        if (asked.period !== undefined && asked.kind === 'collected') {
          return collected(tx, caller, asked.period, asked.branch, customer, now);
        }
        const today = businessDate(now);
        const ledgers = (await owingLedgers(tx)).filter(
          (row) => customer === undefined || row.id === customer.id,
        );
        if (asked.kind === 'overdue') {
          const days = asked.days ?? 1;
          return say({ ...scope, days }, overdue(ledgers, today, days));
        }
        const data = owing(ledgers, today);
        if (customer === undefined || ledgers.length > 0) return say(scope, data);
        // Below zero is an advance (`03` #6).
        const [account] = await tx
          .select({ balancePaise: udhaarAccounts.balancePaise })
          .from(udhaarAccounts)
          .where(eq(udhaarAccounts.customerId, customer.id));
        const advance = -(account?.balancePaise ?? 0);
        return say(scope, {
          customer: customer.name,
          owes: money(0),
          ...(advance > 0 && { advancePaidByCustomer: money(advance) }),
          notes: NOTES,
        });
      });
    },
  };
}

async function collected(
  tx: Transaction,
  caller: Caller,
  period: Dates,
  branch: string | undefined,
  customer: { id: string; name: string } | undefined,
  now: Date,
): Promise<LookupAnswer> {
  const place = await pickBranch(tx, caller, branch);
  if ('answer' in place) return place.answer;
  const where = {
    ...at(place.one),
    by: 'collected' as const,
    ...(customer !== undefined && { name: customer.name }),
  };
  const periods = periodsOf(period, undefined, now);
  if (periods === null) return say({ ...period, ...where }, NOT_STARTED);
  const modes = await collectedByMode(tx, periods.current, place.one.id, customer?.id);
  return say(
    { ...periods.scope, ...where },
    {
      collected: money(sumOf(modes, (row) => row.amountPaise)),
      payments: sumOf(modes, (row) => row.payments),
      byMode: modes.map((row) => ({ mode: row.mode, amount: money(row.amountPaise) })),
      notes: ['Payments that were reversed are not counted.'],
    },
  );
}

/** What each customer hasn't paid, with how many days it is past its due date (0: not late). */
function unpaidOf(ledger: OwingLedger, today: string) {
  return unpaidEntries(ledger.entries.map(asLedgerEntry), ledger.balancePaise).map(
    ({ entry, unpaidPaise }) => ({
      entry,
      unpaidPaise,
      daysLate: entry.dueDate === null ? 0 : Math.max(0, daysBetween(entry.dueDate, today)),
    }),
  );
}

function owing(ledgers: readonly OwingLedger[], today: string): LookupData {
  const rows = ledgers
    .map((ledger) => {
      const unpaid = unpaidOf(ledger, today);
      const late = unpaid.filter((part) => part.daysLate > 0);
      return {
        name: ledger.name,
        paise: ledger.balancePaise,
        oldest: unpaid[0]?.entry,
        latePaise: sumOf(late, (part) => part.unpaidPaise),
      };
    })
    .sort((a, b) => b.paise - a.paise || a.name.localeCompare(b.name));
  return {
    owedInAll: money(sumOf(rows, (row) => row.paise)),
    customersOwing: rows.length,
    overdueInAll: money(sumOf(rows, (row) => row.latePaise)),
    order: 'owes most first',
    ...top(rows, (row) => ({
      customer: row.name,
      owes: money(row.paise),
      // The old notebook's own dates aren't known (`03` #20).
      since:
        row.oldest?.kind === 'opening'
          ? 'before this app (opening balance)'
          : row.oldest?.businessDate,
      overdue: money(row.latePaise),
    })),
    notes: NOTES,
  };
}

function overdue(ledgers: readonly OwingLedger[], today: string, days: number): LookupData {
  const rows = ledgers
    .flatMap((ledger) => {
      const late = unpaidOf(ledger, today).filter((part) => part.daysLate >= days);
      if (late.length === 0) return [];
      return [
        {
          name: ledger.name,
          paise: sumOf(late, (part) => part.unpaidPaise),
          daysLate: Math.max(...late.map((part) => part.daysLate)),
          balancePaise: ledger.balancePaise,
        },
      ];
    })
    .sort((a, b) => b.paise - a.paise || a.name.localeCompare(b.name));
  return {
    lateByAtLeastDays: days,
    overdueInAll: money(sumOf(rows, (row) => row.paise)),
    customersOverdue: rows.length,
    order: 'largest overdue first',
    ...top(rows, (row) => ({
      customer: row.name,
      overdue: money(row.paise),
      oldestIsDaysLate: row.daysLate,
      owesInAll: money(row.balancePaise),
    })),
    notes: NOTES,
  };
}
