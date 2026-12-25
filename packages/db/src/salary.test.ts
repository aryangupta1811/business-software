// Integration test on a throwaway PostgreSQL (ADR 0013): the salary ledger and migration 0027's
// rules hold in the database itself (P2.4 design section 4; Module 05 #4, #16, #19–#23; ADR 0054).
import { eq, sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDatabase, type Database } from './client.js';
import { findSalaryMismatches, moveSalary, type MoveSalaryInput } from './salary.js';
import {
  salaryAccounts,
  salaryAdjustments,
  salaryEntries,
  salaryMonths,
  staffBreaks,
  users,
} from './schema.js';
import { withBusiness, withNewBusiness, type Transaction } from './tenancy.js';
import { insertTestBusiness, startTestDatabase, type TestDatabase } from './testing.js';

// Drizzle wraps driver errors; the PostgreSQL error code and constraint are on `cause`.
// 23514 check, 23505 unique, 23503 foreign key, 42501 no privilege or row-level security.
function failsWith(code: string, constraint?: string) {
  return {
    cause: expect.objectContaining({ code, ...(constraint && { constraint }) }) as unknown,
  };
}

type Shop = Awaited<ReturnType<typeof insertTestBusiness>>;
type Move = MoveSalaryInput extends infer Input
  ? Input extends MoveSalaryInput
    ? Omit<Input, 'userId' | 'branchId' | 'actorId' | 'businessDate'>
    : never
  : never;

describe('salary, in the database', () => {
  let server: TestDatabase;
  let runtime: Database;
  let admin: Pool;
  let a: Shop;
  let b: Shop;

  const signUp = (name: string): Promise<Shop> =>
    withNewBusiness(runtime.db, (tx, businessId) => insertTestBusiness(tx, businessId, name));
  const inShop = <T>(shop: Shop, work: (tx: Transaction) => Promise<T>) =>
    withBusiness(runtime.db, shop.businessId, work);
  const only = <T>(rows: T[]): T => {
    const [row] = rows;
    if (row === undefined) throw new Error('no row');
    return row;
  };

  const addPerson = async (shop: Shop) =>
    only(
      await inShop(shop, (tx) =>
        tx
          .insert(users)
          .values({
            businessId: shop.businessId,
            role: 'staff',
            name: 'Ramesh',
            homeBranchId: shop.branchId,
            joiningDate: '2026-11-01',
          })
          .returning({ id: users.id }),
      ),
    ).id;

  /** A finalized month of ₹10,000 with nothing taken off. */
  const month = (
    shop: Shop,
    userId: string,
    values: Partial<typeof salaryMonths.$inferInsert>,
  ) => ({
    userId,
    branchId: shop.branchId,
    month: '2026-11-01',
    personName: 'Ramesh',
    rateKind: 'monthly',
    ratePaise: 1_000_000,
    paidLeavesPerMonth: 0,
    days: [],
    settlement: false,
    basicPaise: 1_000_000,
    absentPaise: 0,
    offDayWorkPaise: 0,
    overtimePaise: 0,
    additionsPaise: 0,
    deductionsPaise: 0,
    finesPaise: 0,
    recoveryPaise: 0,
    roundOffPaise: 0,
    payablePaise: 1_000_000,
    advanceAfterPaise: 0,
    requestKey: crypto.randomUUID(),
    createdBy: shop.ownerId,
    ...values,
  });

  const move = (shop: Shop, userId: string, input: Move) =>
    inShop(shop, (tx) =>
      moveSalary(tx, {
        userId,
        branchId: shop.branchId,
        actorId: shop.ownerId,
        businessDate: '2026-12-01',
        ...input,
      }),
    );
  const cash = (kind: 'advance_given' | 'advance_repaid' | 'salary_paid', amountPaise: number) => ({
    kind,
    amountPaise,
    mode: 'cash' as const,
    requestKey: crypto.randomUUID(),
  });
  const reverse = (reversesEntryId: string) => ({
    kind: 'reversal' as const,
    reversesEntryId,
    reason: 'Typed twice',
    requestKey: crypto.randomUUID(),
  });

  /** A finalized month and the money it earned, as the API writes them. */
  const earn = (
    shop: Shop,
    userId: string,
    values: Partial<typeof salaryMonths.$inferInsert> = {},
  ) =>
    inShop(shop, async (tx) => {
      const saved = only(
        await tx
          .insert(salaryMonths)
          .values(month(shop, userId, values))
          .returning(),
      );
      const base = {
        userId,
        branchId: shop.branchId,
        actorId: shop.ownerId,
        businessDate: '2026-12-01',
        salaryMonthId: saved.id,
      };
      if (saved.recoveryPaise > 0) {
        await moveSalary(tx, {
          ...base,
          kind: 'advance_recovered',
          amountPaise: saved.recoveryPaise,
        });
      }
      await moveSalary(tx, { ...base, kind: 'salary_earned', amountPaise: saved.payablePaise });
      return saved.id;
    });

  const balances = async (shop: Shop, userId: string) => {
    const [row] = await inShop(shop, (tx) =>
      tx.select().from(salaryAccounts).where(eq(salaryAccounts.userId, userId)),
    );
    return row === undefined ? null : [row.advancePaise, row.duePaise];
  };

  beforeAll(async () => {
    server = await startTestDatabase();
    runtime = createDatabase(server.runtimeUrl, vi.fn());
    admin = new Pool({ connectionString: server.adminUrl });
    a = await signUp('Shop A');
    b = await signUp('Shop B');
  });

  afterEach(async () => {
    for (const shop of [a, b]) {
      expect(await inShop(shop, (tx) => findSalaryMismatches(tx))).toEqual([]);
    }
  });

  afterAll(async () => {
    await runtime.close();
    await admin.end();
    await server.stop();
  });

  describe('the tables', () => {
    it('never lets the app change or delete what was saved', async () => {
      const userId = await addPerson(a);
      await earn(a, userId);
      await inShop(a, async (tx) => {
        await tx.insert(salaryAdjustments).values({
          userId,
          month: '2026-12-01',
          kind: 'fine',
          amountPaise: 100,
          reason: 'Late',
          requestKey: crypto.randomUUID(),
          createdBy: a.ownerId,
        });
        await tx
          .insert(staffBreaks)
          .values({ userId, fromDate: '2026-12-02', toDate: '2026-12-02' });
      });
      for (const table of [
        'salary_months',
        'salary_adjustments',
        'salary_entries',
        'staff_breaks',
      ]) {
        const name = sql.identifier(table);
        for (const statement of [
          sql`update ${name} set created_at = now()`,
          sql`delete from ${name}`,
        ]) {
          await expect(
            inShop(a, (tx) => tx.execute(statement)),
            table,
          ).rejects.toMatchObject(failsWith('42501'));
        }
      }
      await expect(
        inShop(a, (tx) => tx.execute(sql`delete from salary_accounts`)),
      ).rejects.toMatchObject(failsWith('42501'));
    });

    it('takes one finalized month per person, and only if its lines add up', async () => {
      const userId = await addPerson(a);
      await earn(a, userId);
      await expect(earn(a, userId)).rejects.toMatchObject(
        failsWith('23505', 'salary_months_month_unique'),
      );
      const other = (values: Partial<typeof salaryMonths.$inferInsert>) =>
        earn(a, userId, { month: '2026-12-01', ...values });
      await expect(other({ absentPaise: 100 })).rejects.toMatchObject(
        failsWith('23514', 'salary_months_total_check'),
      );
      await expect(other({ basicPaise: 1_000_050, payablePaise: 1_000_050 })).rejects.toMatchObject(
        failsWith('23514', 'salary_months_total_check'),
      );
      await expect(other({ month: '2026-12-02' })).rejects.toMatchObject(
        failsWith('23514', 'salary_months_month_check'),
      );
      await other({ basicPaise: 1_000_050, roundOffPaise: 50, payablePaise: 1_000_100 });
    });

    it('takes an adjustment off once, with no reason or key of its own', async () => {
      const userId = await addPerson(a);
      const add = (values: Partial<typeof salaryAdjustments.$inferInsert>) =>
        inShop(a, (tx) =>
          tx
            .insert(salaryAdjustments)
            .values({
              userId,
              month: '2026-11-01',
              kind: 'addition',
              amountPaise: 50_000,
              createdBy: a.ownerId,
              ...values,
            })
            .returning({ id: salaryAdjustments.id }),
        );
      await expect(add({ requestKey: crypto.randomUUID() })).rejects.toMatchObject(
        failsWith('23514', 'salary_adjustments_removes_check'),
      );
      const { id: removesId } = only(
        await add({ requestKey: crypto.randomUUID(), reason: 'Diwali bonus' }),
      );
      await add({ removesId });
      await expect(add({ removesId })).rejects.toMatchObject(
        failsWith('23505', 'salary_adjustments_removes_unique'),
      );
    });
  });

  describe('moveSalary', () => {
    it('keeps the two balances apart and in step with the ledger', async () => {
      const userId = await addPerson(a);
      await move(a, userId, cash('advance_given', 3_000_000));
      expect(await balances(a, userId)).toEqual([3_000_000, 0]);
      await earn(a, userId, {
        recoveryPaise: 500_000,
        payablePaise: 500_000,
        advanceAfterPaise: 2_500_000,
      });
      expect(await balances(a, userId)).toEqual([2_500_000, 500_000]);
      const paid = await move(a, userId, cash('salary_paid', 200_000));
      expect(paid).toMatchObject({
        advancePaise: 0,
        duePaise: -200_000,
        advanceAfterPaise: 2_500_000,
        dueAfterPaise: 300_000,
        mode: 'cash',
      });
      await move(a, userId, cash('advance_repaid', 1_000_000));
      await move(a, userId, {
        kind: 'advance_written_off',
        amountPaise: 1_500_000,
        reason: 'Left the city',
        requestKey: crypto.randomUUID(),
      });
      expect(await balances(a, userId)).toEqual([0, 300_000]);
    });

    it('refuses to pay more than is due, or to take back more than was given', async () => {
      const userId = await addPerson(a);
      await earn(a, userId);
      await move(a, userId, cash('advance_given', 5_000));
      await expect(move(a, userId, cash('salary_paid', 1_000_001))).rejects.toMatchObject({
        code: 'more_than_due',
        availablePaise: 1_000_000,
      });
      await expect(move(a, userId, cash('advance_repaid', 5_001))).rejects.toMatchObject({
        code: 'more_than_advance',
        availablePaise: 5_000,
      });
      for (const amount of [0, -100, 1.5]) {
        await expect(move(a, userId, cash('advance_given', amount))).rejects.toMatchObject({
          code: 'invalid',
        });
      }
      expect(await balances(a, userId)).toEqual([5_000, 1_000_000]);
    });

    it('takes an entry back once, for exactly what it did', async () => {
      const userId = await addPerson(a);
      await earn(a, userId);
      const payment = await move(a, userId, cash('salary_paid', 400_000));
      expect(await move(a, userId, reverse(payment.id))).toMatchObject({
        advancePaise: 0,
        duePaise: 400_000,
        dueAfterPaise: 1_000_000,
        reversesEntryId: payment.id,
      });
      await expect(move(a, userId, reverse(payment.id))).rejects.toMatchObject({
        code: 'already_reversed',
      });
      const advance = await move(a, userId, cash('advance_given', 100_000));
      await move(a, userId, reverse(advance.id));
      expect(await balances(a, userId)).toEqual([0, 1_000_000]);
    });

    it('never takes back what a finalized month did, an advance already used, or another person’s entry', async () => {
      const userId = await addPerson(a);
      const advance = await move(a, userId, cash('advance_given', 100_000));
      await earn(a, userId, { recoveryPaise: 60_000, payablePaise: 940_000 });
      await expect(move(a, userId, reverse(advance.id))).rejects.toMatchObject({
        code: 'already_used',
      });
      const earned = only(
        await inShop(a, (tx) =>
          tx.select().from(salaryEntries).where(eq(salaryEntries.duePaise, 940_000)),
        ),
      );
      await expect(move(a, userId, reverse(earned.id))).rejects.toMatchObject({
        code: 'not_reversible',
      });
      const other = await addPerson(a);
      await expect(move(a, other, reverse(advance.id))).rejects.toMatchObject({
        code: 'entry_not_found',
      });
    });

    it('takes a request key once per business', async () => {
      const userId = await addPerson(a);
      const input = cash('advance_given', 100);
      await move(a, userId, input);
      await expect(move(a, userId, input)).rejects.toMatchObject(
        failsWith('23505', 'salary_entries_request_key_unique'),
      );
      await move(b, await addPerson(b), input);
      expect(await balances(a, userId)).toEqual([100, 0]);
    });
  });

  describe('two counters at once', () => {
    it('counts simultaneous advances exactly, on one account', async () => {
      const userId = await addPerson(a);
      await Promise.all(
        Array.from({ length: 10 }, () => move(a, userId, cash('advance_given', 1_000))),
      );
      expect(await balances(a, userId)).toEqual([10_000, 0]);
    });

    it('lets only as much be paid as is due', async () => {
      const userId = await addPerson(a);
      await earn(a, userId);
      const results = await Promise.allSettled(
        Array.from({ length: 4 }, () => move(a, userId, cash('salary_paid', 400_000))),
      );
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
      expect(await balances(a, userId)).toEqual([0, 200_000]);
    });
  });

  describe('two businesses', () => {
    it('keeps them apart, even by id', async () => {
      const mine = await addPerson(a);
      const theirs = await addPerson(b);
      await move(b, theirs, cash('advance_given', 700));
      expect(await balances(a, theirs)).toBeNull();
      await expect(move(a, theirs, cash('advance_given', 100))).rejects.toMatchObject(
        failsWith('23503', 'salary_accounts_user_fk'),
      );
      const theirMonth = await earn(b, theirs);
      await expect(
        move(a, mine, { kind: 'salary_earned', amountPaise: 1, salaryMonthId: theirMonth }),
      ).rejects.toMatchObject(failsWith('23503', 'salary_entries_month_fk'));
    });
  });

  describe('findSalaryMismatches', () => {
    it('finds a balance, a running total and a month the ledger does not agree with', async () => {
      const shop = await signUp('Broken');
      const userId = await addPerson(shop);
      const advance = await move(shop, userId, cash('advance_given', 1_000));
      const found = async () =>
        (await inShop(shop, (tx) => findSalaryMismatches(tx))).map(({ what }) => what);
      expect(await found()).toEqual([]);
      await admin.query('update salary_accounts set due_paise = 5 where user_id = $1', [userId]);
      expect(await found()).toEqual(['balance', 'last_entry']);
      await admin.query('update salary_accounts set due_paise = 0 where user_id = $1', [userId]);
      await admin.query('update salary_entries set due_after_paise = 5 where id = $1', [
        advance.id,
      ]);
      expect(await found()).toEqual(['last_entry', 'running']);
      await admin.query('update salary_entries set due_after_paise = 0 where id = $1', [
        advance.id,
      ]);
      await inShop(shop, (tx) => tx.insert(salaryMonths).values(month(shop, userId, {})));
      expect(await found()).toEqual(['month']);
    });
  });
});
