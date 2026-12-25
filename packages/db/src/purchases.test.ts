// Integration test on a throwaway PostgreSQL (ADR 0013): what purchase entries need of the database
// (P2.1 design sections 4 and 5; ADR 0052). Append-only tables whose sums the database holds too,
// the ledger's two new kinds, and the average cost a cancelled purchase leaves behind.
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDatabase, type Database } from './client.js';
import {
  bills,
  creditNotes,
  items,
  itemStock,
  purchaseCancellations,
  purchaseLines,
  purchasePayments,
  purchases,
  stockMovements,
  suppliers,
} from './schema.js';
import { findStockMismatches, moveStock, type MoveStockInput, type StockLine } from './stock.js';
import { withBusiness, withNewBusiness, type Transaction } from './tenancy.js';
import {
  insertTestBusiness,
  startTestDatabase,
  testBill,
  testCreditNote,
  testPurchase,
  type TestDatabase,
} from './testing.js';

// Drizzle wraps driver errors; the PostgreSQL error code and constraint are on `cause`.
function failsWith(code: string, constraint?: string) {
  return {
    cause: expect.objectContaining({ code, ...(constraint && { constraint }) }) as unknown,
  };
}

const ruleError = (code: string) => expect.objectContaining({ code }) as object;
const DAY = '2026-11-20';

describe('purchases, in the database', () => {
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

  const only = <T>(rows: T[]): T => {
    const [row] = rows;
    if (row === undefined) throw new Error('no row');
    return row;
  };

  const addSupplier = async (shop: Shop, values: Partial<typeof suppliers.$inferInsert> = {}) =>
    only(
      await inShop(shop, (tx) =>
        tx
          .insert(suppliers)
          .values({ name: 'Gupta Traders', stateCode: '27', ...values })
          .returning({ id: suppliers.id }),
      ),
    ).id;

  const addPurchase = async (shop: Shop, values: Partial<typeof purchases.$inferInsert> = {}) => {
    const row = {
      ...testPurchase(shop, values.supplierId ?? (await addSupplier(shop))),
      ...values,
    };
    return only(
      await inShop(shop, (tx) => tx.insert(purchases).values(row).returning({ id: purchases.id })),
    ).id;
  };

  const addItem = async (shop: Shop) =>
    only(
      await inShop(shop, (tx) =>
        tx
          .insert(items)
          .values({
            kind: 'goods',
            name: `Item ${crypto.randomUUID()}`,
            stockUnit: 'kg',
            sellingPrice: 20_000,
          })
          .returning({ id: items.id }),
      ),
    ).id;

  const stock = (shop: Shop, lines: StockLine[], source: Partial<MoveStockInput> = {}) =>
    inShop(shop, (tx) =>
      moveStock(tx, {
        branchId: shop.branchId,
        actorId: shop.ownerId,
        businessDate: DAY,
        belowZero: 'warn',
        lines,
        ...source,
      }),
    );

  const shelf = async (shop: Shop, itemId: string) =>
    only(
      await inShop(shop, (tx) =>
        tx
          .select({ quantity: itemStock.quantity, averageCost: itemStock.averageCost })
          .from(itemStock)
          .where(sql`${itemStock.itemId} = ${itemId}`),
      ),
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
    }
  });

  afterAll(async () => {
    await runtime.close();
    await server.stop();
  });

  describe('the tables', () => {
    const line = (purchaseId: string, itemId: string): typeof purchaseLines.$inferInsert => ({
      purchaseId,
      itemId,
      lineNo: 1,
      itemName: 'Rice',
      unit: 'kg',
      hsn: '',
      quantityThousandths: 1_000,
      freeThousandths: 0,
      unitCostPaise: 0,
      discountPaise: 0,
      rateBasisPoints: 0,
      taxablePaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
      totalPaise: 0,
      stockQuantity: 1_000,
      costPerStockUnitPaise: 0,
    });
    const cancellation = (shop: Shop, purchaseId: string) => ({
      purchaseId,
      businessDate: DAY,
      requestKey: crypto.randomUUID(),
      reason: 'Typed twice',
      createdBy: shop.ownerId,
    });

    it('never lets the app change or delete an entry, its parts or its cancellation', async () => {
      const purchaseId = await addPurchase(a);
      const itemId = await addItem(a);
      await inShop(a, async (tx) => {
        await tx.insert(purchaseLines).values(line(purchaseId, itemId));
        await tx.insert(purchasePayments).values({ purchaseId, mode: 'cash', amountPaise: 1 });
        await tx.insert(purchaseCancellations).values(cancellation(a, purchaseId));
      });
      for (const table of [
        'purchases',
        'purchase_lines',
        'purchase_payments',
        'purchase_cancellations',
      ]) {
        const name = sql.identifier(table);
        await expect(
          inShop(a, (tx) => tx.execute(sql`update ${name} set created_at = now()`)),
          table,
        ).rejects.toMatchObject(failsWith('42501'));
        await expect(
          inShop(a, (tx) => tx.execute(sql`delete from ${name}`)),
          table,
        ).rejects.toMatchObject(failsWith('42501'));
      }
      await expect(inShop(a, (tx) => tx.execute(sql`delete from suppliers`))).rejects.toMatchObject(
        failsWith('42501'),
      );
    });

    it('takes one cancellation per entry, and a request key once per business', async () => {
      const purchaseId = await addPurchase(a);
      const insert = (shop: Shop, values: ReturnType<typeof cancellation>) =>
        inShop(shop, (tx) => tx.insert(purchaseCancellations).values(values));
      const first = cancellation(a, purchaseId);
      await insert(a, first);
      await expect(insert(a, cancellation(a, purchaseId))).rejects.toMatchObject(
        failsWith('23505', 'purchase_cancellations_purchase_unique'),
      );
      const { requestKey } = first;
      await expect(
        insert(a, { ...cancellation(a, await addPurchase(a)), requestKey }),
      ).rejects.toMatchObject(failsWith('23505', 'purchase_cancellations_request_key_unique'));
      await insert(b, { ...cancellation(b, await addPurchase(b)), requestKey });

      const key = crypto.randomUUID();
      await addPurchase(a, { requestKey: key });
      await expect(addPurchase(a, { requestKey: key })).rejects.toMatchObject(
        failsWith('23505', 'purchases_request_key_unique'),
      );
      await addPurchase(b, { requestKey: key });
    });

    it.each<[string, Partial<typeof purchases.$inferInsert>]>([
      ['purchases_total_check', { taxablePaise: 100 }],
      ['purchases_bill_total_check', { billTotalPaise: 1 }],
      ['purchases_bill_total_check', { roundOffPaise: 101, billTotalPaise: 101 }],
      ['purchases_charges_check', { chargesTotalPaise: 5 }],
      ['purchases_supplier_tax_check', { tax: 'igst' }],
      ['purchases_dates_check', { billDate: '2026-11-21' }],
    ])('holds the sums and rules itself: %s', async (constraint, values) => {
      await expect(addPurchase(a, values)).rejects.toMatchObject(failsWith('23514', constraint));
    });

    it('keeps a live GSTIN to one supplier, with its own state', async () => {
      const gstin = '27ABCDE1234F1Z0';
      const first = await addSupplier(a, { gstin });
      await expect(addSupplier(a, { gstin })).rejects.toMatchObject(
        failsWith('23505', 'suppliers_live_gstin_unique'),
      );
      await addSupplier(b, { gstin });
      await inShop(a, (tx) =>
        tx.execute(sql`update suppliers set archived_at = now() where id = ${first}`),
      );
      await addSupplier(a, { gstin });
      await expect(addSupplier(b, { gstin, stateCode: '29' })).rejects.toMatchObject(
        failsWith('23514', 'suppliers_gstin_check'),
      );
    });

    it("refuses another business's supplier, item and entry", async () => {
      const theirs = await addPurchase(b);
      await expect(addPurchase(a, { supplierId: await addSupplier(b) })).rejects.toMatchObject(
        failsWith('23503', 'purchases_supplier_fk'),
      );
      const [mine, item, theirItem] = [await addPurchase(a), await addItem(a), await addItem(b)];
      const insert = (purchaseId: string, itemId: string) =>
        inShop(a, (tx) => tx.insert(purchaseLines).values(line(purchaseId, itemId)));
      await expect(insert(mine, theirItem)).rejects.toMatchObject(
        failsWith('23503', 'purchase_lines_item_fk'),
      );
      await expect(insert(theirs, item)).rejects.toMatchObject(
        failsWith('23503', 'purchase_lines_purchase_fk'),
      );
    });
  });

  describe('the ledger', () => {
    const KG = 1_000;
    const buy = async (itemId: string, quantity: number, unitCost: number) => {
      const purchaseId = await addPurchase(a);
      await stock(a, [{ itemId, kind: 'purchase', quantity, unitCost }], { purchaseId });
      return purchaseId;
    };
    const cancel = (
      itemId: string,
      purchaseId: string,
      quantity: number,
      unitCost: number,
      belowZero: 'warn' | 'block' = 'warn',
    ) =>
      stock(a, [{ itemId, kind: 'purchase_cancelled', quantity: -quantity, unitCost }], {
        purchaseId,
        belowZero,
      });
    const open = (itemId: string, quantity: number, unitCost: number) =>
      stock(a, [{ itemId, kind: 'opening', quantity, unitCost }]);

    it('brings stock in at its cost, and takes exactly that out again', async () => {
      const itemId = await addItem(a);
      await open(itemId, 10 * KG, 10_000);
      const purchaseId = await buy(itemId, 10 * KG, 100_000);
      expect(await shelf(a, itemId)).toEqual({ quantity: 20 * KG, averageCost: 55_000 });
      const [moved] = await cancel(itemId, purchaseId, 10 * KG, 100_000);
      expect(moved).toMatchObject({ unitCost: 100_000, value: -1_000_000, warned: false });
      expect(await shelf(a, itemId)).toEqual({ quantity: 10 * KG, averageCost: 10_000 });
    });

    /** Sells 5 kg on a new bill. */
    const sell = async (itemId: string) => {
      const [bill] = await inShop(a, (tx) =>
        tx.insert(bills).values(testBill(a, ++sequence)).returning({ id: bills.id }),
      );
      const billId = bill?.id ?? '';
      const [sold] = await stock(a, [{ itemId, kind: 'sale', quantity: -5 * KG }], { billId });
      return { billId, unitCost: sold?.unitCost ?? null };
    };
    /** Brings part of a bill back, at the cost written on it. */
    const giveBack = async (
      itemId: string,
      { billId, unitCost }: { billId: string; unitCost: number | null },
      quantities = [5 * KG],
      damaged = 0,
    ) => {
      const [note] = await inShop(a, (tx) =>
        tx
          .insert(creditNotes)
          .values(testCreditNote(a, billId, ++sequence))
          .returning({ id: creditNotes.id }),
      );
      const lines: StockLine[] = quantities.map((quantity) => ({
        itemId,
        kind: 'sale_return',
        quantity,
        unitCost,
      }));
      if (damaged > 0) {
        lines.splice(1, 0, { itemId, kind: 'adjustment', quantity: -damaged, reason: 'damaged' });
      }
      return stock(a, lines, { creditNoteId: note?.id ?? '' });
    };

    it('forgets the mistake in everything that happened after it', async () => {
      const itemId = await addItem(a);
      await open(itemId, 10 * KG, 10_000);
      const mistake = await buy(itemId, 10 * KG, 100_000);
      // A sale and its return, and stock found in a count: all written at the spoiled ₹550.
      await giveBack(itemId, await sell(itemId));
      await stock(a, [{ itemId, kind: 'adjustment', quantity: 5 * KG, reason: 'count_mismatch' }]);
      expect((await shelf(a, itemId)).averageCost).toBe(55_000);
      await cancel(itemId, mistake, 10 * KG, 100_000);
      expect(await shelf(a, itemId)).toEqual({ quantity: 15 * KG, averageCost: 10_000 });
    });

    // Sold while the mistake stood, back after it was cancelled: the bill keeps its ₹550, so its
    // profit is undone exactly, but the shelf must not take the mistake in again.
    it('keeps a cancelled mistake out when its goods are returned later', async () => {
      const itemId = await addItem(a);
      await open(itemId, 10 * KG, 10_000);
      const mistake = await buy(itemId, 10 * KG, 100_000);
      const sold = await sell(itemId);
      await cancel(itemId, mistake, 10 * KG, 100_000);
      await buy(itemId, 5 * KG, 20_000);
      expect(await shelf(a, itemId)).toEqual({ quantity: 10 * KG, averageCost: 15_000 });
      const back = await giveBack(itemId, sold, [2 * KG, 3 * KG]);
      expect(back.map(({ unitCost, value }) => [unitCost, value])).toEqual([
        [55_000, 110_000],
        [55_000, 165_000],
      ]);
      // 10 at ₹150, then 2 and 3 back at the ₹100 they really cost: rounded at each step.
      expect(await shelf(a, itemId)).toEqual({ quantity: 15 * KG, averageCost: 13_334 });
    });

    it('keeps it out when part of what comes back is damaged', async () => {
      const itemId = await addItem(a);
      await open(itemId, 10 * KG, 10_000);
      const mistake = await buy(itemId, 10 * KG, 100_000);
      const sold = await sell(itemId);
      await cancel(itemId, mistake, 10 * KG, 100_000);
      await buy(itemId, 5 * KG, 20_000);
      await giveBack(itemId, sold, [2 * KG, 3 * KG], 2 * KG);
      // 10 at ₹150, 2 back at ₹100 and written off at the ₹141.67 that makes, then 3 at ₹100.
      expect(await shelf(a, itemId)).toEqual({ quantity: 13 * KG, averageCost: 13_205 });
    });

    it('keeps it out when the bill that sold them is cancelled later', async () => {
      const itemId = await addItem(a);
      await open(itemId, 10 * KG, 10_000);
      const mistake = await buy(itemId, 10 * KG, 100_000);
      const { billId, unitCost } = await sell(itemId);
      await cancel(itemId, mistake, 10 * KG, 100_000);
      await stock(a, [{ itemId, kind: 'sale_cancelled', quantity: 5 * KG, unitCost }], { billId });
      expect(await shelf(a, itemId)).toEqual({ quantity: 10 * KG, averageCost: 10_000 });
    });

    it('leaves out purchases cancelled earlier too, and keeps the real ones', async () => {
      const itemId = await addItem(a);
      await open(itemId, 10 * KG, 10_000);
      const first = await buy(itemId, 10 * KG, 90_000);
      await buy(itemId, 10 * KG, 12_000);
      const second = await buy(itemId, 10 * KG, 70_000);
      await cancel(itemId, first, 10 * KG, 90_000);
      await cancel(itemId, second, 10 * KG, 70_000);
      expect(await shelf(a, itemId)).toEqual({ quantity: 20 * KG, averageCost: 11_000 });
    });

    it('has no average left when the mistake was all there was', async () => {
      const itemId = await addItem(a);
      const purchaseId = await buy(itemId, 2 * KG, 5_000);
      await cancel(itemId, purchaseId, 2 * KG, 5_000);
      expect(await shelf(a, itemId)).toEqual({ quantity: 0, averageCost: null });
    });

    it('follows the below-zero setting when the goods are already sold (`01` #12)', async () => {
      const itemId = await addItem(a);
      const purchaseId = await buy(itemId, 5 * KG, 5_000);
      await stock(a, [{ itemId, kind: 'adjustment', quantity: -2 * KG, reason: 'damaged' }]);
      await expect(cancel(itemId, purchaseId, 5 * KG, 5_000, 'block')).rejects.toEqual(
        ruleError('below_zero'),
      );
      const [moved] = await cancel(itemId, purchaseId, 5 * KG, 5_000, 'warn');
      expect(moved).toMatchObject({ balanceAfter: -2 * KG, warned: true });
    });

    it('takes goods out of an item archived or edited since, but brings none into one', async () => {
      const itemId = await addItem(a);
      const purchaseId = await buy(itemId, 1_500, 5_000);
      await inShop(a, (tx) =>
        tx.execute(sql`update items set archived_at = now(), stock_unit = 'piece'
          where id = ${itemId}`),
      );
      await expect(buy(itemId, 1_000, 5_000)).rejects.toEqual(ruleError('archived'));
      await cancel(itemId, purchaseId, 1_500, 5_000);
      expect((await shelf(a, itemId)).quantity).toBe(0);
    });

    it.each([
      ['a purchase without its entry', { kind: 'purchase' as const, quantity: 1 }, false],
      ['a purchase that takes stock out', { kind: 'purchase' as const, quantity: -1 }, true],
      ['another kind with an entry', { kind: 'opening' as const, quantity: 1 }, true],
    ])('refuses %s in the database itself', async (_, movement, withPurchase) => {
      const itemId = await addItem(a);
      const purchaseId = withPurchase ? await addPurchase(a) : null;
      await expect(
        inShop(a, (tx) =>
          tx.insert(stockMovements).values({
            ...movement,
            itemId,
            purchaseId,
            branchId: a.branchId,
            balanceAfter: movement.quantity,
            businessDate: DAY,
            actorId: a.ownerId,
          }),
        ),
      ).rejects.toMatchObject(failsWith('23514', 'stock_movements_purchase_check'));
    });
  });
});
