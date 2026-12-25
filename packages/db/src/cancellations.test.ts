// Integration test on a throwaway PostgreSQL (ADR 0013): what cancelling a bill needs of the
// database (P1.16 design sections 5 to 7; ADR 0051). Its own append-only table, the two ledgers'
// new kinds, the lock on a bill, and the migration on a database that already has bills.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { lockBill } from './bills.js';
import { createDatabase, type Database } from './client.js';
import { runMigrations } from './migrate.js';
import {
  billCancellations,
  bills,
  customers,
  items,
  itemStock,
  stockMovements,
  udhaarAccounts,
  udhaarEntries,
} from './schema.js';
import { findStockMismatches, moveStock, type StockLine } from './stock.js';
import { withBusiness, withNewBusiness, type Transaction } from './tenancy.js';
import { insertTestBusiness, startTestDatabase, testBill, type TestDatabase } from './testing.js';
import { findUdhaarMismatches, moveUdhaar, type MoveUdhaarInput } from './udhaar.js';

// Drizzle wraps driver errors; the PostgreSQL error code and constraint are on `cause`.
function failsWith(code: string, constraint?: string) {
  return {
    cause: expect.objectContaining({ code, ...(constraint && { constraint }) }) as unknown,
  };
}

const ruleError = (code: string) => expect.objectContaining({ code }) as object;
const DAY = '2026-11-20';

describe('cancelling a bill, in the database', () => {
  let server: TestDatabase;
  let runtime: Database;
  type Shop = Awaited<ReturnType<typeof insertTestBusiness>>;
  let a: Shop;
  let b: Shop;
  let sequence = 0;

  const signUp = (name: string): Promise<Shop> =>
    withNewBusiness(runtime.db, (tx, businessId) => insertTestBusiness(tx, businessId, name));

  const inShop = <T>(shop: Shop, work: (tx: Transaction) => Promise<T>) =>
    withBusiness(runtime.db, shop.businessId, work);

  async function addBill(shop: Shop): Promise<string> {
    const [row] = await inShop(shop, (tx) =>
      tx.insert(bills).values(testBill(shop, ++sequence)).returning({ id: bills.id }),
    );
    if (row === undefined) throw new Error('no row');
    return row.id;
  }

  async function addItem(shop: Shop, overrides: Partial<typeof items.$inferInsert> = {}) {
    const [row] = await inShop(shop, (tx) =>
      tx
        .insert(items)
        .values({
          kind: 'goods',
          name: `Item ${crypto.randomUUID()}`,
          stockUnit: 'kg',
          sellingPrice: 5_200,
          purchasePrice: 4_000,
          ...overrides,
        })
        .returning({ id: items.id }),
    );
    if (row === undefined) throw new Error('no row');
    return row.id;
  }

  async function addCustomer(shop: Shop): Promise<string> {
    const [row] = await inShop(shop, (tx) =>
      tx
        .insert(customers)
        .values({ name: `Customer ${crypto.randomUUID()}` })
        .returning({ id: customers.id }),
    );
    if (row === undefined) throw new Error('no row');
    return row.id;
  }

  const stock = (shop: Shop, lines: StockLine[], billId?: string) =>
    inShop(shop, (tx) =>
      moveStock(tx, {
        branchId: shop.branchId,
        actorId: shop.ownerId,
        businessDate: DAY,
        belowZero: 'warn',
        ...(billId !== undefined && { billId }),
        lines,
      }),
    );

  const udhaar = (
    shop: Shop,
    customerId: string,
    input: Pick<MoveUdhaarInput, 'kind' | 'amountPaise'> & Partial<MoveUdhaarInput>,
  ) =>
    inShop(shop, (tx) =>
      moveUdhaar(tx, {
        customerId,
        branchId: shop.branchId,
        actorId: shop.ownerId,
        businessDate: DAY,
        ...input,
      }),
    );

  beforeAll(async () => {
    server = await startTestDatabase();
    runtime = createDatabase(server.runtimeUrl, vi.fn());
    a = await signUp('Shop A');
    b = await signUp('Shop B');
  });

  afterEach(async () => {
    for (const shop of [a, b]) {
      expect(await inShop(shop, (tx) => findStockMismatches(tx))).toEqual([]);
      expect(await inShop(shop, (tx) => findUdhaarMismatches(tx))).toEqual([]);
    }
  });

  afterAll(async () => {
    await runtime.close();
    await server.stop();
  });

  describe('bill_cancellations', () => {
    const row = (shop: Shop, billId: string, overrides: Record<string, unknown> = {}) => ({
      billId,
      branchId: shop.branchId,
      businessDate: DAY,
      requestKey: crypto.randomUUID(),
      reason: 'Wrong item',
      createdBy: shop.ownerId,
      ...overrides,
    });
    const insert = (shop: Shop, values: ReturnType<typeof row>) =>
      inShop(shop, (tx) => tx.insert(billCancellations).values(values));

    it('never lets the app change or delete a cancellation (append-only)', async () => {
      await insert(a, row(a, await addBill(a)));
      await expect(
        inShop(a, (tx) => tx.execute(sql`update bill_cancellations set reason = 'x'`)),
      ).rejects.toMatchObject(failsWith('42501'));
      await expect(
        inShop(a, (tx) => tx.execute(sql`delete from bill_cancellations`)),
      ).rejects.toMatchObject(failsWith('42501'));
    });

    it('takes one cancellation per bill, and a request key once per business', async () => {
      const billId = await addBill(a);
      const first = row(a, billId);
      await insert(a, first);
      await expect(insert(a, row(a, billId))).rejects.toMatchObject(
        failsWith('23505', 'bill_cancellations_bill_unique'),
      );
      const { requestKey } = first;
      await expect(insert(a, row(a, await addBill(a), { requestKey }))).rejects.toMatchObject(
        failsWith('23505', 'bill_cancellations_request_key_unique'),
      );
      await expect(insert(b, row(b, await addBill(b), { requestKey }))).resolves.toBeDefined();
    });

    it.each(['', 'x'.repeat(201)])('refuses a reason of the wrong length', async (reason) => {
      await expect(insert(a, row(a, await addBill(a), { reason }))).rejects.toMatchObject(
        failsWith('23514', 'bill_cancellations_reason_check'),
      );
    });

    it("refuses another business's bill, branch or person, and hides its rows", async () => {
      const mine = await addBill(a);
      const theirs = await addBill(b);
      await expect(insert(a, row(a, theirs))).rejects.toMatchObject(
        failsWith('23503', 'bill_cancellations_bill_fk'),
      );
      await expect(insert(a, row(a, mine, { branchId: b.branchId }))).rejects.toMatchObject(
        failsWith('23503', 'bill_cancellations_branch_fk'),
      );
      await expect(insert(a, row(a, mine, { createdBy: b.ownerId }))).rejects.toMatchObject(
        failsWith('23503', 'bill_cancellations_created_by_fk'),
      );
      await insert(b, row(b, theirs));
      const seen = await inShop(a, (tx) => tx.select().from(billCancellations));
      expect(seen.map((cancellation) => cancellation.billId)).not.toContain(theirs);
    });

    it('is read whole by the nightly backup, whichever business a row belongs to', async () => {
      await insert(a, row(a, await addBill(a)));
      await insert(b, row(b, await addBill(b)));
      const backup = new Pool({ connectionString: server.backupUrl });
      try {
        const { rows } = await backup.query<{ n: number }>(
          'select count(distinct business_id)::int as n from bill_cancellations',
        );
        expect(rows).toEqual([{ n: 2 }]);
      } finally {
        await backup.end();
      }
    });
  });

  describe('stock coming back (`sale_cancelled`)', () => {
    const stockOf = async (itemId: string) =>
      (
        await inShop(a, (tx) =>
          tx
            .select()
            .from(itemStock)
            .where(sql`${itemStock.itemId} = ${itemId}`),
        )
      )[0];

    it('adds the goods back at the cost they left at', async () => {
      const itemId = await addItem(a);
      await stock(a, [{ itemId, kind: 'opening', quantity: 10_000, unitCost: 4_000 }]);
      const billId = await addBill(a);
      await stock(a, [{ itemId, kind: 'sale', quantity: -10_000 }], billId);
      // The shelf was empty, then goods came in dearer: the average moved to 6,000.
      await stock(a, [
        { itemId, kind: 'adjustment', quantity: 10_000, reason: 'count_mismatch', unitCost: 6_000 },
      ]);
      const [line] = await stock(
        a,
        [{ itemId, kind: 'sale_cancelled', quantity: 10_000, unitCost: 4_000 }],
        billId,
      );
      expect(line).toMatchObject({
        balanceBefore: 10_000,
        balanceAfter: 20_000,
        unitCost: 4_000,
        value: 40_000,
        averageCost: 5_000,
        warned: false,
      });
    });

    it('comes back at no known cost when it left at none, even if a cost is known now', async () => {
      const itemId = await addItem(a, { purchasePrice: null });
      const billId = await addBill(a);
      await stock(a, [{ itemId, kind: 'sale', quantity: -2_000 }], billId);
      await inShop(a, (tx) =>
        tx.execute(sql`update items set purchase_price = 9000 where id = ${itemId}`),
      );
      const [line] = await stock(
        a,
        [{ itemId, kind: 'sale_cancelled', quantity: 2_000, unitCost: null }],
        billId,
      );
      expect(line).toMatchObject({ unitCost: null, value: null, averageCost: null });
      expect(await stockOf(itemId)).toMatchObject({ quantity: 0, averageCost: null });
    });

    it.each([
      ['archived', { archivedAt: new Date() }],
      ['counted whole now', { stockUnit: 'piece' }],
      ['turned into a service', { kind: 'service', hsn: '998719' }],
    ])('takes goods back for an item since %s, and nothing else', async (_, change) => {
      const itemId = await addItem(a);
      const billId = await addBill(a);
      await stock(a, [{ itemId, kind: 'sale', quantity: -1_500 }], billId);
      await inShop(a, (tx) =>
        tx
          .update(items)
          .set(change)
          .where(sql`${items.id} = ${itemId}`),
      );
      await expect(
        stock(a, [{ itemId, kind: 'sale', quantity: -1_500 }], await addBill(a)),
      ).rejects.toBeDefined();
      await stock(a, [{ itemId, kind: 'sale_cancelled', quantity: 1_500 }], billId);
      expect(await stockOf(itemId)).toMatchObject({ quantity: 0 });
    });

    it('only ever adds', async () => {
      const itemId = await addItem(a);
      const billId = await addBill(a);
      await expect(
        stock(a, [{ itemId, kind: 'sale_cancelled', quantity: -1_000 }], billId),
      ).rejects.toEqual(ruleError('invalid'));
    });

    it.each([
      ['with no bill', { billId: null }],
      ['taking stock out', { quantity: -1_000 }],
    ])('is refused by the table itself %s', async (_, overrides) => {
      const itemId = await addItem(a);
      const billId = await addBill(a);
      await expect(
        inShop(a, (tx) =>
          tx.insert(stockMovements).values({
            branchId: a.branchId,
            itemId,
            kind: 'sale_cancelled',
            quantity: 1_000,
            balanceAfter: 1_000,
            businessDate: DAY,
            actorId: a.ownerId,
            billId,
            ...overrides,
          }),
        ),
      ).rejects.toMatchObject(failsWith('23514', 'stock_movements_bill_check'));
    });
  });

  describe('udhaar coming off (`bill_cancelled`)', () => {
    it('takes the bill off the balance, below zero if the customer had paid it', async () => {
      const customerId = await addCustomer(a);
      const billId = await addBill(a);
      await udhaar(a, customerId, { kind: 'bill', amountPaise: 1_000, billId });
      await udhaar(a, customerId, { kind: 'payment', amountPaise: -1_000, mode: 'cash' });
      expect(
        await udhaar(a, customerId, { kind: 'bill_cancelled', amountPaise: -1_000, billId }),
      ).toMatchObject({ balanceBeforePaise: 0, balanceAfterPaise: -1_000, dueDate: null });
      // Once per bill, whatever the code does.
      await expect(
        udhaar(a, customerId, { kind: 'bill_cancelled', amountPaise: -1_000, billId }),
      ).rejects.toMatchObject(failsWith('23505', 'udhaar_entries_bill_unique'));
    });

    it('needs an amount below zero and its bill, before anything is written', async () => {
      const customerId = await addCustomer(a);
      const billId = await addBill(a);
      for (const input of [{ amountPaise: 1_000, billId }, { amountPaise: -1_000 }]) {
        await expect(
          udhaar(a, customerId, { kind: 'bill_cancelled', ...input }),
        ).rejects.toMatchObject(ruleError('invalid'));
      }
      expect(
        await inShop(a, (tx) =>
          tx
            .select()
            .from(udhaarAccounts)
            .where(sql`${udhaarAccounts.customerId} = ${customerId}`),
        ),
      ).toEqual([]);
    });

    it.each([
      ['above zero', { amountPaise: 100, dueDate: DAY }, 'udhaar_entries_amount_check'],
      ['with no bill', { billId: null }, 'udhaar_entries_bill_check'],
      ['with a mode', { mode: 'cash' }, 'udhaar_entries_mode_check'],
      ['with a reference', { reference: 'UTR1' }, 'udhaar_entries_mode_check'],
      ['with a due date', { dueDate: DAY }, 'udhaar_entries_due_date_check'],
      ['with a reason', { reason: 'x' }, 'udhaar_entries_reason_check'],
    ])('is refused by the table itself %s', async (_, overrides, constraint) => {
      const customerId = await addCustomer(a);
      const billId = await addBill(a);
      await expect(
        inShop(a, (tx) =>
          tx.insert(udhaarEntries).values({
            customerId,
            branchId: a.branchId,
            kind: 'bill_cancelled',
            amountPaise: -100,
            balanceAfterPaise: -100,
            billId,
            businessDate: DAY,
            createdBy: a.ownerId,
            ...overrides,
          }),
        ),
      ).rejects.toMatchObject(failsWith('23514', constraint));
    });
  });

  describe('lockBill', () => {
    it('makes a second caller for the same bill wait, and nobody else', async () => {
      const [one, two] = [await addBill(a), await addBill(a)];
      const order: string[] = [];
      let release = (): void => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      let locked = (): void => undefined;
      const firstHasIt = new Promise<void>((resolve) => (locked = resolve));
      const first = inShop(a, async (tx) => {
        await lockBill(tx, one);
        locked();
        await held;
        order.push('first done');
      });
      await firstHasIt;
      const second = inShop(a, async (tx) => {
        await lockBill(tx, one);
        order.push('second has it');
      });
      await inShop(a, (tx) => lockBill(tx, two));
      order.push('another bill');
      release();
      await Promise.all([first, second]);
      expect(order).toEqual(['another bill', 'first done', 'second has it']);
    });
  });
});

describe('migration 0024 on a database that already has bills', () => {
  let server: TestDatabase;
  let admin: Pool;
  let owner: Pool;
  let scratch: string;

  const urlOf = (base: string) => {
    const url = new URL(base);
    url.pathname = '/before_0024';
    return url.toString();
  };

  beforeAll(async () => {
    server = await startTestDatabase();
    const root = new Pool({ connectionString: server.adminUrl });
    await root.query('create database before_0024 owner app_owner');
    await root.end();
    // Everything up to 0023, as production has it.
    scratch = mkdtempSync(join(tmpdir(), 'migrations-0023-'));
    cpSync(fileURLToPath(new URL('../migrations', import.meta.url)), scratch, { recursive: true });
    const journalFile = join(scratch, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalFile, 'utf8')) as { entries: { idx: number }[] };
    journal.entries = journal.entries.filter((entry) => entry.idx <= 23);
    writeFileSync(journalFile, JSON.stringify(journal), { encoding: 'utf8' });
    owner = new Pool({ connectionString: urlOf(server.ownerUrl), max: 1 });
    await migrate(drizzle(owner), { migrationsFolder: scratch });
    admin = new Pool({ connectionString: urlOf(server.adminUrl) });
  });

  afterAll(async () => {
    await admin.end();
    await owner.end();
    rmSync(scratch, { recursive: true, force: true });
    await server.stop();
  });

  it('keeps every bill, movement and udhaar entry, and then takes a cancellation', async () => {
    const runtime = createDatabase(urlOf(server.runtimeUrl), vi.fn());
    try {
      const shop = await withNewBusiness(runtime.db, (tx, businessId) =>
        insertTestBusiness(tx, businessId, 'Old shop'),
      );
      const inShop = <T>(work: (tx: Transaction) => Promise<T>) =>
        withBusiness(runtime.db, shop.businessId, work);
      const base = { branchId: shop.branchId, actorId: shop.ownerId, businessDate: DAY };
      const { billId, itemId, customerId } = await inShop(async (tx) => {
        const [bill] = await tx.insert(bills).values(testBill(shop, 1)).returning();
        const [item] = await tx
          .insert(items)
          .values({ kind: 'goods', name: 'Rice', stockUnit: 'kg', sellingPrice: 1, gstRate: 0 })
          .returning();
        const [customer] = await tx.insert(customers).values({ name: 'Meena' }).returning();
        if (!bill || !item || !customer) throw new Error('no row');
        const ids = { billId: bill.id, itemId: item.id, customerId: customer.id };
        // Plain SQL with the columns of that time: today's code also names those added since.
        await tx.execute(sql`
          with movement as (
            insert into stock_movements (branch_id, item_id, kind, quantity, balance_after,
                business_date, actor_id, bill_id)
            values (${shop.branchId}, ${item.id}, 'sale', -500, -500, ${DAY}, ${shop.ownerId},
                ${bill.id}) returning id)
          insert into item_stock (branch_id, item_id, quantity, last_movement_id)
          select ${shop.branchId}, ${item.id}, -500, id from movement`);
        await tx.execute(sql`
          insert into udhaar_entries (customer_id, branch_id, kind, amount_paise,
              balance_after_paise, bill_id, due_date, business_date, created_by)
          values (${customer.id}, ${shop.branchId}, 'bill', 900, 900, ${bill.id}, ${DAY}, ${DAY},
              ${shop.ownerId})`);
        await tx.execute(sql`
          insert into udhaar_accounts (customer_id, balance_paise, last_entry_id)
          select customer_id, 900, id from udhaar_entries where bill_id = ${bill.id}`);
        return ids;
      });
      const contents = async () => {
        const answers = [];
        for (const table of ['bills', 'stock_movements', 'udhaar_entries', 'udhaar_accounts']) {
          const { rows } = await admin.query<Record<string, unknown>>(
            `select * from ${table} order by id`,
          );
          // The columns later migrations (0025, 0026) added, empty for every old row.
          answers.push(
            rows.map(({ credit_note_id: note, purchase_id: purchase, ...row }) => [
              note ?? null,
              purchase ?? null,
              row,
            ]),
          );
        }
        return answers;
      };
      const before = await contents();

      await runMigrations(urlOf(server.ownerUrl));

      expect(await contents()).toEqual(before);
      await inShop(async (tx) => {
        await tx.insert(billCancellations).values({
          billId,
          branchId: shop.branchId,
          businessDate: DAY,
          requestKey: crypto.randomUUID(),
          reason: 'Wrong item',
          createdBy: shop.ownerId,
        });
        await moveStock(tx, {
          ...base,
          belowZero: 'warn',
          billId,
          lines: [{ itemId, kind: 'sale_cancelled', quantity: 500 }],
        });
        await moveUdhaar(tx, {
          ...base,
          customerId,
          billId,
          kind: 'bill_cancelled',
          amountPaise: -900,
        });
        expect(await findStockMismatches(tx)).toEqual([]);
        expect(await findUdhaarMismatches(tx)).toEqual([]);
      });
    } finally {
      await runtime.close();
    }
  });
});
