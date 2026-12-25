// Integration test on a throwaway PostgreSQL (ADR 0013), over real HTTP with a clock the test
// moves: suppliers and their bills (P2.1; `04` #1-#15; ADR 0052). After every test the stock
// ledger must still add up, in every shop the test made.
import type { AddressInfo } from 'node:net';
import type { IncomingMessage, Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import {
  createDatabase,
  findStockMismatches,
  withBusiness,
  type Database,
} from '@business-software/db';
import { startTestDatabase, type TestDatabase } from '@business-software/db/testing';
import {
  PERMISSIONS,
  type ItemsContext,
  type ItemStockView,
  type ItemView,
  type Permission,
  type PurchaseListPage,
  type PurchaseView,
  type SupplierView,
} from '@business-software/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { hashToken } from '../auth/tokens.js';
import { createRandom } from '../demo/prng.js';
import type { Caller, SessionResolver } from '../http/session.js';
import { FakeClock } from '../testing/browser.js';

const CSRF = 'csrf-token-for-tests';
/** Christmas noon in India. */
const NOON = '2026-12-25T06:30:00Z';
const TODAY = '2026-12-25';
/** Made up, with a correct check digit: Maharashtra, as every shop here. */
const GSTIN = '27ABCDE1234F1Z0';

const headerSessions: SessionResolver = {
  resolve(request: IncomingMessage) {
    const header = request.headers['x-test-caller'];
    return Promise.resolve(typeof header === 'string' ? (JSON.parse(header) as Caller) : null);
  },
  recordActivity: () => Promise.resolve(),
};

type Body = Record<string, unknown>;
type Answer<T> = T & { code?: string; fields?: Record<string, string> };

describe('suppliers and purchases', () => {
  let server: TestDatabase;
  let admin: Database;
  let runtime: Database;
  let app: INestApplication;
  let base: string;
  const clock = new FakeClock();
  let signups = 0;
  let shops: string[] = [];

  async function call<T = Body>(
    method: string,
    path: string,
    caller: Caller | null,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: Answer<T> }> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-csrf-token': CSRF,
        ...(caller && { 'x-test-caller': JSON.stringify(caller) }),
        ...headers,
      },
      ...(body !== undefined && {
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    });
    return { status: response.status, body: (await response.json()) as Answer<T> };
  }

  const rows = async <T extends Body>(text: string, values: unknown[]) =>
    (await admin.pool.query<T>(text, values)).rows;

  /** A new shop, and its owner. */
  async function shop(gstStatus = 'regular'): Promise<Caller> {
    const tag = crypto.randomUUID().slice(0, 8);
    const created = await call<{ businessId: string }>(
      'POST',
      '/signup',
      null,
      {
        businessName: `Shop ${tag}`,
        businessType: 'kirana',
        phone: '1000000000',
        stateCode: '27',
        gstStatus: 'unregistered',
        email: `purchases-${tag}@example.com`,
        password: 'correct horse battery',
      },
      { 'x-forwarded-for': `10.3.${String(++signups)}.1` },
    );
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const { businessId } = created.body;
    shops.push(businessId);
    await rows('update businesses set gst_status = $2 where id = $1', [businessId, gstStatus]);
    const [owner] = await rows<{ id: string; branch_id: string }>(
      `select u.id, b.id as branch_id from users u join branches b using (business_id)
        where u.business_id = $1 and u.role = 'owner'`,
      [businessId],
    );
    return {
      businessId,
      userId: owner?.id ?? '',
      sessionId: '0190f0f0-0000-7000-8000-0000000000c1',
      branchId: owner?.branch_id ?? '',
      role: 'owner',
      permissions: PERMISSIONS,
      locked: false,
      csrfHash: hashToken(CSRF),
    };
  }

  /** A staff login of the owner's shop: a real person, so their entries carry their own id. */
  async function staff(owner: Caller, permissions: Permission[]): Promise<Caller> {
    const [row] = await rows<{ id: string }>(
      `insert into users (business_id, role, username, name, password_hash, home_branch_id, joining_date)
       values ($1, 'staff', $2, 'Ravi', 'x', $3, '2026-01-01') returning id`,
      [owner.businessId, `ravi${crypto.randomUUID().slice(0, 8)}`, owner.branchId],
    );
    return { ...owner, userId: row?.id ?? '', role: 'staff', permissions };
  }

  async function addBranch(owner: Caller, stateCode = '27', code = 'B2'): Promise<Caller> {
    const [branch] = await rows<{ id: string }>(
      `insert into branches (business_id, name, code, state_code)
       values ($1, 'Branch ' || $3::text, $3, $2) returning id`,
      [owner.businessId, stateCode, code],
    );
    return { ...owner, branchId: branch?.id ?? '' };
  }

  async function item(caller: Caller, overrides: Body = {}): Promise<ItemView> {
    const made = await call<ItemView>('POST', '/items', caller, {
      kind: 'goods',
      name: `Item ${crypto.randomUUID().slice(0, 8)}`,
      hindiName: null,
      code: null,
      categoryId: null,
      brand: null,
      stockUnit: 'kg',
      sellingPrice: 20_000,
      wholesalePrice: null,
      purchasePrice: null,
      mrp: null,
      priceIncludesTax: true,
      gstRate: 1_800,
      hsn: '1905',
      packs: [],
      levels: [],
      barcodes: [],
      ...overrides,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body;
  }
  const readItem = async (caller: Caller, of: ItemView) =>
    (await call<ItemView>('GET', `/items/${of.id}`, caller)).body;

  const supplierBody = (overrides: Body = {}): Body => ({
    name: 'Gupta Traders',
    phone: null,
    gstin: GSTIN,
    stateCode: '27',
    creditDays: 30,
    ...overrides,
  });
  async function supplier(caller: Caller, overrides: Body = {}): Promise<SupplierView> {
    const made = await call<SupplierView>('POST', '/suppliers', caller, supplierBody(overrides));
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body;
  }

  /** One line of 10 kg at ₹110 before 18% GST, unless told otherwise. */
  const line = (of: ItemView, overrides: Body = {}): Body => ({
    itemId: of.id,
    packId: null,
    quantityThousandths: 10_000,
    freeThousandths: 0,
    unitCostPaise: 11_000,
    rateBasisPoints: 1_800,
    ...overrides,
  });
  const draft = (from: SupplierView, lines: Body[], billTotalPaise: number, extra: Body = {}) => ({
    requestKey: crypto.randomUUID(),
    supplierId: from.id,
    billNumber: `B-${crypto.randomUUID().slice(0, 8)}`,
    billDate: '2026-12-24',
    pricesIncludeTax: false,
    lines,
    otherCharges: null,
    billTotalPaise,
    payments: [],
    ...extra,
  });
  const post = (caller: Caller, body: Body) =>
    call<PurchaseView>('POST', '/purchases', caller, body);
  async function buy(caller: Caller, body: Body): Promise<PurchaseView> {
    const saved = await post(caller, body);
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    return saved.body;
  }
  const cancel = (caller: Caller, id: string, requestKey: string = crypto.randomUUID()) =>
    call<PurchaseView>('POST', `/purchases/${id}/cancel`, caller, {
      requestKey,
      reason: 'Typed twice',
    });

  /** What is on the shelf at the caller's branch, and what it cost. */
  const shelf = async (caller: Caller, of: ItemView) => {
    const view = await call<ItemStockView>('GET', `/items/${of.id}/stock`, caller);
    const branch = view.body.branches.find((row) => row.branchId === caller.branchId);
    return { quantity: branch?.quantity, averageCost: branch?.averageCost };
  };
  const adjust = async (caller: Caller, of: ItemView, quantity: number) => {
    const done = await call('POST', `/items/${of.id}/stock/adjustments`, caller, {
      quantity,
      reason: quantity < 0 ? 'damaged' : 'count_mismatch',
      note: null,
      requestKey: crypto.randomUUID(),
    });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
  };
  const logged = (caller: Caller, action: string) =>
    rows<{ entity_id: string; reason: string | null; before: Body | null; after: Body | null }>(
      `select entity_id, reason, before, after from entry_log
        where business_id = $1 and action = $2 order by id`,
      [caller.businessId, action],
    );
  const count = async (caller: Caller, table: string) =>
    (
      await rows<{ n: number }>(`select count(*)::int as n from ${table} where business_id = $1`, [
        caller.businessId,
      ])
    )[0]?.n;

  beforeAll(async () => {
    server = await startTestDatabase();
    admin = createDatabase(server.adminUrl, () => undefined);
    runtime = createDatabase(server.runtimeUrl, () => undefined);
    app = await createApp(
      { databaseUrl: server.runtimeUrl, host: '127.0.0.1', port: 0, jsonLogs: false },
      { sessions: headerSessions, clock },
    );
    app.useLogger(false);
    await app.listen(0, '127.0.0.1');
    const { port } = (app.getHttpServer() as Server).address() as AddressInfo;
    base = `http://127.0.0.1:${String(port)}/api`;
  });

  beforeEach(() => {
    clock.time = Date.parse(NOON);
    shops = [];
  });

  afterEach(async () => {
    for (const businessId of shops) {
      await withBusiness(runtime.db, businessId, async (tx) => {
        expect(await findStockMismatches(tx)).toEqual([]);
      });
    }
  });

  afterAll(async () => {
    await app.close();
    await runtime.close();
    await admin.close();
    await server.stop();
  });

  describe('suppliers', () => {
    it('adds, reads, edits, archives and restores one, logging each step once', async () => {
      const owner = await shop();
      const made = await supplier(owner, { phone: '+91 98765 00011', gstin: GSTIN.toLowerCase() });
      expect(made).toMatchObject({
        phone: '9876500011',
        gstin: GSTIN,
        archived: false,
        version: 1,
      });
      const edit = supplierBody({ phone: '9876500011', creditDays: 7, version: 1 });
      const edited = await call<SupplierView>('PUT', `/suppliers/${made.id}`, owner, edit);
      expect(edited.body).toEqual({ ...made, creditDays: 7, version: 2 });
      const again = await call('PUT', `/suppliers/${made.id}`, owner, { ...edit, version: 2 });
      expect(again.body).toEqual(edited.body);
      expect(await call('PUT', `/suppliers/${made.id}`, owner, edit)).toMatchObject({
        status: 409,
        body: { code: 'stale' },
      });

      const archived = await call('POST', `/suppliers/${made.id}/archive`, owner);
      expect(archived).toMatchObject({ status: 200, body: { archived: true, version: 3 } });
      expect((await call('POST', `/suppliers/${made.id}/archive`, owner)).body).toEqual(
        archived.body,
      );
      expect(
        await call('PUT', `/suppliers/${made.id}`, owner, { ...edit, version: 3 }),
      ).toMatchObject({ status: 409, body: { code: 'archived' } });
      await call('POST', `/suppliers/${made.id}/restore`, owner);
      expect((await call('GET', `/suppliers/${made.id}`, owner)).body).toMatchObject({
        archived: false,
        version: 4,
      });
      for (const action of ['created', 'updated', 'archived', 'restored']) {
        expect(await logged(owner, `supplier.${action}`), action).toHaveLength(1);
      }
      expect((await logged(owner, 'supplier.updated'))[0]).toMatchObject({
        before: { creditDays: 30 },
        after: { creditDays: 7 },
      });
    });

    it('finds by name, phone or GSTIN, live ones and archived ones apart', async () => {
      const owner = await shop();
      const gupta = await supplier(owner, { phone: '9876500011' });
      const mandi = await supplier(owner, { name: '50% Mandi', gstin: null });
      const old = await supplier(owner, { name: 'Old Traders', gstin: null });
      await call('POST', `/suppliers/${old.id}/archive`, owner);
      const find = async (query: string) =>
        (await call<SupplierView[]>('GET', `/suppliers${query}`, owner)).body.map(({ id }) => id);
      expect(await find('')).toEqual([mandi.id, gupta.id]);
      expect(await find('?archived=true')).toEqual([old.id]);
      expect(await find('?q=gupta')).toEqual([gupta.id]);
      expect(await find('?q=76500')).toEqual([gupta.id]);
      expect(await find('?q=abcde')).toEqual([gupta.id]);
      expect(await find('?q=%25')).toEqual([mandi.id]);
    });

    it('keeps one live supplier per GSTIN, also when restoring', async () => {
      const owner = await shop();
      const first = await supplier(owner);
      const taken = { status: 409, body: { code: 'gstin_taken' } };
      expect(await call('POST', '/suppliers', owner, supplierBody())).toMatchObject(taken);
      await call('POST', `/suppliers/${first.id}/archive`, owner);
      await supplier(owner);
      expect(await call('POST', `/suppliers/${first.id}/restore`, owner)).toMatchObject(taken);
    });

    it("needs the switch, and never shows another shop's", async () => {
      const owner = await shop();
      const made = await supplier(owner);
      const cashier = await staff(owner, ['billing.sell', 'items.view', 'items.view_cost']);
      expect((await call('GET', '/suppliers', cashier)).status).toBe(403);
      expect((await call('GET', '/purchases', cashier)).status).toBe(403);
      const other = await shop();
      expect((await call('GET', `/suppliers/${made.id}`, other)).status).toBe(404);
      expect((await call('GET', '/suppliers', other)).body).toEqual([]);
      const rice = await item(other);
      expect(await post(other, draft(made, [line(rice)], 129_800))).toMatchObject({
        status: 404,
        body: { code: 'not_found', supplierId: made.id },
      });
    });
  });

  describe('saving an entry', () => {
    it('saves the design example: free goods, freight, part paid, the rest on credit', async () => {
      const owner = await shop();
      await rows(`update users set name = 'Asha' where id = $1`, [owner.userId]);
      const from = await supplier(owner);
      const rice = await item(owner, { hindiName: 'चावल' });
      const saved = await buy(
        owner,
        draft(from, [line(rice, { freeThousandths: 1_000 })], 135_700, {
          billNumber: '1182',
          otherCharges: { amountPaise: 5_000, rateBasisPoints: 1_800 },
          payments: [{ mode: 'upi', amountPaise: 50_000, reference: 'UTR1' }],
        }),
      );
      expect(saved).toEqual({
        id: saved.id,
        supplierId: from.id,
        supplierName: 'Gupta Traders',
        supplierGstin: GSTIN,
        supplierStateCode: '27',
        billNumber: '1182',
        billDate: '2026-12-24',
        businessDate: TODAY,
        branchId: owner.branchId,
        branchCode: saved.branchCode,
        billTotalPaise: 135_700,
        unpaidPaise: 85_700,
        dueDate: '2027-01-23',
        cancelled: false,
        tax: 'cgst-sgst',
        pricesIncludeTax: false,
        createdAt: '2026-12-25T06:30:00.000Z',
        enteredBy: 'Asha',
        taxablePaise: 115_000,
        cgstPaise: 10_350,
        sgstPaise: 10_350,
        igstPaise: 0,
        roundOffPaise: 0,
        lines: [
          {
            lineNo: 1,
            itemId: rice.id,
            itemName: rice.name,
            itemHindiName: 'चावल',
            unit: 'kg',
            hsn: '1905',
            quantityThousandths: 10_000,
            freeThousandths: 1_000,
            unitCostPaise: 11_000,
            discountPaise: 0,
            rateBasisPoints: 1_800,
            costPerStockUnitPaise: 10_000,
            taxablePaise: 110_000,
            cgstPaise: 9_900,
            sgstPaise: 9_900,
            igstPaise: 0,
            totalPaise: 129_800,
          },
        ],
        otherCharges: {
          rateBasisPoints: 1_800,
          taxablePaise: 5_000,
          cgstPaise: 450,
          sgstPaise: 450,
          igstPaise: 0,
          totalPaise: 5_900,
        },
        payments: [{ mode: 'upi', amountPaise: 50_000, reference: 'UTR1' }],
        cancellation: null,
        cancelBlock: null,
      });
      expect((await call('GET', `/purchases/${saved.id}`, owner)).body).toEqual(saved);
      expect(await shelf(owner, rice)).toEqual({ quantity: 11_000, averageCost: 10_000 });
      // `04` #9: the last purchase price, and an open item editor is now out of date.
      expect(await readItem(owner, rice)).toMatchObject({ purchasePrice: 10_000, version: 2 });
      expect(await logged(owner, 'purchase.created')).toMatchObject([
        { entity_id: saved.id, after: { billNumber: '1182', paidPaise: 50_000, lines: 1 } },
      ]);
      expect(await logged(owner, 'item.updated')).toEqual([]);
    });

    it.each(['composition', 'unregistered'])(
      'puts GST into the cost of a %s shop, which can’t claim it back (`04` #13)',
      async (gstStatus) => {
        const owner = await shop(gstStatus);
        const rice = await item(owner);
        await buy(
          owner,
          draft(await supplier(owner), [line(rice, { freeThousandths: 1_000 })], 129_800),
        );
        expect(await shelf(owner, rice)).toEqual({ quantity: 11_000, averageCost: 11_800 });
      },
    );

    it('charges IGST by the branch’s state, and no GST from a supplier without a GSTIN', async () => {
      const owner = await shop();
      const rice = await item(owner);
      const goa = await addBranch(owner, '30');
      const from = await supplier(owner);
      expect(await buy(goa, draft(from, [line(rice)], 129_800))).toMatchObject({
        tax: 'igst',
        igstPaise: 19_800,
        cgstPaise: 0,
      });
      const mandi = await supplier(owner, { name: 'Mandi', gstin: null });
      const plain = await buy(owner, draft(mandi, [line(rice)], 110_000));
      expect(plain).toMatchObject({ tax: 'none', taxablePaise: 110_000, cgstPaise: 0 });
      expect(plain.lines[0]?.rateBasisPoints).toBe(0);
      const context = await call<ItemsContext>('GET', '/items/context', goa);
      expect(context.body.branchStateCode).toBe('30');
    });

    it('takes packs by their size, and one item on two lines', async () => {
      const owner = await shop();
      const biscuit = await item(owner, {
        stockUnit: 'piece',
        packs: [
          {
            id: null,
            unitCode: 'box',
            unitId: null,
            size: 24_000,
            sellingPrice: null,
            mrp: null,
            soldAsPack: false,
            boughtAsPack: true,
          },
        ],
      });
      const box = { packId: biscuit.packs[0]?.id, quantityThousandths: 2_000 };
      const saved = await buy(
        owner,
        draft(
          await supplier(owner),
          [
            line(biscuit, { ...box, unitCostPaise: 24_000, rateBasisPoints: 0 }),
            line(biscuit, { quantityThousandths: 4_000, unitCostPaise: 2_000, rateBasisPoints: 0 }),
          ],
          56_000,
        ),
      );
      expect(
        saved.lines.map(({ unit, costPerStockUnitPaise }) => [unit, costPerStockUnitPaise]),
      ).toEqual([
        ['box', 1_000],
        ['piece', 2_000],
      ]);
      // 48 at ₹10 and 4 at ₹20.
      expect(await shelf(owner, biscuit)).toEqual({ quantity: 52_000, averageCost: 1_077 });
      expect((await readItem(owner, biscuit)).purchasePrice).toBe(2_000);
      await cancel(owner, saved.id);
      expect(await shelf(owner, biscuit)).toEqual({ quantity: 0, averageCost: null });
      expect((await readItem(owner, biscuit)).purchasePrice).toBeNull();
    });

    it('takes a printed total within ₹1, and says what it should be otherwise (`04` #6)', async () => {
      const owner = await shop();
      const from = await supplier(owner);
      const rice = await item(owner);
      for (const off of [-100, 100]) {
        const saved = await buy(owner, draft(from, [line(rice)], 129_800 + off));
        expect(saved).toMatchObject({ roundOffPaise: off, billTotalPaise: 129_800 + off });
      }
      for (const off of [-101, 101]) {
        expect(await post(owner, draft(from, [line(rice)], 129_800 + off))).toMatchObject({
          status: 409,
          body: { code: 'total_mismatch', calculatedPaise: 129_800 },
        });
      }
      expect(await count(owner, 'purchases')).toBe(2);
    });

    it('takes the longest bill allowed, with everything filled in', async () => {
      const owner = await shop('unregistered');
      const from = await supplier(owner, { gstin: null });
      const [rice, soap] = [await item(owner), await item(owner)];
      const longest = {
        quantityThousandths: 100_000_000,
        freeThousandths: 100_000_000,
        unitCostPaise: 1_000,
        discount: { kind: 'amount', paise: 10_000_000 },
      };
      const lines = Array.from({ length: 500 }, (_, index) =>
        line(index % 2 ? rice : soap, longest),
      );
      const extra = { itemVersion: 1, sellingPricePaise: 9_999_999_999, mrpPaise: 9_999_999_999 };
      const body = { ...draft(from, lines, 45_000_000_000) };
      body.lines[0] = { ...body.lines[0], newPrices: extra };
      // As large as 500 different items with new prices each would be.
      const sent = JSON.stringify(body).length + 499 * JSON.stringify({ newPrices: extra }).length;
      const padded = `${JSON.stringify(body)}${' '.repeat(sent - JSON.stringify(body).length)}`;
      expect(padded.length).toBeGreaterThan(130_000);
      const saved = await call<PurchaseView>('POST', '/purchases', owner, padded);
      expect(saved.status, JSON.stringify(saved.body)).toBe(201);
      expect(saved.body.lines).toHaveLength(500);
    });

    it('has no due date when it is paid in full', async () => {
      const owner = await shop();
      const body = draft(await supplier(owner), [line(await item(owner))], 129_800, {
        payments: [
          { mode: 'cash', amountPaise: 29_800, reference: null },
          { mode: 'cheque', amountPaise: 100_000, reference: '000123' },
        ],
      });
      expect(await buy(owner, body)).toMatchObject({ unpaidPaise: 0, dueDate: null });
    });
  });

  describe('the same bill twice (`04` #7)', () => {
    it('refuses it whatever the spaces and capitals, but not next year or after cancelling', async () => {
      const owner = await shop();
      const from = await supplier(owner);
      const rice = await item(owner);
      const bill = (extra: Body) => draft(from, [line(rice)], 129_800, extra);
      const first = await buy(owner, bill({ billNumber: 'inv/7' }));
      const duplicate = { status: 409, body: { code: 'duplicate_bill' } };
      expect(await post(owner, bill({ billNumber: ' INV/7 ' }))).toMatchObject(duplicate);
      await buy(owner, bill({ billNumber: 'INV/7', billDate: '2026-03-31' }));
      const other = await supplier(owner, { name: 'Other', gstin: null });
      await buy(owner, draft(other, [line(rice)], 110_000, { billNumber: 'INV/7' }));
      expect((await cancel(owner, first.id)).status).toBe(201);
      await buy(owner, bill({ billNumber: 'INV/7' }));
      expect(await post(owner, bill({ billNumber: 'INV/7' }))).toMatchObject(duplicate);
    });

    it('refuses it from the same supplier archived and added again', async () => {
      const owner = await shop();
      const rice = await item(owner);
      const first = await supplier(owner);
      await buy(owner, draft(first, [line(rice)], 129_800, { billNumber: 'INV/7' }));
      await call('POST', `/suppliers/${first.id}/archive`, owner);
      const again = await supplier(owner);
      expect(
        await post(owner, draft(again, [line(rice)], 129_800, { billNumber: 'INV/7' })),
      ).toMatchObject({ status: 409, body: { code: 'duplicate_bill' } });
      // Without a GSTIN nothing says they are the same people.
      for (const name of ['Mandi', 'Mandi']) {
        const mandi = await supplier(owner, { name, gstin: null });
        await buy(owner, draft(mandi, [line(rice)], 110_000, { billNumber: 'INV/7' }));
      }
    });

    it('saves one of five sent at the same moment by five counters', async () => {
      const owner = await shop();
      const from = await supplier(owner);
      const rice = await item(owner);
      const answers = await Promise.all(
        Array.from({ length: 5 }, () =>
          post(owner, draft(from, [line(rice)], 129_800, { billNumber: 'RACE' })),
        ),
      );
      expect(answers.map(({ status }) => status).sort()).toEqual([201, 409, 409, 409, 409]);
      expect(await shelf(owner, rice)).toMatchObject({ quantity: 10_000 });
    });
  });

  describe('retries and counters at once', () => {
    it('answers a retry with the saved entry, sent later or at the same moment', async () => {
      const owner = await shop();
      const from = await supplier(owner);
      const rice = await item(owner);
      const body = draft(from, [line(rice)], 129_800);
      const answers = await Promise.all([post(owner, body), post(owner, body), post(owner, body)]);
      expect(answers.map(({ status }) => status)).toEqual([201, 201, 201]);
      expect(new Set(answers.map((answer) => answer.body.id)).size).toBe(1);
      await call('POST', `/suppliers/${from.id}/archive`, owner);
      expect((await post(owner, body)).body).toEqual(answers[0].body);
      expect(await shelf(owner, rice)).toMatchObject({ quantity: 10_000 });

      const reused = { status: 422, body: { code: 'key_reused' } };
      expect(await post(owner, { ...body, billNumber: 'other' })).toMatchObject(reused);
      const other = await supplier(owner, { name: 'Other', gstin: null });
      expect(await post(owner, { ...body, supplierId: other.id })).toMatchObject(reused);
      const buyer = await staff(owner, ['purchases.enter']);
      expect(await post(buyer, body)).toMatchObject(reused);
    });

    it('never deadlocks when suppliers’ bills and sales move the same items at once', async () => {
      const owner = await shop('unregistered');
      const goods = [await item(owner), await item(owner), await item(owner)];
      const makers = await Promise.all(
        Array.from({ length: 6 }, (_, index) =>
          supplier(owner, { name: `Supplier ${String(index)}`, gstin: null }),
        ),
      );
      const buying = makers.map((from, index) => {
        const lines = goods.map((of) => line(of, { unitCostPaise: 1_000 * (index + 1) }));
        return post(
          owner,
          draft(from, index % 2 === 0 ? lines : lines.reverse(), 30_000 * (index + 1)),
        );
      });
      const selling = Array.from({ length: 6 }, (_, index) =>
        call('POST', '/bills', owner, {
          billKey: crypto.randomUUID(),
          priceList: 'retail',
          customerId: null,
          placeOfSupplyStateCode: '27',
          lines: (index % 2 === 0 ? goods : [...goods].reverse()).map((of) => ({
            itemId: of.id,
            packId: null,
            quantityThousandths: 1_000,
            shownUnitPricePaise: 20_000,
          })),
          payments: [{ mode: 'cash', amountPaise: 60_000 }],
          shownGrandTotalPaise: 60_000,
        }),
      );
      const answers = [...(await Promise.all(buying)), ...(await Promise.all(selling))];
      expect(answers.map(({ status }) => status)).toEqual(Array(12).fill(201));
      for (const of of goods) {
        expect(await shelf(owner, of)).toMatchObject({ quantity: 54_000 });
      }
    });
  });

  describe('what it refuses, writing nothing', () => {
    it('says which part of the bill is wrong', async () => {
      const owner = await shop();
      const from = await supplier(owner);
      const rice = await item(owner);
      const soap = await item(owner, { stockUnit: 'piece' });
      const repair = await item(owner, { kind: 'service', hsn: '998713' });
      const box = {
        id: null,
        unitCode: 'box',
        unitId: null,
        size: 24_000,
        sellingPrice: null,
        mrp: null,
        soldAsPack: true,
        boughtAsPack: false,
      };
      const soldInBoxes = await item(owner, { stockUnit: 'piece', packs: [box] });
      const boughtInBoxes = await item(owner, {
        stockUnit: 'piece',
        packs: [{ ...box, soldAsPack: false, boughtAsPack: true }],
      });
      const gone = await item(owner);
      await call('POST', `/items/${gone.id}/archive`, owner);
      const unknown = '0190f0f0-0000-7000-8000-0000000000ff';
      const refused = async (lines: Body[], answer: Body, status: number, extra: Body = {}) => {
        const got = await post(owner, draft(from, lines, 129_800, extra));
        expect(got, JSON.stringify(answer)).toMatchObject({ status, body: answer });
      };
      const fields = (all: Record<string, string>) => ({ code: 'invalid_body', fields: all });
      await refused([line(rice)], { code: 'future_date' }, 422, { billDate: '2026-12-26' });
      // A year typed as "26", and the day before GST began.
      for (const billDate of ['0026-12-24', '2017-06-30']) {
        await refused([line(rice)], fields({ billDate: 'too_old' }), 400, { billDate });
      }
      await refused(
        [line(rice, { unitCostPaise: 10_000_000_001 })],
        fields({ 'lines.0.unitCostPaise': 'too_big' }),
        400,
        { billTotalPaise: 118_000_000_012 },
      );
      const newPrices = { itemVersion: 1, sellingPricePaise: 10_000_000_001, mrpPaise: null };
      await refused(
        [line(rice, { newPrices })],
        fields({ 'lines.0.newPrices.sellingPricePaise': 'too_big' }),
        400,
      );
      await refused(
        [line(rice), line({ ...rice, id: unknown })],
        { code: 'not_found', itemId: unknown },
        404,
      );
      await refused([line(gone)], { code: 'archived', itemId: gone.id }, 409);
      await refused(
        [
          line(rice),
          line(repair),
          line(soap, { quantityThousandths: 1_500 }),
          line(soap, { freeThousandths: 500 }),
          line(rice, { packId: unknown }),
          line(soldInBoxes, { packId: soldInBoxes.packs[0]?.id }),
          line(soap, { packId: boughtInBoxes.packs[0]?.id }),
        ],
        fields({
          'lines.1.itemId': 'service_has_no_stock',
          'lines.2.quantityThousandths': 'whole_units_only',
          'lines.3.freeThousandths': 'whole_units_only',
          'lines.4.packId': 'not_found',
          'lines.5.packId': 'not_found',
          'lines.6.packId': 'not_found',
        }),
        400,
      );
      await refused(
        [line(rice), line(rice, { discount: { kind: 'amount', paise: 110_001 } })],
        fields({ 'lines.1.discount': 'discount_too_big' }),
        400,
      );
      await refused(
        [line(rice, { quantityThousandths: 1_000_000_000_000, unitCostPaise: 10_000_000_000 })],
        fields({ billTotalPaise: 'too_big' }),
        400,
      );
      await call('POST', `/suppliers/${from.id}/archive`, owner);
      await refused([line(rice)], { code: 'archived', supplierId: from.id }, 409);
      expect(await count(owner, 'purchases')).toBe(0);
      expect(await count(owner, 'stock_movements')).toBe(0);
    });
  });

  describe('new MRP and selling price (`04` #10)', () => {
    const prices = (of: ItemView, sellingPricePaise: number, mrpPaise: number | null) => ({
      newPrices: { itemVersion: of.version, sellingPricePaise, mrpPaise },
    });

    it('sets them with the purchase, in one new version, and logs the edit', async () => {
      const owner = await shop();
      const rice = await item(owner);
      await buy(
        owner,
        draft(await supplier(owner), [line(rice, prices(rice, 24_000, 25_000))], 129_800),
      );
      expect(await readItem(owner, rice)).toMatchObject({
        sellingPrice: 24_000,
        mrp: 25_000,
        purchasePrice: 11_000,
        version: 2,
      });
      expect(await logged(owner, 'item.updated')).toMatchObject([
        {
          before: { sellingPrice: 20_000, mrp: null },
          after: { sellingPrice: 24_000, mrp: 25_000 },
        },
      ]);
    });

    it('needs the right to edit items, the newest copy, and prices the item can have', async () => {
      const owner = await shop();
      const from = await supplier(owner);
      const rice = await item(owner);
      const send = (caller: Caller, extra: Body) =>
        post(caller, draft(from, [line(rice, extra)], 129_800));
      const buyer = await staff(owner, ['purchases.enter', 'items.view']);
      expect(await send(buyer, prices(rice, 24_000, null))).toMatchObject({
        status: 403,
        body: { code: 'forbidden' },
      });
      expect(await send(owner, prices({ ...rice, version: 9 }, 24_000, null))).toMatchObject({
        status: 409,
        body: { code: 'item_changed', itemId: rice.id },
      });
      expect(await send(owner, prices(rice, 24_000, 23_999))).toMatchObject({
        status: 400,
        body: { fields: { 'lines.0.newPrices.sellingPricePaise': 'above_mrp' } },
      });
      expect(await readItem(owner, rice)).toEqual(rice);

      const pack = { id: null, unitId: null, mrp: null, soldAsPack: true, boughtAsPack: false };
      const boxed = await item(owner, {
        packs: [{ ...pack, unitCode: 'bag', size: 10_000, sellingPrice: 190_000 }],
      });
      expect(
        await post(owner, draft(from, [line(boxed, prices(boxed, 15_000, 18_000))], 129_800)),
      ).toMatchObject({
        status: 400,
        body: { fields: { 'lines.0.newPrices.mrpPaise': 'below_pack_price' } },
      });
    });
  });

  describe('cancelling (`04` #11)', () => {
    it('undoes the stock, the average cost and the last price, and says who and why', async () => {
      const owner = await shop();
      await rows(`update users set name = 'Asha' where id = $1`, [owner.userId]);
      const from = await supplier(owner);
      const rice = await item(owner);
      await buy(owner, draft(from, [line(rice)], 129_800));
      const wrong = await buy(
        owner,
        draft(from, [line(rice, { unitCostPaise: 110_000 })], 1_298_000),
      );
      expect(await shelf(owner, rice)).toEqual({ quantity: 20_000, averageCost: 60_500 });
      await adjust(owner, rice, 5_000);

      clock.time = Date.parse('2026-12-27T06:30:00Z');
      const done = await cancel(owner, wrong.id);
      expect(done.status).toBe(201);
      expect(done.body).toEqual({
        ...wrong,
        cancelled: true,
        cancelBlock: 'already_cancelled',
        cancellation: {
          businessDate: '2026-12-27',
          cancelledAt: '2026-12-27T06:30:00.000Z',
          cancelledBy: 'Asha',
          reason: 'Typed twice',
          belowZero: [],
        },
      });
      expect(await shelf(owner, rice)).toEqual({ quantity: 15_000, averageCost: 11_000 });
      expect((await readItem(owner, rice)).purchasePrice).toBe(11_000);
      expect(await logged(owner, 'purchase.cancelled')).toMatchObject([
        { entity_id: wrong.id, reason: 'Typed twice', after: { billTotalPaise: 1_298_000 } },
      ]);
    });

    it('puts the last price back as if the entry had never been made (`04` #9)', async () => {
      const owner = await shop();
      const from = await supplier(owner);
      const lastPrice = async (of: ItemView) => (await readItem(owner, of)).purchasePrice;
      const buyAt = async (of: ItemView, rupees: number) =>
        buy(
          owner,
          draft(from, [line(of, { unitCostPaise: rupees * 100 })], Math.round(rupees * 1_180)),
        );

      // The same goods typed twice, and the first one cancelled: the second still says ₹110.
      const twice = await item(owner, { purchasePrice: 9_000 });
      const typo = await buyAt(twice, 110);
      const right = await buyAt(twice, 110);
      await cancel(owner, typo.id);
      expect(await lastPrice(twice)).toBe(11_000);
      await cancel(owner, right.id);
      expect(await lastPrice(twice)).toBe(9_000);

      // A cancelled price never comes back, whichever is cancelled first.
      const rice = await item(owner, { purchasePrice: 9_000 });
      const wrong = await buyAt(rice, 1_100);
      const later = await buyAt(rice, 120);
      await cancel(owner, wrong.id);
      expect(await lastPrice(rice)).toBe(12_000);
      await cancel(owner, later.id);
      expect(await lastPrice(rice)).toBe(9_000);
      const [older, newer] = [await buyAt(rice, 130), await buyAt(rice, 140)];
      await cancel(owner, newer.id);
      expect(await lastPrice(rice)).toBe(13_000);

      // Set by hand since: that is the owner's.
      await rows('update items set purchase_price = 9500 where id = $1', [rice.id]);
      await cancel(owner, older.id);
      expect(await lastPrice(rice)).toBe(9_500);
      expect(await shelf(owner, rice)).toEqual({ quantity: 0, averageCost: null });
    });

    it('stays undone when goods sold in between are returned later', async () => {
      const owner = await shop('unregistered');
      const from = await supplier(owner, { gstin: null });
      const rice = await item(owner);
      await buy(owner, draft(from, [line(rice, { unitCostPaise: 10_000 })], 100_000));
      const wrong = await buy(
        owner,
        draft(from, [line(rice, { unitCostPaise: 100_000 })], 1_000_000),
      );
      const sold = await call<{ id: string }>('POST', '/bills', owner, {
        billKey: crypto.randomUUID(),
        priceList: 'retail',
        customerId: null,
        placeOfSupplyStateCode: '27',
        lines: [
          {
            itemId: rice.id,
            packId: null,
            quantityThousandths: 5_000,
            shownUnitPricePaise: 20_000,
          },
        ],
        payments: [{ mode: 'cash', amountPaise: 100_000 }],
        shownGrandTotalPaise: 100_000,
      });
      expect(sold.status).toBe(201);
      expect((await cancel(owner, wrong.id)).status).toBe(201);
      const back = await call('POST', `/bills/${sold.body.id}/credit-notes`, owner, {
        requestKey: crypto.randomUUID(),
        lines: [{ lineNo: 1, quantityThousandths: 5_000, toShelf: true }],
        reason: 'changed_mind',
        note: null,
        restMode: 'cash',
        reference: null,
        shownRefundPaise: 100_000,
      });
      expect(back.status, JSON.stringify(back.body)).toBe(201);
      expect(await shelf(owner, rice)).toEqual({ quantity: 10_000, averageCost: 10_000 });
    });

    describe('at a branch that borrowed the last price, having no cost of its own', () => {
      const KG = 1_000;
      /** Rice at ₹90, a second branch, and one entry at ₹1,100 by mistake at the first. */
      async function mistake(gstStatus = 'regular', overrides: Body = {}) {
        const owner = await shop(gstStatus);
        const second = await addBranch(owner);
        const from = await supplier(owner, gstStatus === 'regular' ? {} : { gstin: null });
        const rice = await item(owner, { purchasePrice: 9_000, ...overrides });
        const buyAt = (caller: Caller, rupees: number) =>
          buy(
            caller,
            draft(
              from,
              [line(rice, { unitCostPaise: rupees * 100 })],
              rupees * (gstStatus === 'regular' ? 1_180 : 1_000),
            ),
          );
        return { owner, second, rice, buyAt, wrong: await buyAt(owner, 1_100) };
      }
      const open = (caller: Caller, of: ItemView, unitCost?: number) =>
        call('POST', `/items/${of.id}/stock/opening`, caller, {
          quantity: 10 * KG,
          requestKey: crypto.randomUUID(),
          ...(unitCost !== undefined && { unitCost }),
        });

      it('puts right what a count or opening stock borrowed there', async () => {
        const counted = await mistake();
        await adjust(counted.second, counted.rice, 10 * KG);
        expect((await shelf(counted.second, counted.rice)).averageCost).toBe(110_000);
        await cancel(counted.owner, counted.wrong.id);
        expect(await shelf(counted.second, counted.rice)).toEqual({
          quantity: 10 * KG,
          averageCost: 9_000,
        });

        const opened = await mistake();
        expect((await open(opened.second, opened.rice)).status).toBe(201);
        await cancel(opened.owner, opened.wrong.id);
        expect((await shelf(opened.second, opened.rice)).averageCost).toBe(9_000);
      });

      it('mixes the right cost with what was really bought there since', async () => {
        const { owner, second, rice, buyAt, wrong } = await mistake();
        await adjust(second, rice, 10 * KG);
        await buyAt(second, 120);
        await cancel(owner, wrong.id);
        // The later entry stands, so the last price is its own; 10 at ₹90 and 10 at ₹120.
        expect((await readItem(owner, rice)).purchasePrice).toBe(12_000);
        expect(await shelf(second, rice)).toEqual({ quantity: 20 * KG, averageCost: 10_500 });
      });

      it('goes back past every mistake, and to no cost when none was known', async () => {
        const { owner, second, rice, buyAt, wrong } = await mistake();
        const worse = await buyAt(owner, 1_200);
        await adjust(second, rice, 10 * KG);
        await cancel(owner, wrong.id);
        expect((await shelf(second, rice)).averageCost).toBe(120_000);
        await cancel(owner, worse.id);
        expect((await shelf(second, rice)).averageCost).toBe(9_000);

        const unknown = await mistake('regular', { purchasePrice: null });
        await adjust(unknown.second, unknown.rice, 10 * KG);
        await cancel(unknown.owner, unknown.wrong.id);
        expect((await shelf(unknown.second, unknown.rice)).averageCost).toBeNull();
      });

      it('goes back past two mistakes cancelled newest first', async () => {
        const { owner, second, rice, buyAt, wrong } = await mistake();
        const worse = await buyAt(owner, 1_200);
        await adjust(second, rice, 10 * KG);
        await cancel(owner, worse.id);
        expect((await shelf(second, rice)).averageCost).toBe(110_000);
        await cancel(owner, wrong.id);
        expect((await shelf(second, rice)).averageCost).toBe(9_000);
      });

      it('goes back past a mistake that was cancelled before the next one was made', async () => {
        const { owner, second, rice, buyAt, wrong } = await mistake();
        await cancel(owner, (await buyAt(owner, 1_200)).id);
        const next = await buyAt(owner, 1_300);
        await adjust(second, rice, 10 * KG);
        await cancel(owner, wrong.id);
        await cancel(owner, next.id);
        expect((await readItem(owner, rice)).purchasePrice).toBe(9_000);
        expect((await shelf(second, rice)).averageCost).toBe(9_000);
      });

      it('ends where the same days without any mistake end, in random histories', async () => {
        const seed = Math.floor(Math.random() * 1e9);
        const random = createRandom(seed);
        const pick = (max: number) => random.int(0, max - 1);
        for (let history = 0; history < 5; history += 1) {
          const { owner, second, rice, buyAt: buyRice, wrong } = await mistake('unregistered');
          const from = await supplier(owner, { name: 'Shah', gstin: null });
          const twin = await item(owner, { purchasePrice: 9_000 });
          const twinBuy = (caller: Caller, rupees: number) =>
            buy(caller, draft(from, [line(twin, { unitCostPaise: rupees * 100 })], rupees * 1_000));
          const mistakes = [wrong.id];
          const steps: string[] = [];
          for (let step = 0; step < 12; step += 1) {
            const at = pick(3) === 0 ? owner : second;
            const rupees = 80 + pick(5);
            const kind = pick(6);
            steps.push(`${String(kind)}${at === owner ? 'A' : 'B'}${String(rupees)}`);
            if (kind === 0) mistakes.push((await buyRice(owner, 80 + pick(5))).id);
            else if (kind === 1) {
              const [id] = mistakes.splice(pick(mistakes.length), 1);
              if (id !== undefined) await cancel(owner, id);
            } else if (kind === 2) {
              await buyRice(at, rupees);
              await twinBuy(at, rupees);
            } else if (at === second) {
              // Counts, only where nothing was ever bought by mistake.
              const quantity = (1 + pick(9)) * KG;
              await adjust(at, rice, quantity);
              await adjust(at, twin, quantity);
            }
          }
          for (const id of mistakes) await cancel(owner, id);
          const what = `seed ${String(seed)}, history ${String(history)}: ${steps.join(' ')}`;
          expect(await shelf(second, rice), what).toEqual(await shelf(second, twin));
          expect((await shelf(owner, rice)).averageCost, what).toBe(
            (await shelf(owner, twin)).averageCost ?? null,
          );
          expect((await readItem(owner, rice)).purchasePrice, what).toBe(
            (await readItem(owner, twin)).purchasePrice,
          );
        }
      });

      it('leaves every cost alone that did not come from the mistake', async () => {
        const { owner, second, rice, buyAt, wrong } = await mistake();
        expect((await open(second, rice, 9_500)).status).toBe(201);
        await cancel(owner, wrong.id);
        expect((await shelf(second, rice)).averageCost).toBe(9_500);

        // Counted at a price the owner had set by hand meanwhile.
        const other = await item(owner, { purchasePrice: 9_000 });
        const typo = await buy(
          owner,
          draft(await supplier(owner, { name: 'Shah', gstin: null }), [line(other)], 110_000),
        );
        await rows('update items set purchase_price = 9200 where id = $1', [other.id]);
        await adjust(second, other, 10 * KG);
        await cancel(owner, typo.id);
        expect((await shelf(second, other)).averageCost).toBe(9_200);

        // Counted after an entry that was right, then the same cost typed by mistake again.
        const right = await buyAt(owner, 100);
        const third = await addBranch(owner, '27', 'B3');
        await adjust(third, rice, 10 * KG);
        const again = await buyAt(owner, 100);
        await cancel(owner, again.id);
        expect((await shelf(third, rice)).averageCost).toBe(10_000);
        expect(right.cancelled).toBe(false);
      });

      it('keeps it out when goods sold there meanwhile come back later', async () => {
        const { owner, second, rice, wrong } = await mistake('unregistered');
        const sold = await call<{ id: string }>('POST', '/bills', second, {
          billKey: crypto.randomUUID(),
          priceList: 'retail',
          customerId: null,
          placeOfSupplyStateCode: '27',
          lines: [
            {
              itemId: rice.id,
              packId: null,
              quantityThousandths: 5 * KG,
              shownUnitPricePaise: 20_000,
            },
          ],
          payments: [{ mode: 'cash', amountPaise: 100_000 }],
          shownGrandTotalPaise: 100_000,
        });
        expect(sold.status, JSON.stringify(sold.body)).toBe(201);
        await cancel(owner, wrong.id);
        const back = await call('POST', `/bills/${sold.body.id}/cancel`, second, {
          requestKey: crypto.randomUUID(),
          reason: 'Not wanted',
        });
        expect(back.status, JSON.stringify(back.body)).toBe(201);
        await adjust(second, rice, 5 * KG);
        expect(await shelf(second, rice)).toEqual({ quantity: 5 * KG, averageCost: 9_000 });
      });

      it('holds when the count and the cancelling happen at the same moment', async () => {
        for (let n = 0; n < 6; n += 1) {
          const { owner, second, rice, wrong } = await mistake();
          const [, done] = await Promise.all([
            adjust(second, rice, 10 * KG),
            cancel(owner, wrong.id),
          ]);
          expect(done.status, JSON.stringify(done.body)).toBe(201);
          expect((await shelf(second, rice)).averageCost).toBe(9_000);
        }
      });
    });

    it('warns below zero, or refuses under "block", when goods are gone (`01` #12)', async () => {
      const owner = await shop();
      const rice = await item(owner);
      const saved = await buy(owner, draft(await supplier(owner), [line(rice)], 129_800));
      await adjust(owner, rice, -4_000);
      await rows(`update businesses set negative_stock = 'block' where id = $1`, [
        owner.businessId,
      ]);
      expect(await cancel(owner, saved.id)).toMatchObject({
        status: 409,
        body: { code: 'below_zero', itemId: rice.id },
      });
      expect(await count(owner, 'purchase_cancellations')).toBe(0);
      await rows(`update businesses set negative_stock = 'warn' where id = $1`, [owner.businessId]);
      expect((await cancel(owner, saved.id)).body.cancellation?.belowZero).toEqual([
        { itemName: rice.name, unit: 'kg', balanceThousandths: -4_000 },
      ]);
    });

    it('happens once, whether asked again, twice at once, or with a used key', async () => {
      const owner = await shop();
      const from = await supplier(owner);
      const rice = await item(owner);
      const saved = await buy(owner, draft(from, [line(rice)], 129_800));
      const other = await buy(owner, draft(from, [line(rice)], 129_800));
      const key = crypto.randomUUID();
      const same = await Promise.all([cancel(owner, saved.id, key), cancel(owner, saved.id, key)]);
      expect(same.map(({ status }) => status)).toEqual([201, 201]);
      expect(same[0].body).toEqual(same[1].body);
      expect(await cancel(owner, saved.id)).toMatchObject({
        status: 409,
        body: { code: 'already_cancelled' },
      });
      expect(await cancel(owner, other.id, key)).toMatchObject({
        status: 422,
        body: { code: 'key_reused' },
      });
      expect(await shelf(owner, rice)).toMatchObject({ quantity: 10_000 });
    });

    it('is for its own branch, and for people with the switch', async () => {
      const owner = await shop();
      const saved = await buy(
        owner,
        draft(await supplier(owner), [line(await item(owner))], 129_800),
      );
      const second = await addBranch(owner);
      expect(await cancel(second, saved.id)).toMatchObject({
        status: 409,
        body: { code: 'other_branch' },
      });
      const seesCosts: Permission[] = ['purchases.enter', 'items.view', 'items.view_cost'];
      expect((await cancel(await staff(owner, seesCosts), saved.id)).status).toBe(403);
      const trusted = await staff(owner, [...seesCosts, 'purchases.cancel']);
      expect((await cancel(trusted, saved.id)).status).toBe(201);
    });
  });

  describe('who sees what (`04` #14)', () => {
    it('shows staff without the cost switch only what they typed, at their own branch', async () => {
      const owner = await shop();
      const from = await supplier(owner);
      const rice = await item(owner);
      const theirs = await buy(owner, draft(from, [line(rice)], 129_800));
      const buyer = await staff(owner, ['purchases.enter', 'purchases.cancel', 'items.view']);
      const mine = await buy(buyer, draft(from, [line(rice)], 129_800));
      const ids = async (caller: Caller, query = '') =>
        (await call<PurchaseListPage>('GET', `/purchases${query}`, caller)).body.purchases.map(
          ({ id }) => id,
        );
      expect(await ids(buyer)).toEqual([mine.id]);
      expect(await ids(buyer, '?branch=all')).toEqual([mine.id]);
      expect((await call('GET', `/purchases/${theirs.id}`, buyer)).status).toBe(404);
      expect((await cancel(buyer, theirs.id)).status).toBe(404);
      const seesCosts: Caller = {
        ...buyer,
        permissions: [...buyer.permissions, 'items.view_cost'],
      };
      expect(await ids(seesCosts)).toEqual([mine.id, theirs.id]);
      const second = await addBranch(owner);
      expect(await ids({ ...seesCosts, branchId: second.branchId })).toEqual([]);
      const stranger = await shop();
      expect((await call('GET', `/purchases/${theirs.id}`, stranger)).status).toBe(404);
      expect(await ids(stranger)).toEqual([]);
    });
  });

  describe('the list', () => {
    it('filters by supplier, bill date, branch and text, newest first', async () => {
      const owner = await shop();
      const gupta = await supplier(owner);
      const mandi = await supplier(owner, { name: 'Mandi', gstin: null });
      const second = await addBranch(owner);
      const rice = await item(owner);
      const a = await buy(owner, draft(gupta, [line(rice)], 129_800, { billNumber: 'A_1' }));
      const b = await buy(
        owner,
        draft(mandi, [line(rice)], 110_000, { billNumber: 'AX1', billDate: '2026-12-01' }),
      );
      const c = await buy(second, draft(gupta, [line(rice)], 129_800, { billNumber: 'C' }));
      await cancel(owner, a.id);
      const ids = async (query: string) =>
        (await call<PurchaseListPage>('GET', `/purchases${query}`, owner)).body.purchases.map(
          ({ id }) => id,
        );
      expect(await ids('')).toEqual([c.id, b.id, a.id]);
      expect(await ids(`?supplier=${mandi.id}`)).toEqual([b.id]);
      expect(await ids('?from=2026-12-02')).toEqual([c.id, a.id]);
      expect(await ids('?to=2026-12-01')).toEqual([b.id]);
      expect(await ids(`?branch=${second.branchId}`)).toEqual([c.id]);
      expect(await ids('?q=a_1')).toEqual([a.id]);
      expect(await ids('?q=mand')).toEqual([b.id]);
      const [last] = (await call<PurchaseListPage>('GET', '/purchases?q=a_1', owner)).body
        .purchases;
      expect(last).toMatchObject({
        cancelled: true,
        unpaidPaise: 129_800,
        supplierName: gupta.name,
      });
    });

    it('pages without missing or repeating an entry', async () => {
      const owner = await shop();
      const from = await supplier(owner, { gstin: null });
      const rice = await item(owner);
      for (let index = 0; index < 31; index += 1) {
        await buy(owner, draft(from, [line(rice)], 110_000));
      }
      const first = (await call<PurchaseListPage>('GET', '/purchases', owner)).body;
      expect(first.purchases).toHaveLength(30);
      const rest = (
        await call<PurchaseListPage>('GET', `/purchases?after=${first.next ?? ''}`, owner)
      ).body;
      expect(rest).toMatchObject({ next: null });
      const all = [...first.purchases, ...rest.purchases].map(({ id }) => id);
      expect(new Set(all).size).toBe(31);
    });
  });
});
