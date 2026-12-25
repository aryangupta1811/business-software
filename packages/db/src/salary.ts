// The only way a person's salary balances change (P2.4 design section 4; ADR 0054). It takes a
// transaction, never the database, so an entry commits or rolls back with what caused it, its log
// row included. Two balances in one locked row (`salary_accounts`): the advance the person still
// has to return, and the salary the shop still has to pay. Neither can go below zero.
import {
  REVERSIBLE_SALARY_KINDS,
  type SalaryEntryKind,
  type SalaryPaymentMode,
} from '@business-software/shared';
import { eq, sql } from 'drizzle-orm';
import { salaryAccounts, salaryEntries } from './schema.js';
import type { Transaction } from './tenancy.js';

export type SalaryRuleCode =
  | 'invalid'
  | 'more_than_due'
  | 'more_than_advance'
  | 'entry_not_found'
  | 'not_reversible'
  | 'already_reversed'
  | 'already_used';

/** An entry broke a rule of the ledger; nothing was written. The API turns `code` into its answer. */
export class SalaryRuleError extends Error {
  constructor(
    readonly code: SalaryRuleCode,
    /** For `more_than_due` and `more_than_advance`: what there really is, in paise. */
    readonly availablePaise = 0,
  ) {
    super(`Salary rule ${code}`);
    this.name = 'SalaryRuleError';
  }
}

interface EntryBase {
  userId: string;
  /** The person's home branch (`00` #35). */
  branchId: string;
  actorId: string;
  /** The IST day the entry belongs to (`06` #7). */
  businessDate: string;
}

/** Idempotency (ADR 0007 rule 7): a repeated key is refused by the database (23505). */
export type MoveSalaryInput = EntryBase &
  (
    | {
        kind: 'advance_given' | 'advance_repaid' | 'salary_paid';
        amountPaise: number;
        mode: SalaryPaymentMode;
        requestKey: string;
      }
    | { kind: 'advance_written_off'; amountPaise: number; reason: string; requestKey: string }
    | {
        kind: 'salary_earned' | 'advance_recovered';
        amountPaise: number;
        salaryMonthId: string;
      }
    | { kind: 'reversal'; reversesEntryId: string; reason: string; requestKey: string }
  );

export type SalaryAccountRow = typeof salaryAccounts.$inferSelect;
export type SalaryEntryRow = typeof salaryEntries.$inferSelect;

/**
 * Makes the person's account if this is their first entry, then locks it until the transaction
 * ends. Lock the person's `users` row before it, never after (ADR 0054's order).
 */
export async function lockSalaryAccount(
  tx: Transaction,
  userId: string,
): Promise<SalaryAccountRow> {
  await tx
    .insert(salaryAccounts)
    .values({ userId })
    .onConflictDoNothing({ target: [salaryAccounts.businessId, salaryAccounts.userId] });
  const [account] = await tx
    .select()
    .from(salaryAccounts)
    .where(eq(salaryAccounts.userId, userId))
    .for('update');
  if (account === undefined) throw new Error('No salary account row after locking');
  return account;
}

/** What an amount does to the two balances, by the kind of entry. */
function changeOf(kind: Exclude<SalaryEntryKind, 'reversal'>, amountPaise: number) {
  switch (kind) {
    case 'advance_given':
      return { advancePaise: amountPaise, duePaise: 0 };
    case 'advance_repaid':
    case 'advance_recovered':
    case 'advance_written_off':
      return { advancePaise: -amountPaise, duePaise: 0 };
    case 'salary_earned':
      return { advancePaise: 0, duePaise: amountPaise };
    case 'salary_paid':
      return { advancePaise: 0, duePaise: -amountPaise };
  }
}

/**
 * Adds one entry to the person's ledger and moves the balance with it. Throws `SalaryRuleError`
 * before writing anything if a rule breaks; the caller's transaction should still roll back.
 */
export async function moveSalary(tx: Transaction, input: MoveSalaryInput): Promise<SalaryEntryRow> {
  const reversal = input.kind === 'reversal';
  if (!reversal && !(Number.isSafeInteger(input.amountPaise) && input.amountPaise > 0)) {
    throw new SalaryRuleError('invalid');
  }
  const account = await lockSalaryAccount(tx, input.userId);
  const change = reversal
    ? await reversedChange(tx, input)
    : changeOf(input.kind, input.amountPaise);
  const advanceAfterPaise = account.advancePaise + change.advancePaise;
  const dueAfterPaise = account.duePaise + change.duePaise;
  if (reversal && (advanceAfterPaise < 0 || dueAfterPaise < 0)) {
    // Part of this advance was already recovered or paid back.
    throw new SalaryRuleError('already_used');
  }
  if (dueAfterPaise < 0) throw new SalaryRuleError('more_than_due', account.duePaise);
  if (advanceAfterPaise < 0) throw new SalaryRuleError('more_than_advance', account.advancePaise);

  const [entry] = await tx
    .insert(salaryEntries)
    .values({
      userId: input.userId,
      branchId: input.branchId,
      kind: input.kind,
      ...change,
      advanceAfterPaise,
      dueAfterPaise,
      salaryMonthId: 'salaryMonthId' in input ? input.salaryMonthId : null,
      mode: 'mode' in input ? input.mode : null,
      reversesEntryId: reversal ? input.reversesEntryId : null,
      businessDate: input.businessDate,
      requestKey: 'requestKey' in input ? input.requestKey : null,
      reason: 'reason' in input ? input.reason : null,
      createdBy: input.actorId,
    })
    .returning();
  if (entry === undefined) throw new Error('No salary entry row returned');
  await tx
    .update(salaryAccounts)
    .set({
      advancePaise: advanceAfterPaise,
      duePaise: dueAfterPaise,
      lastEntryId: entry.id,
      updatedAt: new Date(),
    })
    .where(eq(salaryAccounts.userId, input.userId));
  return entry;
}

/** A reversal takes back one entry of this person, once, for exactly what it did. */
async function reversedChange(
  tx: Transaction,
  { userId, reversesEntryId }: { userId: string; reversesEntryId: string },
) {
  const [entry] = await tx
    .select()
    .from(salaryEntries)
    .where(eq(salaryEntries.id, reversesEntryId));
  if (entry?.userId !== userId) throw new SalaryRuleError('entry_not_found');
  if (!REVERSIBLE_SALARY_KINDS.includes(entry.kind as SalaryEntryKind)) {
    throw new SalaryRuleError('not_reversible');
  }
  const [done] = await tx
    .select({ id: salaryEntries.id })
    .from(salaryEntries)
    .where(eq(salaryEntries.reversesEntryId, reversesEntryId));
  if (done !== undefined) throw new SalaryRuleError('already_reversed');
  // Not `-0`: PostgreSQL would take it, but the entry returned should read 0.
  return { advancePaise: 0 - entry.advancePaise, duePaise: 0 - entry.duePaise };
}

export interface SalaryMismatch {
  userId: string;
  what: 'balance' | 'last_entry' | 'running' | 'month';
}

/**
 * What disagrees with the ledger, in the current business: an account whose balances aren't the
 * sums of its entries or those after its last one, an entry whose balances aren't the running
 * sums, or a finalized month whose pay or recovery isn't in the ledger. Empty means it holds.
 * Tests run it after every salary test.
 */
export async function findSalaryMismatches(tx: Transaction): Promise<SalaryMismatch[]> {
  const { rows } = await tx.execute<{ user_id: string; what: SalaryMismatch['what'] }>(sql`
    with running as (
      select user_id, advance_after_paise, due_after_paise,
             sum(advance_paise) over ledger as advance_sum, sum(due_paise) over ledger as due_sum
        from salary_entries window ledger as (partition by user_id order by id)),
    sums as (
      select user_id, sum(advance_paise) as advance, sum(due_paise) as due
        from salary_entries group by user_id),
    months as (
      select m.user_id, m.payable_paise, m.recovery_paise,
             coalesce(sum(e.due_paise), 0) as earned, coalesce(-sum(e.advance_paise), 0) as recovered
        from salary_months m left join salary_entries e on e.salary_month_id = m.id
       group by m.id)
    select coalesce(a.user_id, s.user_id) as user_id, 'balance' as what
      from salary_accounts a full join sums s on s.user_id = a.user_id
     where (coalesce(a.advance_paise, 0), coalesce(a.due_paise, 0))
           is distinct from (coalesce(s.advance, 0), coalesce(s.due, 0))
    union all
    select a.user_id, 'last_entry'
      from salary_accounts a left join salary_entries e on e.id = a.last_entry_id
     where (a.advance_paise, a.due_paise)
           is distinct from (coalesce(e.advance_after_paise, 0), coalesce(e.due_after_paise, 0))
    union all
    select distinct user_id, 'running' from running
     where (advance_after_paise, due_after_paise) is distinct from (advance_sum, due_sum)
    union all
    select user_id, 'month' from months
     where (payable_paise, recovery_paise) is distinct from (earned, recovered)
     order by 1, 2`);
  return rows.map((row) => ({ userId: row.user_id, what: row.what }));
}
