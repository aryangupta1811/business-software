// Integration test on a throwaway PostgreSQL (ADR 0013): what a credit note needs of the database
// (P1.16 design sections 5 to 7; ADR 0051). Three append-only tables and their counter, the two
// ledgers' new kinds, and the migration on a database that already has bills.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDatabase, type Database } from './client.js';
import { takeCreditNoteSequence, takeInvoiceSequence } from './invoices.js';
import { runMigrations } from './migrate.js';
import {
  billLines,
  bills,
  creditNoteLines,
  creditNoteRefunds,
  creditNotes,
  customers,
  items,
  itemStock,
  stockMovements,
  udhaarAccounts,
  udhaarEntries,
} from './schema.js';
import { findStockMismatches, moveStock, type MoveStockInput, type StockLine } from './stock.js';
import { withBusiness, withNewBusiness, type Transaction } from './tenancy.js';
import {
  insertTestBusiness,
  startTestDatabase,
  testBill,
  testCreditNote,
  type TestDatabase,
} from './testing.js';
import { findUdhaarMismatches, moveUdhaar, type MoveUdhaarInput } from './udhaar.js';

// Drizzle wraps driver errors; the PostgreSQL error code and constraint are on `cause`.
function failsWith(code: string, constraint?: string) {
  return {
    cause: expect.objectContaining({ code, ...(constraint && { constraint }) }) as unknown,
  };
}

const ruleError = (code: string) => expect.objectContaining({ code }) as object;
const DAY = '2026-11-20';
const NO_AMOUNTS = { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 0 };

/** A valid `bill_lines` row of 3 kg at no price. */
const testBillLine = (billId: string, itemId: string): typeof billLines.$inferInsert => ({
  billId,
  lineNo: 1,
  itemId,
  itemName: 'Rice',
  unit: 'kg',
  hsn: '1006',
  rateBasisPoints: 0,
  priceIncludesTax: true,
  quantityThousandths: 3_000,
  stockQuantity: 3_000,
  unitPricePaise: 0,
  amountPaise: 0,
  itemDiscountPaise: 0,
  grossPaise: 0,
  subtotalPaise: 0,
  billDiscountPaise: 0,
  taxableBeforeDiscountsPaise: 0,
  discountOffTaxablePaise: 0,
  ...NO_AMOUNTS,
});

describe('credit notes, in the database', () => {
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

  const idOf = (rows: { id: string }[]): string => {
    if (rows[0] === undefined) throw new Error('no row');
    return rows[0].id;
  };

  const addBill = async (shop: Shop) =>
    idOf(
      await inShop(shop, (tx) =>
        tx.insert(bills).values(testBill(shop, ++sequence)).returning({ id: bills.id }),
      ),
    );

  const addNote = async (
    shop: Shop,
    billId: string,
    overrides: Partial<typeof creditNotes.$inferInsert> = {},
  ) =>
    idOf(
      await inShop(shop, (tx) =>
        tx
          .insert(creditNotes)
          .values({ ...testCreditNote(shop, billId, ++sequence), ...overrides })
          .returning({ id: creditNotes.id }),
      ),
    );

  const addItem = async (shop: Shop, overrides: Partial<typeof items.$inferInsert> = {}) =>
    idOf(
      await inShop(shop, (tx) =>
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
      ),
    );

  const addBillLine = async (shop: Shop, billId: string) => {
    const itemId = await addItem(shop);
    return idOf(
      await inShop(shop, (tx) =>
        tx.insert(billLines).values(testBillLine(billId, itemId)).returning({ id: billLines.id }),
      ),
    );
  };

  const addCustomer = async (shop: Shop) =>
    idOf(
      await inShop(shop, (tx) =>
        tx
          .insert(customers)
          .values({ name: `Customer ${crypto.randomUUID()}` })
          .returning({ id: customers.id }),
      ),
    );

  const stock = (lines: StockLine[], of: Partial<MoveStockInput> = {}) =>
    inShop(a, (tx) =>
      moveStock(tx, {
        branchId: a.branchId,
        actorId: a.ownerId,
        businessDate: DAY,
        belowZero: 'warn',
        ...of,
        lines,
      }),
    );

  const udhaar = (
    customerId: string,
    input: Pick<MoveUdhaarInput, 'kind' | 'amountPaise'> & Partial<MoveUdhaarInput>,
  ) =>
    inShop(a, (tx) =>
      moveUdhaar(tx, {
        customerId,
        branchId: a.branchId,
        actorId: a.ownerId,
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

  describe('the tables', () => {
    it('never let the app change or delete a credit note, its lines or its refunds', async () => {
      const billId = await addBill(a);
      const billLineId = await addBillLine(a, billId);
      const creditNoteId = await addNote(a, billId);
      await inShop(a, async (tx) => {
        await tx.insert(creditNoteLines).values({
          creditNoteId,
          billLineId,
          quantityThousandths: 1_000,
          stockQuantity: 1_000,
          toShelf: true,
          ...NO_AMOUNTS,
        });
        await tx.insert(creditNoteRefunds).values({ creditNoteId, mode: 'cash', amountPaise: 1 });
      });
      for (const table of ['credit_notes', 'credit_note_lines', 'credit_note_refunds']) {
        for (const statement of [
          `update ${table} set created_at = now()`,
          `delete from ${table}`,
        ]) {
          await expect(
            inShop(a, (tx) => tx.execute(sql.raw(statement))),
            statement,
          ).rejects.toMatchObject(failsWith('42501'));
        }
      }
    });

    it('take a request key once per business, and a number once per business and year', async () => {
      const billId = await addBill(a);
      const requestKey = crypto.randomUUID();
      await addNote(a, billId, { requestKey, number: 'ABC/26-27/C1' });
      await expect(addNote(a, billId, { requestKey })).rejects.toMatchObject(
        failsWith('23505', 'credit_notes_request_key_unique'),
      );
      await expect(addNote(a, billId, { number: 'ABC/26-27/C1' })).rejects.toMatchObject(
        failsWith('23505', 'credit_notes_number_unique'),
      );
      await addNote(b, await addBill(b), { requestKey, number: 'ABC/26-27/C1' });
    });

    it.each([
      ['a refund with paise', { refundPaise: 50, roundOffPaise: 50 }, 'credit_notes_refund_check'],
      ['a refund that is not total + round-off', { refundPaise: 100 }, 'credit_notes_refund_check'],
      [
        'a round-off of a rupee',
        { refundPaise: 100, roundOffPaise: 100 },
        'credit_notes_refund_check',
      ],
      ['a total that is not its parts', { taxablePaise: 100 }, 'credit_notes_total_check'],
      [
        'an amount below zero',
        { taxablePaise: -100, cgstPaise: 100 },
        'credit_notes_amounts_check',
      ],
      ['an unknown reason', { reason: 'bored' }, 'credit_notes_reason_check'],
      ['"other" with no note', { reason: 'other' }, 'credit_notes_note_check'],
      ['a number too long for GST', { number: 'ABCD/26-27/C10000' }, 'credit_notes_number_check'],
    ])('refuse %s', async (_, overrides, constraint) => {
      await expect(addNote(a, await addBill(a), overrides)).rejects.toMatchObject(
        failsWith('23514', constraint),
      );
    });

    it('take a round-off of up to 99 paise either way', async () => {
      const billId = await addBill(a);
      for (const roundOffPaise of [-99, 99]) {
        const taxablePaise = 1_000 - roundOffPaise;
        await addNote(a, billId, {
          taxablePaise,
          totalPaise: taxablePaise,
          roundOffPaise,
          refundPaise: 1_000,
        });
      }
    });

    it.each([
      ['no quantity', { quantityThousandths: 0 }, 'credit_note_lines_quantity_check'],
      ['goods with no word on the shelf', { toShelf: null }, 'credit_note_lines_stock_check'],
      ['a service on the shelf', { stockQuantity: null }, 'credit_note_lines_stock_check'],
      ['a total that is not its parts', { cgstPaise: 5 }, 'credit_note_lines_total_check'],
    ])('refuse a line with %s', async (_, overrides, constraint) => {
      const billId = await addBill(a);
      const billLineId = await addBillLine(a, billId);
      const creditNoteId = await addNote(a, billId);
      await expect(
        inShop(a, (tx) =>
          tx.insert(creditNoteLines).values({
            creditNoteId,
            billLineId,
            quantityThousandths: 1_000,
            stockQuantity: 0,
            toShelf: true,
            ...NO_AMOUNTS,
            ...overrides,
          }),
        ),
      ).rejects.toMatchObject(failsWith('23514', constraint));
    });

    it('take one refund per mode, above zero, with a reference only for UPI and card', async () => {
      const creditNoteId = await addNote(a, await addBill(a));
      const refund = (values: { mode: string; amountPaise: number; reference?: string }) =>
        inShop(a, (tx) => tx.insert(creditNoteRefunds).values({ creditNoteId, ...values }));
      await refund({ mode: 'upi', amountPaise: 100, reference: 'UTR1' });
      await expect(refund({ mode: 'upi', amountPaise: 100 })).rejects.toMatchObject(
        failsWith('23505', 'credit_note_refunds_mode_unique'),
      );
      await expect(refund({ mode: 'cash', amountPaise: 0 })).rejects.toMatchObject(
        failsWith('23514', 'credit_note_refunds_amount_check'),
      );
      await expect(refund({ mode: 'cheque', amountPaise: 100 })).rejects.toMatchObject(
        failsWith('23514', 'credit_note_refunds_mode_check'),
      );
      await expect(
        refund({ mode: 'cash', amountPaise: 100, reference: 'x' }),
      ).rejects.toMatchObject(failsWith('23514', 'credit_note_refunds_reference_check'));
    });

    it("refuse another business's bill, line, branch or person, and hide its rows", async () => {
      const mine = await addBill(a);
      const theirs = await addBill(b);
      const theirNote = await addNote(b, theirs);
      const refused = async (work: Promise<unknown>, constraint: string) =>
        expect(work).rejects.toMatchObject(failsWith('23503', constraint));
      await refused(addNote(a, theirs), 'credit_notes_bill_fk');
      await refused(addNote(a, mine, { branchId: b.branchId }), 'credit_notes_branch_fk');
      await refused(addNote(a, mine, { createdBy: b.ownerId }), 'credit_notes_created_by_fk');
      await refused(
        inShop(a, (tx) =>
          tx
            .insert(creditNoteRefunds)
            .values({ creditNoteId: theirNote, mode: 'cash', amountPaise: 1 }),
        ),
        'credit_note_refunds_credit_note_fk',
      );
      const theirLine = await addBillLine(b, theirs);
      const creditNoteId = await addNote(a, mine);
      await refused(
        inShop(a, (tx) =>
          tx.insert(creditNoteLines).values({
            creditNoteId,
            billLineId: theirLine,
            quantityThousandths: 1,
            ...NO_AMOUNTS,
          }),
        ),
        'credit_note_lines_bill_line_fk',
      );
      const seen = await inShop(a, (tx) => tx.select({ id: creditNotes.id }).from(creditNotes));
      expect(seen.map((row) => row.id)).not.toContain(theirNote);
    });

    it('are read whole by the nightly backup, whichever business a row belongs to', async () => {
      for (const shop of [a, b]) {
        const billId = await addBill(shop);
        const billLineId = await addBillLine(shop, billId);
        const creditNoteId = await addNote(shop, billId);
        await inShop(shop, async (tx) => {
          await tx
            .insert(creditNoteLines)
            .values({ creditNoteId, billLineId, quantityThousandths: 1, ...NO_AMOUNTS });
          await tx.insert(creditNoteRefunds).values({ creditNoteId, mode: 'cash', amountPaise: 1 });
          await takeCreditNoteSequence(tx, { branchId: shop.branchId, financialYear: '2020-21' });
        });
      }
      const backup = new Pool({ connectionString: server.backupUrl });
      try {
        for (const table of [
          'credit_notes',
          'credit_note_lines',
          'credit_note_refunds',
          'credit_note_counters',
        ]) {
          const { rows } = await backup.query<{ n: number }>(
            `select count(distinct business_id)::int as n from ${table}`,
          );
          expect(rows, table).toEqual([{ n: 2 }]);
        }
      } finally {
        await backup.end();
      }
    });
  });

  describe('takeCreditNoteSequence', () => {
    const take = (shop: Shop, financialYear = '2026-27') =>
      inShop(shop, (tx) => takeCreditNoteSequence(tx, { branchId: shop.branchId, financialYear }));

    it('counts apart from the invoices, per branch and year', async () => {
      const shop = await signUp('Counts');
      const invoice = () =>
        inShop(shop, (tx) =>
          takeInvoiceSequence(tx, { branchId: shop.branchId, financialYear: '2026-27' }),
        );
      expect([await invoice(), await invoice(), await take(shop)]).toEqual([1, 2, 1]);
      expect([await take(shop), await take(shop, '2027-28'), await invoice()]).toEqual([2, 1, 3]);
    });

    it('never gives two counters one number, and gives one back on a rollback', async () => {
      const shop = await signUp('Busy');
      await expect(
        inShop(shop, async (tx) => {
          await takeCreditNoteSequence(tx, { branchId: shop.branchId, financialYear: '2026-27' });
          throw new Error('refused');
        }),
      ).rejects.toThrow('refused');
      const numbers = await Promise.all(Array.from({ length: 20 }, () => take(shop)));
      expect(numbers.sort((x, y) => x - y)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    });
  });

  describe('stock coming back (`sale_return`)', () => {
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
      await stock([{ itemId, kind: 'opening', quantity: 10_000, unitCost: 6_000 }]);
      const billId = await addBill(a);
      const creditNoteId = await addNote(a, billId);
      const [line] = await stock(
        [{ itemId, kind: 'sale_return', quantity: 10_000, unitCost: 4_000 }],
        { creditNoteId },
      );
      expect(line).toMatchObject({ balanceAfter: 20_000, unitCost: 4_000, averageCost: 5_000 });
      const [row] = await inShop(a, (tx) =>
        tx
          .select()
          .from(stockMovements)
          .where(sql`${stockMovements.creditNoteId} = ${creditNoteId}`),
      );
      expect(row).toMatchObject({ kind: 'sale_return', quantity: 10_000, billId: null });
    });

    it('comes back at no known cost when it left at none, even if a cost is known now', async () => {
      const itemId = await addItem(a);
      const creditNoteId = await addNote(a, await addBill(a));
      const [line] = await stock(
        [{ itemId, kind: 'sale_return', quantity: 1_000, unitCost: null }],
        { creditNoteId },
      );
      expect(line).toMatchObject({ unitCost: null, value: null, averageCost: null });
    });

    it.each([
      ['archived', { archivedAt: new Date() }],
      ['counted whole now', { stockUnit: 'piece' }],
      ['turned into a service', { kind: 'service', hsn: '998719' }],
    ])('takes goods of an item since %s back, and writes them off', async (_, change) => {
      const itemId = await addItem(a);
      const creditNoteId = await addNote(a, await addBill(a));
      await inShop(a, (tx) =>
        tx
          .update(items)
          .set(change)
          .where(sql`${items.id} = ${itemId}`),
      );
      const writeOff = {
        itemId,
        kind: 'adjustment' as const,
        quantity: -1_500,
        reason: 'damaged' as const,
      };
      // On its own a write-off of such an item is refused, as ever.
      await expect(stock([writeOff])).rejects.toBeDefined();
      await stock([{ itemId, kind: 'sale_return', quantity: 1_500, unitCost: 4_000 }, writeOff], {
        creditNoteId,
      });
      expect(await stockOf(itemId)).toMatchObject({ quantity: 0 });
      const rows = await inShop(a, (tx) =>
        tx
          .select()
          .from(stockMovements)
          .where(sql`${stockMovements.itemId} = ${itemId}`)
          .orderBy(stockMovements.id),
      );
      expect(rows.map((row) => [row.kind, row.quantity, row.reason, row.creditNoteId])).toEqual([
        ['sale_return', 1_500, null, creditNoteId],
        ['adjustment', -1_500, 'damaged', null],
      ]);
    });

    it('only ever adds', async () => {
      const itemId = await addItem(a);
      const creditNoteId = await addNote(a, await addBill(a));
      await expect(
        stock([{ itemId, kind: 'sale_return', quantity: -1_000 }], { creditNoteId }),
      ).rejects.toEqual(ruleError('invalid'));
    });

    it.each([
      ['with no credit note', { creditNoteId: null }, 'stock_movements_credit_note_check'],
      ['taking stock out', { quantity: -1_000 }, 'stock_movements_credit_note_check'],
      [
        'with a credit note on another kind',
        { kind: 'opening' },
        'stock_movements_credit_note_check',
      ],
    ])('is refused by the table itself %s', async (_, overrides, constraint) => {
      const itemId = await addItem(a);
      const creditNoteId = await addNote(a, await addBill(a));
      await expect(
        inShop(a, (tx) =>
          tx.insert(stockMovements).values({
            branchId: a.branchId,
            itemId,
            kind: 'sale_return',
            quantity: 1_000,
            balanceAfter: 1_000,
            businessDate: DAY,
            actorId: a.ownerId,
            creditNoteId,
            ...overrides,
          }),
        ),
      ).rejects.toMatchObject(failsWith('23514', constraint));
    });
  });

  describe('udhaar coming off (`credit_note`)', () => {
    it('takes one entry per credit note, and several credit notes per bill', async () => {
      const customerId = await addCustomer(a);
      const billId = await addBill(a);
      await udhaar(customerId, { kind: 'bill', amountPaise: 1_000, billId });
      const [one, two] = [await addNote(a, billId), await addNote(a, billId)];
      await udhaar(customerId, {
        kind: 'credit_note',
        amountPaise: -300,
        billId,
        creditNoteId: one,
      });
      expect(
        await udhaar(customerId, {
          kind: 'credit_note',
          amountPaise: -900,
          billId,
          creditNoteId: two,
        }),
      ).toMatchObject({ balanceBeforePaise: 700, balanceAfterPaise: -200, dueDate: null });
      await expect(
        udhaar(customerId, {
          kind: 'credit_note',
          amountPaise: -100,
          billId,
          creditNoteId: one,
        }),
      ).rejects.toMatchObject(failsWith('23505', 'udhaar_entries_credit_note_unique'));
    });

    it('leaves the other kinds of a bill at one entry each', async () => {
      const customerId = await addCustomer(a);
      const billId = await addBill(a);
      await udhaar(customerId, { kind: 'payment', amountPaise: -1_000, mode: 'cash' });
      for (const [kind, amountPaise] of [
        ['advance_used', 100],
        ['bill', 100],
        ['bill_cancelled', -200],
      ] as const) {
        await udhaar(customerId, { kind, amountPaise, billId });
        await expect(udhaar(customerId, { kind, amountPaise, billId }), kind).rejects.toMatchObject(
          failsWith('23505', 'udhaar_entries_bill_unique'),
        );
      }
    });

    it('needs an amount below zero, its bill and its credit note, before anything is written', async () => {
      const customerId = await addCustomer(a);
      const billId = await addBill(a);
      const creditNoteId = await addNote(a, billId);
      for (const input of [
        { amountPaise: 100, billId, creditNoteId },
        { amountPaise: -100, billId },
        { amountPaise: -100, creditNoteId },
      ]) {
        await expect(udhaar(customerId, { kind: 'credit_note', ...input })).rejects.toMatchObject(
          ruleError('invalid'),
        );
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

    it("can't name a credit note of another bill", async () => {
      const customerId = await addCustomer(a);
      const creditNoteId = await addNote(a, await addBill(a));
      await expect(
        udhaar(customerId, {
          kind: 'credit_note',
          amountPaise: -100,
          billId: await addBill(a),
          creditNoteId,
        }),
      ).rejects.toMatchObject(failsWith('23503', 'udhaar_entries_credit_note_fk'));
    });

    it.each([
      ['above zero', { amountPaise: 100, dueDate: DAY }, 'udhaar_entries_amount_check'],
      ['with no bill', { billId: null }, 'udhaar_entries_bill_check'],
      ['with no credit note', { creditNoteId: null }, 'udhaar_entries_credit_note_check'],
      ['on another kind', { kind: 'bill_cancelled' }, 'udhaar_entries_credit_note_check'],
      ['with a mode', { mode: 'cash' }, 'udhaar_entries_mode_check'],
      ['with a due date', { dueDate: DAY }, 'udhaar_entries_due_date_check'],
      ['with a reason', { reason: 'x' }, 'udhaar_entries_reason_check'],
    ])('is refused by the table itself %s', async (_, overrides, constraint) => {
      const customerId = await addCustomer(a);
      const billId = await addBill(a);
      const creditNoteId = await addNote(a, billId);
      await expect(
        inShop(a, (tx) =>
          tx.insert(udhaarEntries).values({
            customerId,
            branchId: a.branchId,
            kind: 'credit_note',
            amountPaise: -100,
            balanceAfterPaise: -100,
            billId,
            creditNoteId,
            businessDate: DAY,
            createdBy: a.ownerId,
            ...overrides,
          }),
        ),
      ).rejects.toMatchObject(failsWith('23514', constraint));
    });
  });
});

describe('migration 0025 on a database that already has bills', () => {
  let server: TestDatabase;
  let admin: Pool;
  let owner: Pool;
  let scratch: string;

  const urlOf = (base: string) => {
    const url = new URL(base);
    url.pathname = '/before_0025';
    return url.toString();
  };

  beforeAll(async () => {
    server = await startTestDatabase();
    const root = new Pool({ connectionString: server.adminUrl });
    await root.query('create database before_0025 owner app_owner');
    await root.end();
    // Everything up to 0024, as production has it.
    scratch = mkdtempSync(join(tmpdir(), 'migrations-0024-'));
    cpSync(fileURLToPath(new URL('../migrations', import.meta.url)), scratch, { recursive: true });
    const journalFile = join(scratch, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalFile, 'utf8')) as { entries: { idx: number }[] };
    journal.entries = journal.entries.filter((entry) => entry.idx <= 24);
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

  it('keeps every row, works with the version still running, and then takes credit notes', async () => {
    const runtime = createDatabase(urlOf(server.runtimeUrl), vi.fn());
    try {
      const shop = await withNewBusiness(runtime.db, (tx, businessId) =>
        insertTestBusiness(tx, businessId, 'Old shop'),
      );
      // Written as the version before 0025 writes them: without the new column.
      const old = async (statement: string, values: unknown[]) => {
        const client = await runtime.pool.connect();
        try {
          await client.query('begin');
          await client.query(`select set_config('app.business_id', $1, true)`, [shop.businessId]);
          const { rows } = await client.query<{ id: string }>(statement, values);
          await client.query('commit');
          return rows[0]?.id ?? '';
        } catch (error) {
          await client.query('rollback');
          throw error;
        } finally {
          client.release();
        }
      };
      const ids = await withBusiness(runtime.db, shop.businessId, async (tx) => {
        const made = await tx
          .insert(bills)
          .values([testBill(shop, 1), testBill(shop, 2), testBill(shop, 3)])
          .returning({ id: bills.id });
        const [item] = await tx
          .insert(items)
          .values({ kind: 'goods', name: 'Rice', stockUnit: 'kg', sellingPrice: 1, gstRate: 0 })
          .returning();
        const [customer] = await tx.insert(customers).values({ name: 'Meena' }).returning();
        const [kept, cancelled, later] = made;
        if (!kept || !cancelled || !later || !item || !customer) throw new Error('no row');
        return {
          kept: kept.id,
          cancelled: cancelled.id,
          later: later.id,
          itemId: item.id,
          customerId: customer.id,
        };
      });
      const entry = (kind: string, amount: number, after: number, billId: string) =>
        old(
          `insert into udhaar_entries (customer_id, branch_id, kind, amount_paise,
              balance_after_paise, bill_id, due_date, business_date, created_by)
           values ($1, $2, $3, $4, $5, $6, $7, '${DAY}', $8) returning id`,
          [
            ids.customerId,
            shop.branchId,
            kind,
            amount,
            after,
            billId,
            amount > 0 ? DAY : null,
            shop.ownerId,
          ],
        );
      const movement = (kind: string, quantity: number, after: number, billId: string) =>
        old(
          `insert into stock_movements (branch_id, item_id, kind, quantity, balance_after,
              business_date, actor_id, bill_id)
           values ($1, $2, $3, $4, $5, '${DAY}', $6, $7) returning id`,
          [shop.branchId, ids.itemId, kind, quantity, after, shop.ownerId, billId],
        );
      await entry('bill', 900, 900, ids.kept);
      await entry('bill', 400, 1_300, ids.cancelled);
      const lastEntry = await entry('bill_cancelled', -400, 900, ids.cancelled);
      await movement('sale', -500, -500, ids.kept);
      await movement('sale', -200, -700, ids.cancelled);
      const lastMovement = await movement('sale_cancelled', 200, -500, ids.cancelled);
      await old(
        `insert into bill_cancellations (bill_id, branch_id, business_date, request_key, reason,
            created_by) values ($1, $2, '${DAY}', gen_random_uuid(), 'Wrong', $3)`,
        [ids.cancelled, shop.branchId, shop.ownerId],
      );
      await old(
        `insert into udhaar_accounts (customer_id, balance_paise, last_entry_id)
         values ($1, 900, $2)`,
        [ids.customerId, lastEntry],
      );
      await old(
        `insert into item_stock (branch_id, item_id, quantity, last_movement_id)
         values ($1, $2, -500, $3)`,
        [shop.branchId, ids.itemId, lastMovement],
      );
      const contents = async () => {
        const answers = [];
        for (const table of [
          'bills',
          'bill_cancellations',
          'stock_movements',
          'item_stock',
          'udhaar_entries',
          'udhaar_accounts',
        ]) {
          const { rows } = await admin.query<Record<string, unknown>>(
            `select * from ${table} order by id`,
          );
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
      expect(before.flat()).toHaveLength(12);

      await runMigrations(urlOf(server.ownerUrl));

      expect(await contents()).toEqual(before);
      // The old version still saves bills, and is still stopped from counting one twice.
      await entry('bill', 100, 1_000, ids.later);
      await expect(entry('bill', 100, 1_100, ids.later)).rejects.toMatchObject({
        code: '23505',
        constraint: 'udhaar_entries_bill_unique',
      });
      await expect(entry('bill_cancelled', -400, 600, ids.cancelled)).rejects.toMatchObject({
        code: '23505',
        constraint: 'udhaar_entries_bill_unique',
      });
      await admin.query(
        `update udhaar_accounts set balance_paise = 1000,
            last_entry_id = (select max(id::text)::uuid from udhaar_entries)`,
      );
      await withBusiness(runtime.db, shop.businessId, async (tx) => {
        const base = { branchId: shop.branchId, actorId: shop.ownerId, businessDate: DAY };
        for (const n of [1, 2]) {
          const [note] = await tx
            .insert(creditNotes)
            .values(testCreditNote(shop, ids.kept, n))
            .returning({ id: creditNotes.id });
          if (note === undefined) throw new Error('no row');
          const creditNoteId = note.id;
          await moveStock(tx, {
            ...base,
            belowZero: 'warn',
            creditNoteId,
            lines: [{ itemId: ids.itemId, kind: 'sale_return', quantity: 250 }],
          });
          await moveUdhaar(tx, {
            ...base,
            customerId: ids.customerId,
            billId: ids.kept,
            creditNoteId,
            kind: 'credit_note',
            amountPaise: -450,
          });
        }
        expect(await findStockMismatches(tx)).toEqual([]);
        expect(await findUdhaarMismatches(tx)).toEqual([]);
      });
    } finally {
      await runtime.close();
    }
  });
});
