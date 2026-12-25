// Integration test on a throwaway PostgreSQL (ADR 0013), over real HTTP with a clock the test
// moves: cancelling a bill (P1.16; `02` #13, #35, #36; ADR 0051). After every test both ledgers
// must still add up, in every shop the test made.
import type { AddressInfo } from 'node:net';
import type { IncomingMessage, Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import {
  createDatabase,
  findStockMismatches,
  findUdhaarMismatches,
  withBusiness,
  type Database,
} from '@business-software/db';
import { startTestDatabase, type TestDatabase } from '@business-software/db/testing';
import {
  PERMISSIONS,
  type BillCancellationView,
  type BillDetailView,
  type BillListPage,
  type ItemStockView,
  type ItemView,
  type Permission,
  type SavedBillView,
  type UdhaarCustomersView,
  type UdhaarLedgerView,
  type UdhaarSummaryView,
} from '@business-software/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { hashToken } from '../auth/tokens.js';
import type { Caller, SessionResolver } from '../http/session.js';
import { FakeClock } from '../testing/browser.js';

const CSRF = 'csrf-token-for-tests';
/** Christmas noon in India. */
const NOON = '2026-12-25T06:30:00Z';
const TODAY = '2026-12-25';
/** Every item here sells at ₹100 a unit and cost ₹60. */
const PRICE = 10_000;
const COST = 6_000;

const headerSessions: SessionResolver = {
  resolve(request: IncomingMessage) {
    const header = request.headers['x-test-caller'];
    return Promise.resolve(typeof header === 'string' ? (JSON.parse(header) as Caller) : null);
  },
  recordActivity: () => Promise.resolve(),
};

type Body = Record<string, unknown>;
interface Line {
  item: ItemView;
  quantity?: number;
  packId?: string;
  price?: number;
}
type Cancelled = BillCancellationView & { code?: string };

describe('cancelling a bill', () => {
  let server: TestDatabase;
  let admin: Database;
  let runtime: Database;
  let app: INestApplication;
  let base: string;
  const clock = new FakeClock();
  let signups = 0;
  let shops: string[] = [];

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- a typed fetch helper
  async function call<T = Body>(
    method: string,
    path: string,
    caller: Caller | null,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: T }> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-csrf-token': CSRF,
        ...(caller && { 'x-test-caller': JSON.stringify(caller) }),
        ...headers,
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as T };
  }

  const rows = async <T extends Body>(text: string, values: unknown[]) =>
    (await admin.pool.query<T>(text, values)).rows;

  /** A new shop without GST, and its owner. */
  async function shop(): Promise<Caller> {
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
        email: `cancel-${tag}@example.com`,
        password: 'correct horse battery',
      },
      { 'x-forwarded-for': `10.2.${String(++signups)}.1` },
    );
    expect(created.status).toBe(201);
    const { businessId } = created.body;
    shops.push(businessId);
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

  const staff = (
    caller: Caller,
    permissions: Permission[],
    branchId = caller.branchId,
  ): Caller => ({
    ...caller,
    branchId,
    role: 'staff',
    permissions,
  });

  async function addBranch(owner: Caller): Promise<Caller> {
    const [branch] = await rows<{ id: string }>(
      `insert into branches (business_id, name, code, state_code)
       values ($1, 'Second', 'B2', '27') returning id`,
      [owner.businessId],
    );
    return { ...owner, branchId: branch?.id ?? '' };
  }

  /** An item with `opening` thousandths on the shelf at the caller's branch (none if 0). */
  async function item(caller: Caller, opening = 100_000, overrides: Body = {}): Promise<ItemView> {
    const made = await call<ItemView>('POST', '/items', caller, {
      kind: 'goods',
      name: `Item ${crypto.randomUUID().slice(0, 8)}`,
      hindiName: null,
      code: null,
      categoryId: null,
      brand: null,
      stockUnit: 'kg',
      sellingPrice: PRICE,
      wholesalePrice: null,
      purchasePrice: COST,
      mrp: null,
      priceIncludesTax: true,
      gstRate: null,
      hsn: null,
      packs: [],
      levels: [],
      barcodes: [],
      ...overrides,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    if (opening > 0) {
      const opened = await call('POST', `/items/${made.body.id}/stock/opening`, caller, {
        quantity: opening,
        requestKey: crypto.randomUUID(),
      });
      expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    }
    return made.body;
  }

  async function customer(caller: Caller): Promise<string> {
    const made = await call<{ id: string }>('POST', '/customers', caller, {
      name: 'Meena',
      phone: `1${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`,
      gstin: null,
      legalName: null,
      address: null,
      pinCode: null,
      stateCode: null,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body.id;
  }

  /** The request that saves these lines; paid in cash unless told how. */
  function draft(lines: Line[], payments?: Body[], customerId: string | null = null): Body {
    const total = lines.reduce(
      (sum, line) => sum + ((line.price ?? PRICE) * (line.quantity ?? 1_000)) / 1_000,
      0,
    );
    return {
      billKey: crypto.randomUUID(),
      priceList: 'retail',
      customerId,
      placeOfSupplyStateCode: '27',
      lines: lines.map((line) => ({
        itemId: line.item.id,
        packId: line.packId ?? null,
        quantityThousandths: line.quantity ?? 1_000,
        shownUnitPricePaise: line.price ?? PRICE,
      })),
      payments: payments ?? [{ mode: 'cash', amountPaise: total }],
      shownGrandTotalPaise: total,
    };
  }

  async function sell(
    caller: Caller,
    lines: Line[],
    payments?: Body[],
    customerId: string | null = null,
  ): Promise<SavedBillView> {
    const saved = await call<SavedBillView>(
      'POST',
      '/bills',
      caller,
      draft(lines, payments, customerId),
    );
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    return saved.body;
  }

  const cancel = (caller: Caller, billId: string, requestKey: string = crypto.randomUUID()) =>
    call<Cancelled>('POST', `/bills/${billId}/cancel`, caller, {
      requestKey,
      reason: 'Wrong item',
    });

  const pay = async (caller: Caller, customerId: string, amountPaise: number) => {
    const paid = await call('POST', '/udhaar/payments', caller, {
      requestKey: crypto.randomUUID(),
      customerId,
      amountPaise,
      mode: 'cash',
    });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  };

  const detail = async (caller: Caller, billId: string) =>
    (await call<BillDetailView>('GET', `/bills/${billId}`, caller)).body;

  const ledger = async (caller: Caller, customerId: string) =>
    (await call<UdhaarLedgerView>('GET', `/udhaar/customers/${customerId}`, caller)).body;

  /** What is on the shelf at the caller's branch, and what it cost. */
  const shelf = async (caller: Caller, of: ItemView) => {
    const view = await call<ItemStockView>('GET', `/items/${of.id}/stock`, caller);
    const branch = view.body.branches.find((row) => row.branchId === caller.branchId);
    return { quantity: branch?.quantity, averageCost: branch?.averageCost };
  };

  /** How many rows a cancellation left: its own, stock, udhaar and the log. */
  const traces = async (caller: Caller) => {
    const [count] = await rows<Record<string, number>>(
      `select (select count(*)::int from bill_cancellations where business_id = $1) as cancellations,
              (select count(*)::int from stock_movements
                where business_id = $1 and kind = 'sale_cancelled') as movements,
              (select count(*)::int from udhaar_entries
                where business_id = $1 and kind = 'bill_cancelled') as entries,
              (select count(*)::int from entry_log
                where business_id = $1 and action = 'bill.cancelled') as logged`,
      [caller.businessId],
    );
    return count;
  };
  const NOTHING = { cancellations: 0, movements: 0, entries: 0, logged: 0 };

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
        expect(await findUdhaarMismatches(tx)).toEqual([]);
      });
    }
  });

  afterAll(async () => {
    await app.close();
    await runtime.close();
    await admin.close();
    await server.stop();
  });

  describe('what it does', () => {
    it('puts the stock back, says what to hand back, logs it, and never touches the bill', async () => {
      const owner = await shop();
      await admin.pool.query(`update users set name = 'Asha' where id = $1`, [owner.userId]);
      const rice = await item(owner);
      const saved = await sell(
        owner,
        [{ item: rice, quantity: 2_500 }],
        [{ mode: 'cash', amountPaise: 25_000, tenderedPaise: 50_000 }],
      );
      const stored = () =>
        Promise.all(
          ['bills', 'bill_lines', 'bill_payments'].map((table) =>
            rows(`select * from ${table} where business_id = $1 order by id`, [owner.businessId]),
          ),
        );
      const before = await stored();
      expect(await detail(owner, saved.id)).toMatchObject({
        cancellation: null,
        cancelBlock: null,
      });

      clock.advance(60_000);
      const answer = await cancel(owner, saved.id);
      expect(answer).toEqual({
        status: 201,
        body: {
          businessDate: TODAY,
          cancelledAt: '2026-12-25T06:31:00.000Z',
          cancelledBy: 'Asha',
          reason: 'Wrong item',
          // Not the ₹500 note: ₹250 of it was change.
          handBack: [{ mode: 'cash', amountPaise: 25_000 }],
          udhaarPaise: 0,
          advancePaise: 0,
        },
      });

      expect(await stored()).toEqual(before);
      expect(await shelf(owner, rice)).toEqual({ quantity: 100_000, averageCost: COST });
      expect(await detail(owner, saved.id)).toMatchObject({
        number: saved.number,
        grandTotalPaise: 25_000,
        cancellation: answer.body,
        cancelBlock: 'already_cancelled',
      });
      expect(await traces(owner)).toEqual({
        ...NOTHING,
        cancellations: 1,
        movements: 1,
        logged: 1,
      });
      expect(
        await rows(
          `select actor_id, branch_id, entity_type, entity_id, reason, after from entry_log
            where business_id = $1 and action = 'bill.cancelled'`,
          [owner.businessId],
        ),
      ).toEqual([
        {
          actor_id: owner.userId,
          branch_id: owner.branchId,
          entity_type: 'bill',
          entity_id: saved.id,
          reason: 'Wrong item',
          after: {
            number: saved.number,
            businessDate: TODAY,
            grandTotalPaise: 25_000,
            udhaarPaise: 0,
            advancePaise: 0,
          },
        },
      ]);
    });

    it('marks it in the list, keeps its number, and still prints it again', async () => {
      const owner = await shop();
      const rice = await item(owner);
      const kept = await sell(owner, [{ item: rice }]);
      const wrong = await sell(owner, [{ item: rice }]);
      await cancel(owner, wrong.id);
      const next = await sell(owner, [{ item: rice }]);
      const { bills } = (await call<BillListPage>('GET', '/bills', owner)).body;
      expect(bills.map((bill) => [bill.id, bill.cancelled])).toEqual([
        [next.id, false],
        [wrong.id, true],
        [kept.id, false],
      ]);
      expect(next.number.endsWith('/3')).toBe(true);
      expect((await call('POST', `/bills/${wrong.id}/reprints`, owner)).status).toBe(201);
    });

    it('lists every money mode once, with the split payments of a mode added up', async () => {
      const owner = await shop();
      const meena = await customer(owner);
      await pay(owner, meena, 3_000);
      const rice = await item(owner);
      const saved = await sell(
        owner,
        [{ item: rice, quantity: 3_000 }],
        [
          { mode: 'cheque', amountPaise: 4_000, reference: '000123' },
          { mode: 'upi', amountPaise: 2_000, reference: 'UTR1' },
          { mode: 'udhaar', amountPaise: 9_000 },
          { mode: 'card', amountPaise: 5_000 },
          { mode: 'cash', amountPaise: 6_000, tenderedPaise: 10_000 },
          { mode: 'upi', amountPaise: 1_000, reference: 'UTR2' },
          { mode: 'advance', amountPaise: 3_000 },
        ],
        meena,
      );
      expect((await cancel(owner, saved.id)).body).toMatchObject({
        handBack: [
          { mode: 'cash', amountPaise: 6_000 },
          { mode: 'upi', amountPaise: 3_000 },
          { mode: 'card', amountPaise: 5_000 },
          { mode: 'cheque', amountPaise: 4_000 },
        ],
        udhaarPaise: 9_000,
        advancePaise: 3_000,
      });
      expect((await ledger(owner, meena)).balancePaise).toBe(-3_000);
      expect(await traces(owner)).toMatchObject({ entries: 1 });
    });

    it('says nothing new when the bill is saved again by a late retry', async () => {
      const owner = await shop();
      const rice = await item(owner, 0);
      await sell(owner, [{ item: rice, quantity: 5_000 }]);
      const body = draft([{ item: rice, quantity: 2_000 }]);
      const first = await call<SavedBillView>('POST', '/bills', owner, body);
      expect(first.body.warnings).toEqual([{ itemId: rice.id, balanceAfter: -7_000 }]);
      await cancel(owner, first.body.id);
      expect((await call('POST', '/bills', owner, body)).body).toEqual(first.body);
    });

    it('does all of it or none of it', async () => {
      const owner = await shop();
      const meena = await customer(owner);
      const rice = await item(owner);
      const saved = await sell(
        owner,
        [{ item: rice }],
        [{ mode: 'udhaar', amountPaise: PRICE }],
        meena,
      );
      // The log row is the last thing written: make the database refuse it.
      await admin.pool.query(
        `create function refuse_log() returns trigger language plpgsql
           as $$ begin raise exception 'no log'; end $$;
         create trigger refuse_log before insert on entry_log for each row
           when (new.action = 'bill.cancelled') execute function refuse_log()`,
      );
      try {
        expect((await cancel(owner, saved.id)).status).toBe(500);
      } finally {
        await admin.pool.query('drop function refuse_log() cascade');
      }
      expect(await traces(owner)).toEqual(NOTHING);
      expect((await shelf(owner, rice)).quantity).toBe(99_000);
      expect((await ledger(owner, meena)).balancePaise).toBe(PRICE);
      expect((await cancel(owner, saved.id)).status).toBe(201);
    });
  });

  describe("the customer's udhaar and advance", () => {
    it.each([
      ['unpaid', 0, 0],
      ['partly paid', 4_000, -4_000],
      ['fully paid', PRICE, -PRICE],
    ])('comes off when %s; what was paid stays as an advance (`03` #6)', async (_, paid, left) => {
      const owner = await shop();
      const meena = await customer(owner);
      const rice = await item(owner);
      const saved = await sell(
        owner,
        [{ item: rice }],
        [{ mode: 'udhaar', amountPaise: PRICE }],
        meena,
      );
      if (paid > 0) await pay(owner, meena, paid);
      expect((await cancel(owner, saved.id)).body).toMatchObject({
        handBack: [],
        udhaarPaise: PRICE,
        advancePaise: 0,
      });
      const after = await ledger(owner, meena);
      expect(after).toMatchObject({ balancePaise: left, unpaid: [] });
      expect(after.entries[0]).toMatchObject({
        kind: 'bill_cancelled',
        amountPaise: -PRICE,
        balanceAfterPaise: left,
        billId: saved.id,
        billNumber: saved.number,
        mode: null,
        dueDate: null,
        reason: null,
      });
    });

    it('gives back the advance the bill used, and one entry for advance and udhaar together', async () => {
      const owner = await shop();
      const meena = await customer(owner);
      await pay(owner, meena, 15_000);
      const rice = await item(owner);
      const onAdvance = await sell(
        owner,
        [{ item: rice }],
        [{ mode: 'advance', amountPaise: PRICE }],
        meena,
      );
      expect((await cancel(owner, onAdvance.id)).body).toMatchObject({
        handBack: [],
        udhaarPaise: 0,
        advancePaise: PRICE,
      });
      expect((await ledger(owner, meena)).balancePaise).toBe(-15_000);

      const both = await sell(
        owner,
        [{ item: rice, quantity: 2_000 }],
        [
          { mode: 'advance', amountPaise: 15_000 },
          { mode: 'udhaar', amountPaise: 5_000 },
        ],
        meena,
      );
      expect((await ledger(owner, meena)).balancePaise).toBe(5_000);
      await cancel(owner, both.id);
      const after = await ledger(owner, meena);
      expect(after).toMatchObject({ balancePaise: -15_000, unpaid: [] });
      expect(after.entries[0]).toMatchObject({ kind: 'bill_cancelled', amountPaise: -20_000 });
    });

    it('keeps the older bill the overdue one after a newer bill is cancelled', async () => {
      const owner = await shop();
      const meena = await customer(owner);
      const rice = await item(owner);
      const udhaar = [{ mode: 'udhaar', amountPaise: PRICE }];
      clock.time = Date.parse('2026-10-01T06:30:00Z');
      const old = await sell(owner, [{ item: rice }], udhaar, meena);
      clock.time = Date.parse(NOON);
      const wrong = await sell(owner, [{ item: rice }], udhaar, meena);
      await cancel(owner, wrong.id);

      const after = await ledger(owner, meena);
      expect(after.balancePaise).toBe(PRICE);
      expect(
        after.unpaid.map((row) => [row.entry.billId, row.entry.dueDate, row.unpaidPaise]),
      ).toEqual([[old.id, '2026-10-31', PRICE]]);
      const list = await call<UdhaarCustomersView>('GET', '/udhaar/customers', owner);
      expect(list.body.customers[0]).toMatchObject({ oldestDueDate: '2026-10-31' });
      const summary = await call<UdhaarSummaryView>('GET', '/udhaar/summary', owner);
      expect(summary.body).toMatchObject({
        owedPaise: PRICE,
        overduePaise: PRICE,
        collected: { paise: 0, payments: 0 },
        reminders: [{ id: meena, oldestDueDate: '2026-10-31', daysLate: 55 }],
      });
      // The dashboard's udhaar widget works it out the same way.
      expect((await call('GET', '/dashboard/owner/udhaar', owner)).body).toMatchObject({
        duePaise: PRICE,
        overduePaise: PRICE,
      });
    });
  });

  describe('the goods', () => {
    it('come back line by line: packs, loose, the same item twice; a service has none', async () => {
      const owner = await shop();
      const rice = await item(owner, 50_000, {
        packs: [
          {
            id: null,
            unitCode: 'bag',
            unitId: null,
            size: 25_000,
            sellingPrice: 200_000,
            mrp: null,
            soldAsPack: true,
            boughtAsPack: true,
          },
        ],
      });
      const repair = await item(owner, 0, {
        kind: 'service',
        stockUnit: 'piece',
        purchasePrice: null,
      });
      const packId = rice.packs[0]?.id ?? '';
      const saved = await sell(owner, [
        { item: rice, packId, price: 200_000 },
        { item: repair },
        { item: rice, quantity: 750 },
        { item: rice, quantity: 1_250 },
      ]);
      expect((await shelf(owner, rice)).quantity).toBe(23_000);
      expect((await cancel(owner, saved.id)).status).toBe(201);
      expect(await shelf(owner, rice)).toEqual({ quantity: 50_000, averageCost: COST });
      expect(
        await rows(
          `select item_id, quantity::int, unit_cost::int, value::int, business_date::text, bill_id
             from stock_movements where business_id = $1 and kind = 'sale_cancelled' order by id`,
          [owner.businessId],
        ),
      ).toEqual(
        [25_000, 750, 1_250].map((quantity) => ({
          item_id: rice.id,
          quantity,
          unit_cost: COST,
          value: (quantity * COST) / 1_000,
          business_date: TODAY,
          bill_id: saved.id,
        })),
      );
    });

    it('come back at the cost they left at, not at what the item costs now', async () => {
      const owner = await shop();
      const rice = await item(owner, 10_000);
      const saved = await sell(owner, [{ item: rice, quantity: 4_000 }]);
      // Goods came in dearer meanwhile (P2.1 will do this): 6 kg now average ₹90.
      await admin.pool.query('update item_stock set average_cost = 9000 where item_id = $1', [
        rice.id,
      ]);
      await cancel(owner, saved.id);
      // (6 kg × ₹90 + 4 kg × ₹60) ÷ 10 kg.
      expect(await shelf(owner, rice)).toEqual({ quantity: 10_000, averageCost: 7_800 });
    });

    it('come back at no cost when their cost was never known', async () => {
      const owner = await shop();
      const rice = await item(owner, 0, { purchasePrice: null });
      const saved = await sell(owner, [{ item: rice }]);
      expect((await cancel(owner, saved.id)).status).toBe(201);
      expect(await shelf(owner, rice)).toEqual({ quantity: 0, averageCost: null });
    });

    it('come back for an item archived since', async () => {
      const owner = await shop();
      const rice = await item(owner);
      const saved = await sell(owner, [{ item: rice }]);
      expect((await call('POST', `/items/${rice.id}/archive`, owner)).status).toBe(200);
      expect((await cancel(owner, saved.id)).status).toBe(201);
      expect((await shelf(owner, rice)).quantity).toBe(100_000);
    });

    it('clear the low-stock alert the sale raised, in the same transaction', async () => {
      const owner = await shop();
      const rice = await item(owner, 10_000, {
        levels: [{ branchId: owner.branchId, lowStockLevel: 5_000 }],
      });
      const saved = await sell(owner, [{ item: rice, quantity: 6_000 }]);
      const alerts = () =>
        rows<{ open: boolean; same: boolean }>(
          `select a.cleared_at is null as open,
                  exists (select 1 from bill_cancellations c where c.xmin = a.xmin) as same
             from alerts a where a.business_id = $1`,
          [owner.businessId],
        );
      expect(await alerts()).toEqual([{ open: true, same: false }]);
      await cancel(owner, saved.id);
      expect(await alerts()).toEqual([{ open: false, same: true }]);
    });
  });

  describe('at the same time, and again', () => {
    /** A bill with stock and udhaar to undo. */
    async function toCancel() {
      const owner = await shop();
      const meena = await customer(owner);
      const rice = await item(owner);
      const saved = await sell(
        owner,
        [{ item: rice }],
        [{ mode: 'udhaar', amountPaise: PRICE }],
        meena,
      );
      return { owner, meena, rice, saved };
    }
    const ONCE = { cancellations: 1, movements: 1, entries: 1, logged: 1 };

    it('lets one of two people cancel a bill, and tells the other it is done', async () => {
      const { owner, meena, rice, saved } = await toCancel();
      const answers = await Promise.all([cancel(owner, saved.id), cancel(owner, saved.id)]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
      expect(answers.find((answer) => answer.status === 409)?.body).toMatchObject({
        code: 'already_cancelled',
      });
      expect(await traces(owner)).toEqual(ONCE);
      expect((await shelf(owner, rice)).quantity).toBe(100_000);
      expect((await ledger(owner, meena)).balancePaise).toBe(0);
      expect(await cancel(owner, saved.id)).toMatchObject({
        status: 409,
        body: { code: 'already_cancelled' },
      });
    });

    it('gives a retry the first answer, both at once or after midnight', async () => {
      const { owner, saved } = await toCancel();
      const key = crypto.randomUUID();
      const [one, two] = await Promise.all([
        cancel(owner, saved.id, key),
        cancel(owner, saved.id, key),
      ]);
      expect([one.status, two.status]).toEqual([201, 201]);
      expect(two.body).toEqual(one.body);
      clock.time = Date.parse('2026-12-26T06:30:00Z');
      expect(await cancel(owner, saved.id, key)).toEqual(one);
      expect(await traces(owner)).toEqual(ONCE);
    });

    it('refuses a key already used for another bill, also when both arrive at once', async () => {
      const { owner, rice, saved } = await toCancel();
      const other = await sell(owner, [{ item: rice }]);
      const key = crypto.randomUUID();
      const answers = await Promise.all([
        cancel(owner, saved.id, key),
        cancel(owner, other.id, key),
      ]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 422]);
      expect(answers.find((answer) => answer.status === 422)?.body).toMatchObject({
        code: 'key_reused',
      });
      const third = await sell(owner, [{ item: rice }]);
      expect(await cancel(owner, third.id, key)).toMatchObject({
        status: 422,
        body: { code: 'key_reused' },
      });
      expect(await traces(owner)).toMatchObject({ cancellations: 1 });
    });

    it('never deadlocks with sales and payments of the same goods and customer', async () => {
      const owner = await shop();
      const meena = await customer(owner);
      const [rice, dal] = [await item(owner), await item(owner)];
      const udhaar = [{ mode: 'udhaar', amountPaise: 2 * PRICE }];
      const wrong: SavedBillView[] = [];
      for (let n = 0; n < 6; n += 1) {
        wrong.push(await sell(owner, [{ item: rice }, { item: dal }], udhaar, meena));
      }
      await Promise.all([
        ...wrong.map(async (bill) => {
          const answer = await cancel(owner, bill.id);
          expect(answer.status, JSON.stringify(answer.body)).toBe(201);
        }),
        ...wrong.map(() => sell(owner, [{ item: dal }, { item: rice }], udhaar, meena)),
        ...wrong.map(() => pay(owner, meena, 1_000)),
      ]);
      // Six bills cancelled, six made: as if the first six never were.
      expect((await shelf(owner, rice)).quantity).toBe(94_000);
      expect((await shelf(owner, dal)).quantity).toBe(94_000);
      expect((await ledger(owner, meena)).balancePaise).toBe(6 * 2 * PRICE - 6 * 1_000);
    });
  });

  describe('who may, and when', () => {
    it('stops at midnight in India: Return items does it after that (`02` #35)', async () => {
      const owner = await shop();
      const rice = await item(owner);
      clock.time = Date.parse('2026-12-25T18:29:00Z'); // 23:59 in India
      const saved = await sell(owner, [{ item: rice }]);
      expect((await detail(owner, saved.id)).cancelBlock).toBeNull();
      clock.time = Date.parse('2026-12-25T18:30:00Z'); // 00:00 on the 26th
      expect((await detail(owner, saved.id)).cancelBlock).toBe('not_today');
      expect(await cancel(owner, saved.id)).toMatchObject({
        status: 409,
        body: { code: 'not_today' },
      });
      expect(await traces(owner)).toEqual(NOTHING);
    });

    it("needs the bill's own branch: the owner is told so, staff can't see it", async () => {
      const owner = await shop();
      const there = await addBranch(owner);
      const rice = await item(owner);
      const saved = await sell(owner, [{ item: rice }]);
      expect((await detail(there, saved.id)).cancelBlock).toBe('other_branch');
      expect(await cancel(there, saved.id)).toMatchObject({
        status: 409,
        body: { code: 'other_branch' },
      });
      const cashier = staff(owner, ['billing.sell', 'billing.cancel'], there.branchId);
      const key = crypto.randomUUID();
      expect(await cancel(cashier, saved.id, key)).toMatchObject({
        status: 404,
        body: { code: 'not_found' },
      });
      expect(await traces(owner)).toEqual(NOTHING);
      // Nor can they read the answer once it is cancelled, by sending the same key.
      expect((await cancel(owner, saved.id, key)).status).toBe(201);
      expect((await cancel(cashier, saved.id, key)).status).toBe(404);
    });

    it('needs the switch, which the owner always has (`02` #13)', async () => {
      const owner = await shop();
      const rice = await item(owner);
      const saved = await sell(owner, [{ item: rice }]);
      expect(await cancel(staff(owner, ['billing.sell']), saved.id)).toMatchObject({
        status: 403,
        body: { code: 'forbidden' },
      });
      expect(await traces(owner)).toEqual(NOTHING);
      expect(
        (await cancel(staff(owner, ['billing.sell', 'billing.cancel']), saved.id)).status,
      ).toBe(201);
    });

    it("never finds another business's bill, or one that does not exist", async () => {
      const owner = await shop();
      const rice = await item(owner);
      const saved = await sell(owner, [{ item: rice }]);
      const stranger = await shop();
      for (const billId of [saved.id, crypto.randomUUID()]) {
        expect(await cancel(stranger, billId)).toMatchObject({
          status: 404,
          body: { code: 'not_found' },
        });
      }
      expect(await traces(owner)).toEqual(NOTHING);
      expect((await detail(owner, saved.id)).cancellation).toBeNull();
    });

    it('needs a reason', async () => {
      const owner = await shop();
      const rice = await item(owner);
      const saved = await sell(owner, [{ item: rice }]);
      expect(
        await call('POST', `/bills/${saved.id}/cancel`, owner, {
          requestKey: crypto.randomUUID(),
          reason: '  ',
        }),
      ).toMatchObject({
        status: 400,
        body: { code: 'invalid_body', fields: { reason: 'required' } },
      });
    });
  });
});
