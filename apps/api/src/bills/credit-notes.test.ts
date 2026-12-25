// Integration test on a throwaway PostgreSQL (ADR 0013), over real HTTP with a clock the test
// moves: returns and credit notes (P1.16; `02` #15, #37-#42; ADR 0051). After every test both
// ledgers must still add up, in every shop the test made.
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
  priceCreditNote,
  type BillDetailView,
  type BillListPage,
  type CreditNoteView,
  type ItemStockView,
  type ItemView,
  type MovementPage,
  type Permission,
  type ProfitWidget,
  type ReturnOptionsView,
  type SavedBillView,
  type UdhaarLedgerView,
  type UdhaarSummaryView,
  type UdhaarWidget,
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
/** Every item here sells at ₹100 a unit and cost ₹60, unless a test says otherwise. */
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
type Scheme = 'regular' | 'composition' | 'unregistered';
interface Line {
  item: ItemView;
  quantity?: number;
  packId?: string;
  price?: number;
  discount?: Body;
}
interface Sale {
  /** Paid in cash unless told how. */
  payments?: Body[];
  customerId?: string;
  placeOfSupply?: string;
  billDiscount?: Body;
}
/** A credit note, or a refusal with its code. */
type Answer = CreditNoteView & { code?: string };

describe('returns and credit notes', () => {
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

  /** A new shop, without GST unless told, and its owner. */
  async function shop(scheme: Scheme = 'unregistered'): Promise<Caller> {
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
        gstStatus: scheme,
        email: `return-${tag}@example.com`,
        password: 'correct horse battery',
      },
      { 'x-forwarded-for': `10.3.${String(++signups)}.1` },
    );
    expect(created.status).toBe(201);
    const { businessId } = created.body;
    shops.push(businessId);
    if (scheme !== 'unregistered') {
      await rows(`update branches set gstin = '27ABCDE1234F1Z0' where business_id = $1`, [
        businessId,
      ]);
    }
    const [owner] = await rows<{ id: string; branch_id: string }>(
      `select u.id, b.id as branch_id from users u join branches b using (business_id)
        where u.business_id = $1 and u.role = 'owner'`,
      [businessId],
    );
    return {
      businessId,
      userId: owner?.id ?? '',
      sessionId: '0190f0f0-0000-7000-8000-0000000000c2',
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
  ): Caller => ({ ...caller, branchId, role: 'staff', permissions });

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

  const pack = (overrides: Body): Body => ({
    id: null,
    unitCode: 'bag',
    unitId: null,
    size: 25_000,
    sellingPrice: 200_000,
    mrp: null,
    soldAsPack: true,
    boughtAsPack: true,
    ...overrides,
  });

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

  /** The request that saves these lines, at the total the server itself works out. */
  async function draft(caller: Caller, lines: Line[], sale: Sale = {}): Promise<Body> {
    const body = {
      billKey: crypto.randomUUID(),
      priceList: 'retail',
      customerId: sale.customerId ?? null,
      placeOfSupplyStateCode: sale.placeOfSupply ?? '27',
      lines: lines.map((line) => ({
        itemId: line.item.id,
        packId: line.packId ?? null,
        quantityThousandths: line.quantity ?? 1_000,
        shownUnitPricePaise: line.price ?? line.item.sellingPrice,
        ...(line.discount && { discount: line.discount }),
      })),
      ...(sale.billDiscount && { billDiscount: sale.billDiscount }),
      payments: [{ mode: 'cash', amountPaise: 1 }],
      shownGrandTotalPaise: 1,
    };
    const asked = await call<{ grandTotalPaise: number }>('POST', '/bills', caller, body);
    expect(asked, JSON.stringify(asked.body)).toMatchObject({
      status: 409,
      body: { code: 'prices_changed', lines: [] },
    });
    const total = asked.body.grandTotalPaise;
    return {
      ...body,
      payments: sale.payments ?? [{ mode: 'cash', amountPaise: total }],
      shownGrandTotalPaise: total,
    };
  }

  async function sell(caller: Caller, lines: Line[], sale: Sale = {}): Promise<SavedBillView> {
    const body = await draft(caller, lines, sale);
    const saved = await call<SavedBillView>('POST', '/bills', caller, body);
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    return saved.body;
  }

  /** `units` of one item, all on the customer's udhaar. */
  const sellOnUdhaar = (caller: Caller, of: ItemView, customerId: string, units = 1) =>
    sell(caller, [{ item: of, quantity: units * 1_000 }], {
      customerId,
      payments: [{ mode: 'udhaar', amountPaise: units * PRICE }],
    });

  const options = async (caller: Caller, billId: string) =>
    (await call<ReturnOptionsView>('GET', `/bills/${billId}/return-options`, caller)).body;

  /** The request the box sends for these quantities, by line number: back on the shelf, in cash. */
  async function request(
    caller: Caller,
    billId: string,
    quantities: Record<number, number>,
    overrides: Body = {},
    toShelf = true,
  ): Promise<Body> {
    const returning = Object.entries(quantities).map(([no, back]) => [Number(no), back] as const);
    const { lines } = await options(caller, billId);
    return {
      requestKey: crypto.randomUUID(),
      lines: returning.map(([lineNo, quantityThousandths]) => ({
        lineNo,
        quantityThousandths,
        toShelf,
      })),
      reason: 'changed_mind',
      note: null,
      restMode: 'cash',
      reference: null,
      shownRefundPaise: priceCreditNote(lines, new Map(returning)).refundPaise,
      ...overrides,
    };
  }

  const send = (caller: Caller, billId: string, body: Body) =>
    call<Answer>('POST', `/bills/${billId}/credit-notes`, caller, body);

  async function giveBack(
    caller: Caller,
    billId: string,
    quantities: Record<number, number>,
    overrides: Body = {},
    toShelf = true,
  ): Promise<Answer> {
    const body = await request(caller, billId, quantities, overrides, toShelf);
    const answer = await send(caller, billId, body);
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    return answer.body;
  }

  const cancel = (caller: Caller, billId: string) =>
    call('POST', `/bills/${billId}/cancel`, caller, {
      requestKey: crypto.randomUUID(),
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

  /** What is owed: each unpaid entry's bill, due date and amount. */
  const unpaid = async (caller: Caller, customerId: string) => {
    const view = await ledger(caller, customerId);
    return view.unpaid.map((row) => [row.entry.billId, row.entry.dueDate, row.unpaidPaise]);
  };

  /** What is on the shelf at the caller's branch, and what it cost. */
  const shelf = async (caller: Caller, of: ItemView) => {
    const [row] = await rows<{ quantity: number; average: number | null }>(
      `select quantity::int, average_cost::int as average from item_stock
        where item_id = $1 and branch_id = $2`,
      [of.id, caller.branchId],
    );
    return { quantity: row?.quantity, averageCost: row?.average };
  };

  const movements = (caller: Caller) =>
    rows(
      `select item_id, kind, quantity::int, unit_cost::int, reason from stock_movements
        where business_id = $1 and kind in ('sale_return', 'adjustment') order by id`,
      [caller.businessId],
    );

  /** How many rows the returns of a shop left: credit notes, stock, udhaar and the log. */
  const traces = async (caller: Caller) => {
    const [count] = await rows<Record<string, number>>(
      `select (select count(*)::int from credit_notes where business_id = $1) as notes,
              (select count(*)::int from credit_note_lines where business_id = $1) as lines,
              (select count(*)::int from credit_note_refunds where business_id = $1) as refunds,
              (select count(*)::int from stock_movements
                where business_id = $1 and kind in ('sale_return', 'adjustment')) as movements,
              (select count(*)::int from udhaar_entries
                where business_id = $1 and kind = 'credit_note') as entries,
              (select count(*)::int from entry_log
                where business_id = $1 and action = 'credit_note.created') as logged`,
      [caller.businessId],
    );
    return count;
  };
  const NOTHING = { notes: 0, lines: 0, refunds: 0, movements: 0, entries: 0, logged: 0 };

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
    it('answers, stores and logs the credit note, and never touches the bill', async () => {
      const owner = await shop('regular');
      await rows(`update users set name = 'Asha' where id = $1`, [owner.userId]);
      await rows(
        `update businesses set invoice_prefix = 'ABC', bill_footer_note = 'Thank you' where id = $1`,
        [owner.businessId],
      );
      const rice = await item(owner, 100_000, {
        name: 'Rice',
        hindiName: 'चावल',
        sellingPrice: 11_800,
        gstRate: 1800,
        hsn: '1006',
      });
      const saved = await sell(owner, [{ item: rice, quantity: 3_000 }]);
      const stored = () =>
        Promise.all(
          ['bills', 'bill_lines', 'bill_payments'].map((table) =>
            rows(`select * from ${table} where business_id = $1 order by id`, [owner.businessId]),
          ),
        );
      const before = await stored();
      const bill = await detail(owner, saved.id);
      expect(bill).toMatchObject({ creditNotes: [], cancelBlock: null });
      expect(await options(owner, saved.id)).toEqual({
        billId: saved.id,
        billNumber: 'ABC/26-27/1',
        block: null,
        lines: [
          {
            lineNo: 1,
            itemName: 'Rice',
            itemHindiName: 'चावल',
            unit: 'kg',
            quantityThousandths: 3_000,
            returnedThousandths: 0,
            stockQuantity: 3_000,
            taxablePaise: 30_000,
            cgstPaise: 2_700,
            sgstPaise: 2_700,
            igstPaise: 0,
          },
        ],
        billUdhaarPaise: 0,
        creditedUdhaarPaise: 0,
        balancePaise: 0,
        hasCustomer: false,
      });

      clock.time = Date.parse('2026-12-27T06:30:00Z'); // two days on: a return has no day limit
      const answer = await send(
        owner,
        saved.id,
        await request(
          owner,
          saved.id,
          { 1: 1_000 },
          { restMode: 'upi', reference: 'UTR1', reason: 'other', note: 'Too much' },
        ),
      );
      const amounts = {
        taxablePaise: 10_000,
        cgstPaise: 900,
        sgstPaise: 900,
        igstPaise: 0,
        totalPaise: 11_800,
      };
      expect(answer).toEqual({
        status: 201,
        body: {
          id: answer.body.id,
          number: 'ABC/26-27/C1',
          billId: saved.id,
          billNumber: 'ABC/26-27/1',
          billDate: TODAY,
          document: 'tax_invoice',
          businessDate: '2026-12-27',
          createdAt: '2026-12-27T06:30:00.000Z',
          cashierName: 'Asha',
          seller: bill.seller,
          buyer: null,
          tax: 'cgst-sgst',
          placeOfSupplyStateCode: '27',
          reason: 'other',
          note: 'Too much',
          lines: [
            {
              lineNo: 1,
              itemName: 'Rice',
              itemHindiName: 'चावल',
              unit: 'kg',
              hsn: '1006',
              rateBasisPoints: 1800,
              quantityThousandths: 1_000,
              ...amounts,
            },
          ],
          ...amounts,
          roundOffPaise: 0,
          refundPaise: 11_800,
          refunds: [{ mode: 'upi', amountPaise: 11_800, reference: 'UTR1' }],
          language: 'en',
          footerNote: 'Thank you',
        },
      });

      expect(await stored()).toEqual(before);
      expect(await call('GET', `/credit-notes/${answer.body.id}`, owner)).toEqual({
        ...answer,
        status: 200,
      });
      expect(await detail(owner, saved.id)).toMatchObject({
        creditNotes: [
          {
            id: answer.body.id,
            number: 'ABC/26-27/C1',
            businessDate: '2026-12-27',
            refundPaise: 11_800,
          },
        ],
        cancelBlock: 'has_credit_notes',
      });
      expect((await options(owner, saved.id)).lines[0]?.returnedThousandths).toBe(1_000);
      expect(await shelf(owner, rice)).toEqual({ quantity: 98_000, averageCost: COST });
      expect(await traces(owner)).toEqual({
        ...NOTHING,
        notes: 1,
        lines: 1,
        refunds: 1,
        movements: 1,
        logged: 1,
      });
      expect(
        await rows(
          `select actor_id, branch_id, entity_type, entity_id, reason, after from entry_log
            where business_id = $1 and action = 'credit_note.created'`,
          [owner.businessId],
        ),
      ).toEqual([
        {
          actor_id: owner.userId,
          branch_id: owner.branchId,
          entity_type: 'credit_note',
          entity_id: answer.body.id,
          reason: 'other',
          after: {
            number: 'ABC/26-27/C1',
            billId: saved.id,
            billNumber: 'ABC/26-27/1',
            businessDate: '2026-12-27',
            lineCount: 1,
            taxablePaise: 10_000,
            refundPaise: 11_800,
            refunds: [{ mode: 'upi', amountPaise: 11_800, reference: 'UTR1' }],
            note: 'Too much',
          },
        },
      ]);
    });

    it('marks the bill in the list: none, part, then all', async () => {
      const owner = await shop();
      const rice = await item(owner);
      const saved = await sell(owner, [{ item: rice, quantity: 2_000 }, { item: rice }]);
      const untouched = await sell(owner, [{ item: rice }]);
      const returned = async () => {
        const { bills } = (await call<BillListPage>('GET', '/bills', owner)).body;
        expect(bills.find((bill) => bill.id === untouched.id)?.returned).toBe('none');
        return bills.find((bill) => bill.id === saved.id)?.returned;
      };
      expect(await returned()).toBe('none');
      await giveBack(owner, saved.id, { 1: 2_000 });
      expect(await returned()).toBe('part');
      await giveBack(owner, saved.id, { 2: 400 });
      expect(await returned()).toBe('part');
      await giveBack(owner, saved.id, { 2: 600 });
      expect(await returned()).toBe('all');
    });

    it('logs a reprint, and says when', async () => {
      const owner = await shop();
      const saved = await sell(owner, [{ item: await item(owner) }]);
      const note = await giveBack(owner, saved.id, { 1: 1_000 });
      const cashier = staff(owner, ['billing.sell']);
      expect(await call('POST', `/credit-notes/${note.id}/reprints`, cashier)).toEqual({
        status: 201,
        body: { reprintedAt: '2026-12-25T06:30:00.000Z' },
      });
      expect(
        await rows(
          `select entity_type, entity_id, branch_id, after from entry_log
            where business_id = $1 and action = 'credit_note.reprinted'`,
          [owner.businessId],
        ),
      ).toEqual([
        {
          entity_type: 'credit_note',
          entity_id: note.id,
          branch_id: owner.branchId,
          after: { number: note.number },
        },
      ]);
    });

    it('does all of it or none of it', async () => {
      const owner = await shop();
      const meena = await customer(owner);
      const rice = await item(owner);
      const saved = await sellOnUdhaar(owner, rice, meena);
      const body = await request(owner, saved.id, { 1: 1_000 });
      // The log row is the last thing written: make the database refuse it.
      await admin.pool.query(
        `create function refuse_log() returns trigger language plpgsql
           as $$ begin raise exception 'no log'; end $$;
         create trigger refuse_log before insert on entry_log for each row
           when (new.action = 'credit_note.created') execute function refuse_log()`,
      );
      try {
        expect((await send(owner, saved.id, body)).status).toBe(500);
      } finally {
        await admin.pool.query('drop function refuse_log() cascade');
      }
      expect(await traces(owner)).toEqual(NOTHING);
      expect((await shelf(owner, rice)).quantity).toBe(99_000);
      expect((await ledger(owner, meena)).balancePaise).toBe(PRICE);
      expect((await send(owner, saved.id, body)).status).toBe(201);
    });

    it('changes nothing in the answer to a late retry of the bill', async () => {
      const owner = await shop();
      const rice = await item(owner, 0);
      const body = await draft(owner, [{ item: rice, quantity: 2_000 }]);
      const first = await call<SavedBillView>('POST', '/bills', owner, body);
      expect(first.body.warnings).toEqual([{ itemId: rice.id, balanceAfter: -2_000 }]);
      await giveBack(owner, first.body.id, { 1: 500 }, {}, false);
      expect(await call('POST', '/bills', owner, body)).toEqual(first);
    });
  });

  describe('the amounts add up to the bill (ADR 0051)', () => {
    const KEYS = ['taxable', 'cgst', 'sgst', 'igst', 'total', 'round_off'];
    /** Line 1 is 3 kg, line 2 1.25 kg: awkward prices, so every share rounds. */
    const PARTS: Record<string, Record<number, number>[]> = {
      one: [{ 1: 3_000, 2: 1_250 }],
      two: [{ 1: 1_000 }, { 1: 2_000, 2: 1_250 }],
      three: [{ 1: 1_000, 2: 333 }, { 2: 500 }, { 1: 2_000, 2: 417 }],
    };
    const SCHEMES: [string, Scheme, string][] = [
      ['a regular shop', 'regular', '27'],
      ['a regular shop, to another state (IGST)', 'regular', '29'],
      ['a composition shop', 'composition', '27'],
      ['an unregistered shop', 'unregistered', '27'],
    ];
    const DISCOUNTS: [string, Body | undefined, Body | undefined][] = [
      ['no discount', undefined, undefined],
      ['a line discount', { kind: 'percent', basisPoints: 1_250 }, undefined],
      ['a bill discount', undefined, { kind: 'amount', paise: 1_111 }],
    ];

    it.each(
      SCHEMES.flatMap(([name, scheme, place]) =>
        DISCOUNTS.map(([with_, line, bill]) => ({ name, scheme, place, with_, line, bill })),
      ),
    )('for $name with $with_, in one, two and three returns', async (test) => {
      const owner = await shop(test.scheme);
      const goods = (price: number, gstRate: number) =>
        item(owner, 100_000, {
          sellingPrice: price,
          ...(test.scheme === 'regular' && { gstRate, hsn: '1006' }),
        });
      const [one, two] = [await goods(3_333, 500), await goods(9_999, 1800)];
      for (const parts of Object.values(PARTS)) {
        const saved = await sell(
          owner,
          [
            { item: one, quantity: 3_000, ...(test.line && { discount: test.line }) },
            { item: two, quantity: 1_250 },
          ],
          { placeOfSupply: test.place, ...(test.bill && { billDiscount: test.bill }) },
        );
        for (const [index, quantities] of parts.entries()) {
          expect((await options(owner, saved.id)).block).toBeNull();
          const note = await giveBack(owner, saved.id, quantities);
          expect(note.refundPaise % 100).toBe(0);
          expect((await detail(owner, saved.id)).creditNotes).toHaveLength(index + 1);
        }
        expect((await options(owner, saved.id)).block).toBe('all_returned');
        const [bill] = await rows(
          `select ${KEYS.map((key) => `${key}_paise::int as ${key}`).join(', ')},
                  grand_total_paise::int as refund from bills where id = $1`,
          [saved.id],
        );
        const [notes] = await rows(
          `select ${[...KEYS, 'refund'].map((key) => `sum(${key}_paise)::int as ${key}`).join(', ')}
             from credit_notes where bill_id = $1`,
          [saved.id],
        );
        expect(notes).toEqual(bill);
        if (test.place === '29') expect(bill?.igst).toBeGreaterThan(0);
        // Line by line too, and what the credit notes gave back is what they say.
        const amounts = ['taxable', 'cgst', 'sgst', 'igst', 'total'];
        expect(
          await rows(
            `select l.line_no from bill_lines l join credit_note_lines r on r.bill_line_id = l.id
              where l.bill_id = $1 group by l.id
             having ${amounts.map((key) => `sum(r.${key}_paise) <> l.${key}_paise`).join(' or ')}
                 or sum(r.quantity_thousandths) <> l.quantity_thousandths
                 or sum(r.stock_quantity) <> l.stock_quantity`,
            [saved.id],
          ),
        ).toEqual([]);
        const [given] = await rows<{ refund: number }>(
          `select sum(r.amount_paise)::int as refund from credit_note_refunds r
             join credit_notes n on n.id = r.credit_note_id where n.bill_id = $1`,
          [saved.id],
        );
        expect(given?.refund).toBe(bill?.refund);
      }
      expect((await shelf(owner, one)).quantity).toBe(100_000);
      expect((await shelf(owner, two)).quantity).toBe(100_000);
    });

    it("gives back the bill's price and GST, whatever the item costs now", async () => {
      const owner = await shop('regular');
      const rice = await item(owner, 100_000, {
        sellingPrice: 11_800,
        gstRate: 1800,
        hsn: '1006',
      });
      const saved = await sell(owner, [{ item: rice, quantity: 2_000 }]);
      await rows('update items set selling_price = 20000, gst_rate = 500 where id = $1', [rice.id]);
      expect(await giveBack(owner, saved.id, { 1: 1_000 })).toMatchObject({
        refundPaise: 11_800,
        cgstPaise: 900,
        sgstPaise: 900,
        lines: [{ rateBasisPoints: 1800 }],
      });
    });

    it('saves a return worth ₹0 that rounds to no stock, with no refund and no movement', async () => {
      const owner = await shop();
      const saffron = await item(owner, 1_000, {
        packs: [pack({ unitCode: 'g', size: 1, sellingPrice: 100 })],
      });
      const saved = await sell(owner, [
        { item: saffron, packId: saffron.packs[0]?.id ?? '', price: 100 },
      ]);
      const note = await giveBack(owner, saved.id, { 1: 400 }, { restMode: null });
      expect(note).toMatchObject({
        totalPaise: 40,
        roundOffPaise: -40,
        refundPaise: 0,
        refunds: [],
      });
      expect(await traces(owner)).toEqual({ ...NOTHING, notes: 1, lines: 1, logged: 1 });
      expect((await shelf(owner, saffron)).quantity).toBe(999);
      // The rest gives back the whole rupee and the whole gram.
      expect((await giveBack(owner, saved.id, { 1: 600 })).refundPaise).toBe(100);
      expect((await shelf(owner, saffron)).quantity).toBe(1_000);
    });
  });

  describe('where the refund goes (`02` #38)', () => {
    async function withCustomer() {
      const owner = await shop();
      return { owner, meena: await customer(owner), rice: await item(owner) };
    }

    it.each(['cash', 'upi', 'card'])('gives a cash bill back in %s', async (restMode) => {
      const { owner, meena, rice } = await withCustomer();
      const saved = await sell(owner, [{ item: rice, quantity: 2_000 }], { customerId: meena });
      expect((await giveBack(owner, saved.id, { 1: 1_000 }, { restMode })).refunds).toEqual([
        { mode: restMode, amountPaise: PRICE, reference: null },
      ]);
      expect(await ledger(owner, meena)).toMatchObject({ balancePaise: 0, entries: [] });
    });

    it('keeps a cash bill as an advance, if the customer wants', async () => {
      const { owner, meena, rice } = await withCustomer();
      const saved = await sell(owner, [{ item: rice, quantity: 2_000 }], { customerId: meena });
      const note = await giveBack(owner, saved.id, { 1: 1_000 }, { restMode: 'advance' });
      expect(note.refunds).toEqual([{ mode: 'advance', amountPaise: PRICE, reference: null }]);
      const after = await ledger(owner, meena);
      expect(after).toMatchObject({ balancePaise: -PRICE, unpaid: [] });
      expect(after.entries).toEqual([
        expect.objectContaining({
          kind: 'credit_note',
          amountPaise: -PRICE,
          balanceAfterPaise: -PRICE,
          billId: saved.id,
          billNumber: saved.number,
          creditNoteNumber: note.number,
          mode: null,
          dueDate: null,
          reason: null,
        }),
      ]);
    });

    it('comes off a bill all on udhaar, in as many returns as it takes', async () => {
      const { owner, meena, rice } = await withCustomer();
      const saved = await sellOnUdhaar(owner, rice, meena, 3);
      expect(await options(owner, saved.id)).toMatchObject({
        billUdhaarPaise: 3 * PRICE,
        creditedUdhaarPaise: 0,
        balancePaise: 3 * PRICE,
        hasCustomer: true,
      });
      // The rest mode is ignored when nothing is left to give, and may be left out.
      for (const [restMode, left] of [
        [null, 2],
        ['cash', 1],
      ] as const) {
        const note = await giveBack(owner, saved.id, { 1: 1_000 }, { restMode });
        expect(note.refunds).toEqual([{ mode: 'udhaar', amountPaise: PRICE, reference: null }]);
        expect(await unpaid(owner, meena)).toEqual([[saved.id, '2027-01-24', left * PRICE]]);
      }
      expect(await options(owner, saved.id)).toMatchObject({
        creditedUdhaarPaise: 2 * PRICE,
        balancePaise: PRICE,
      });
      await giveBack(owner, saved.id, { 1: 1_000 }, { restMode: null });
      expect(await ledger(owner, meena)).toMatchObject({ balancePaise: 0, unpaid: [] });
    });

    it('comes off what is left of a partly paid bill, and the rest is handed back', async () => {
      const { owner, meena, rice } = await withCustomer();
      const saved = await sellOnUdhaar(owner, rice, meena, 3);
      await pay(owner, meena, 2 * PRICE);
      expect((await giveBack(owner, saved.id, { 1: 2_000 })).refunds).toEqual([
        { mode: 'udhaar', amountPaise: PRICE, reference: null },
        { mode: 'cash', amountPaise: PRICE, reference: null },
      ]);
      expect(await ledger(owner, meena)).toMatchObject({ balancePaise: 0, unpaid: [] });
      // The last piece was paid for.
      expect((await giveBack(owner, saved.id, { 1: 1_000 })).refunds).toEqual([
        { mode: 'cash', amountPaise: PRICE, reference: null },
      ]);
      expect((await ledger(owner, meena)).balancePaise).toBe(0);
    });

    it('is handed back when the udhaar was fully paid', async () => {
      const { owner, meena, rice } = await withCustomer();
      const saved = await sellOnUdhaar(owner, rice, meena, 2);
      await pay(owner, meena, 2 * PRICE);
      expect((await giveBack(owner, saved.id, { 1: 1_000 })).refunds).toEqual([
        { mode: 'cash', amountPaise: PRICE, reference: null },
      ]);
      expect((await traces(owner))?.entries).toBe(0);
      expect(await ledger(owner, meena)).toMatchObject({ balancePaise: 0, unpaid: [] });
    });

    it('gives back an advance the bill used, in one entry with its udhaar', async () => {
      const { owner, meena, rice } = await withCustomer();
      await pay(owner, meena, 5_000);
      const saved = await sell(owner, [{ item: rice, quantity: 2_000 }], {
        customerId: meena,
        payments: [
          { mode: 'advance', amountPaise: 5_000 },
          { mode: 'udhaar', amountPaise: 15_000 },
        ],
      });
      const note = await giveBack(owner, saved.id, { 1: 2_000 }, { restMode: 'advance' });
      expect(note.refunds).toEqual([
        { mode: 'udhaar', amountPaise: 15_000, reference: null },
        { mode: 'advance', amountPaise: 5_000, reference: null },
      ]);
      const after = await ledger(owner, meena);
      expect(after).toMatchObject({ balancePaise: -5_000, unpaid: [] });
      expect(after.entries[0]).toMatchObject({ kind: 'credit_note', amountPaise: -20_000 });
      expect((await traces(owner))?.entries).toBe(1);
    });

    it('leaves a balance that belongs to other bills alone', async () => {
      const { owner, meena, rice } = await withCustomer();
      clock.time = Date.parse('2026-10-01T06:30:00Z');
      const old = await sellOnUdhaar(owner, rice, meena);
      clock.time = Date.parse(NOON);
      const paidInCash = await sell(owner, [{ item: rice, quantity: 2_000 }], {
        customerId: meena,
      });
      expect((await giveBack(owner, paidInCash.id, { 1: 1_000 })).refunds).toEqual([
        { mode: 'cash', amountPaise: PRICE, reference: null },
      ]);
      expect(await unpaid(owner, meena)).toEqual([[old.id, '2026-10-31', PRICE]]);
      // Kept as an advance instead, it pays the oldest bill, like any other payment.
      const half = { 1: 500 };
      await giveBack(owner, paidInCash.id, half, { restMode: 'advance' });
      expect(await unpaid(owner, meena)).toEqual([[old.id, '2026-10-31', PRICE / 2]]);
    });

    it('keeps the older bill the overdue one after a newer bill is returned', async () => {
      const { owner, meena, rice } = await withCustomer();
      clock.time = Date.parse('2026-10-01T06:30:00Z');
      const old = await sellOnUdhaar(owner, rice, meena);
      clock.time = Date.parse(NOON);
      const newer = await sellOnUdhaar(owner, rice, meena, 2);
      await giveBack(owner, newer.id, { 1: 1_000 });
      expect(await unpaid(owner, meena)).toEqual([
        [old.id, '2026-10-31', PRICE],
        [newer.id, '2027-01-24', PRICE],
      ]);
      await giveBack(owner, newer.id, { 1: 1_000 });
      expect(await unpaid(owner, meena)).toEqual([[old.id, '2026-10-31', PRICE]]);
      expect((await call<UdhaarSummaryView>('GET', '/udhaar/summary', owner)).body).toMatchObject({
        owedPaise: PRICE,
        overduePaise: PRICE,
        collected: { paise: 0, payments: 0 },
        reminders: [{ id: meena, oldestDueDate: '2026-10-31', daysLate: 55 }],
      });
      expect((await call<UdhaarWidget>('GET', '/dashboard/udhaar', owner)).body).toMatchObject({
        duePaise: PRICE,
        overduePaise: PRICE,
        collectedThisWeekPaise: 0,
      });
    });

    it('is split on the balance now, not on the one the box opened with', async () => {
      const { owner, meena, rice } = await withCustomer();
      const saved = await sellOnUdhaar(owner, rice, meena);
      const body = await request(owner, saved.id, { 1: 1_000 });
      await pay(owner, meena, 7_000);
      // The refund is the same, so nothing is refused; the answer says what to hand back.
      expect((await send(owner, saved.id, body)).body).toMatchObject({
        refundPaise: PRICE,
        refunds: [
          { mode: 'udhaar', amountPaise: 3_000 },
          { mode: 'cash', amountPaise: 7_000 },
        ],
      });
    });

    it('needs a mode for what is left, and a customer to keep an advance', async () => {
      const owner = await shop();
      const saved = await sell(owner, [{ item: await item(owner) }]);
      for (const [restMode, code] of [
        [null, 'rest_mode_required'],
        ['advance', 'customer_required'],
      ]) {
        const body = await request(owner, saved.id, { 1: 1_000 }, { restMode });
        expect(await send(owner, saved.id, body)).toMatchObject({ status: 422, body: { code } });
      }
      expect(await traces(owner)).toEqual(NOTHING);
    });
  });

  describe('the goods', () => {
    it('come back line by line: packs, loose, the same item twice; a service has none', async () => {
      const owner = await shop();
      const rice = await item(owner, 100_000, { packs: [pack({})] });
      const repair = await item(owner, 0, {
        kind: 'service',
        stockUnit: 'piece',
        purchasePrice: null,
      });
      const packId = rice.packs[0]?.id ?? '';
      const saved = await sell(owner, [
        { item: rice, packId, price: 200_000, quantity: 2_000 },
        { item: repair, quantity: 2_000 },
        { item: rice, quantity: 750 },
        { item: rice, quantity: 1_250 },
      ]);
      expect((await options(owner, saved.id)).lines.map((l) => [l.unit, l.stockQuantity])).toEqual([
        ['bag', 50_000],
        ['piece', null],
        ['kg', 750],
        ['kg', 1_250],
      ]);
      const profit = async () =>
        (await call<ProfitWidget>('GET', '/dashboard/profit', owner)).body.profit.current;
      expect((await profit()).uncostedSalesPaise).toBe(2 * PRICE);
      const note = await giveBack(owner, saved.id, { 1: 1_000, 2: 1_000, 3: 750, 4: 250 });
      expect(note.refundPaise).toBe(200_000 + PRICE + PRICE);
      expect(await movements(owner)).toEqual(
        [25_000, 750, 250].map((quantity) => ({
          item_id: rice.id,
          kind: 'sale_return',
          quantity,
          unit_cost: COST,
          reason: null,
        })),
      );
      expect((await shelf(owner, rice)).quantity).toBe(100_000 - 52_000 + 26_000);
      // The service's sale was never costed, so its return isn't either.
      expect((await profit()).uncostedSalesPaise).toBe(PRICE);
    });

    it('come back at the cost they left at, not at what the item costs now', async () => {
      const owner = await shop();
      const rice = await item(owner, 10_000);
      const saved = await sell(owner, [{ item: rice, quantity: 4_000 }]);
      // Goods came in dearer meanwhile (P2.1 will do this): 6 kg now average ₹90.
      await rows('update item_stock set average_cost = 9000 where item_id = $1', [rice.id]);
      await giveBack(owner, saved.id, { 1: 2_000 });
      // (6 kg × ₹90 + 2 kg × ₹60) ÷ 8 kg.
      expect(await shelf(owner, rice)).toEqual({ quantity: 8_000, averageCost: 8_250 });
    });

    it('come back at no cost when their cost was never known', async () => {
      const owner = await shop();
      const rice = await item(owner, 0, { purchasePrice: null });
      const saved = await sell(owner, [{ item: rice }]);
      await giveBack(owner, saved.id, { 1: 1_000 });
      expect(await shelf(owner, rice)).toEqual({ quantity: 0, averageCost: null });
    });

    it('are written off at once when damaged, in the same transaction', async () => {
      const owner = await shop();
      const rice = await item(owner);
      const saved = await sell(owner, [{ item: rice, quantity: 3_000 }]);
      const note = await giveBack(owner, saved.id, { 1: 1_000 }, { reason: 'faulty' }, false);
      expect(await shelf(owner, rice)).toEqual({ quantity: 97_000, averageCost: COST });
      const page = await call<MovementPage>('GET', `/items/${rice.id}/stock/movements`, owner);
      expect(page.body.movements.slice(0, 2)).toMatchObject([
        // The credit note's number, so the write-off can be traced.
        {
          kind: 'adjustment',
          quantity: -1_000,
          reason: 'damaged',
          note: note.number,
          value: -COST,
        },
        { kind: 'sale_return', quantity: 1_000, reason: null, value: COST },
      ]);
      expect(
        await rows(
          `select count(distinct xmin::text)::int as transactions, count(*)::int as rows
             from stock_movements where business_id = $1 and kind in ('sale_return', 'adjustment')`,
          [owner.businessId],
        ),
      ).toEqual([{ transactions: 1, rows: 2 }]);
    });

    it('are written off when damaged even while the shelf is below zero, without a word', async () => {
      const owner = await shop();
      await rows(`update businesses set negative_stock = 'warn' where id = $1`, [owner.businessId]);
      const rice = await item(owner, 0);
      const saved = await sell(owner, [{ item: rice, quantity: 3_000 }]);
      await rows(`update businesses set negative_stock = 'block' where id = $1`, [
        owner.businessId,
      ]);
      await giveBack(owner, saved.id, { 1: 1_000 }, {}, false);
      expect((await shelf(owner, rice)).quantity).toBe(-3_000);
    });

    it.each([
      ['archived', `archived_at = now()`],
      ['counted whole now', `stock_unit = 'piece'`],
      ['made a service', `kind = 'service', hsn = '998719'`],
    ])('come back, and are written off, for an item since %s', async (_, change) => {
      const owner = await shop();
      const rice = await item(owner);
      const saved = await sell(owner, [{ item: rice, quantity: 3_000 }]);
      await rows(`update items set ${change} where id = $1`, [rice.id]);
      expect((await options(owner, saved.id)).block).toBeNull();
      await giveBack(owner, saved.id, { 1: 1_500 });
      expect((await shelf(owner, rice)).quantity).toBe(98_500);
      await giveBack(owner, saved.id, { 1: 500 }, {}, false);
      expect((await shelf(owner, rice)).quantity).toBe(98_500);
      expect(await movements(owner)).toHaveLength(3);
    });

    it('clear the low-stock alert the sale raised, but not when they are written off', async () => {
      const owner = await shop();
      const rice = await item(owner, 10_000, {
        levels: [{ branchId: owner.branchId, lowStockLevel: 5_000 }],
      });
      const saved = await sell(owner, [{ item: rice, quantity: 6_000 }]);
      const open = async () =>
        (
          await rows('select 1 from alerts where business_id = $1 and cleared_at is null', [
            owner.businessId,
          ])
        ).length;
      expect(await open()).toBe(1);
      await giveBack(owner, saved.id, { 1: 3_000 }, {}, false);
      expect(await open()).toBe(1);
      await giveBack(owner, saved.id, { 1: 3_000 });
      expect(await open()).toBe(0);
    });

    it('are read at the stock page like any movement', async () => {
      const owner = await shop();
      const rice = await item(owner);
      const saved = await sell(owner, [{ item: rice }]);
      await giveBack(owner, saved.id, { 1: 1_000 });
      const view = await call<ItemStockView>('GET', `/items/${rice.id}/stock`, owner);
      expect(view.body.branches[0]).toMatchObject({ quantity: 100_000, averageCost: COST });
    });
  });

  describe('at the same time, and again', () => {
    it('gives the last piece to one of two counters, and tells the other how many are left', async () => {
      const owner = await shop();
      const [rice, dal] = [await item(owner), await item(owner)];
      const saved = await sell(owner, [{ item: rice }, { item: dal, quantity: 2_000 }]);
      const body = await request(owner, saved.id, { 1: 1_000, 2: 1_500 });
      const answers = await Promise.all([
        send(owner, saved.id, body),
        send(owner, saved.id, { ...body, requestKey: crypto.randomUUID() }),
      ]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
      expect(answers.find((answer) => answer.status === 409)?.body).toEqual({
        code: 'quantity_changed',
        lines: [
          { lineNo: 1, leftThousandths: 0 },
          { lineNo: 2, leftThousandths: 500 },
        ],
      });
      expect(await traces(owner)).toMatchObject({ notes: 1, movements: 2, logged: 1 });
      expect((await shelf(owner, rice)).quantity).toBe(100_000);
    });

    it('says the bill is all returned when the last piece was its last', async () => {
      const owner = await shop();
      const saved = await sell(owner, [{ item: await item(owner) }]);
      const body = await request(owner, saved.id, { 1: 1_000 });
      const answers = await Promise.all([
        send(owner, saved.id, body),
        send(owner, saved.id, { ...body, requestKey: crypto.randomUUID() }),
      ]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
      expect(answers.find((answer) => answer.status === 409)?.body).toEqual({
        code: 'all_returned',
      });
    });

    it('gives a retry the first answer, both at once or after midnight', async () => {
      const owner = await shop();
      const meena = await customer(owner);
      const saved = await sellOnUdhaar(owner, await item(owner), meena);
      const body = await request(owner, saved.id, { 1: 1_000 });
      const [one, two] = await Promise.all([
        send(owner, saved.id, body),
        send(owner, saved.id, body),
      ]);
      expect([one.status, two.status]).toEqual([201, 201]);
      expect(two.body).toEqual(one.body);
      clock.time = Date.parse('2026-12-26T06:30:00Z');
      expect(await send(owner, saved.id, body)).toEqual(one);
      expect(await traces(owner)).toEqual({
        notes: 1,
        lines: 1,
        refunds: 1,
        movements: 1,
        entries: 1,
        logged: 1,
      });
    });

    it('gives a retry the saved answer even once the bill could no longer be returned', async () => {
      const owner = await shop('regular');
      const rice = await item(owner, 100_000, { gstRate: 0, hsn: '1006' });
      const [whole, part] = [
        await sell(owner, [{ item: rice, quantity: 2_000 }]),
        await sell(owner, [{ item: rice, quantity: 2_000 }]),
      ];
      const saved: [string, Body, { status: number; body: Answer }][] = [];
      for (const [id, quantity] of [
        [whole.id, 2_000],
        [part.id, 1_000],
      ] as const) {
        const body = await request(owner, id, { 1: quantity });
        saved.push([id, body, await send(owner, id, body)]);
      }
      const before = await traces(owner);
      expect(before).toMatchObject({ notes: 2, movements: 2, logged: 2 });
      const retry = async (block: string, [id, body, first]: (typeof saved)[number]) => {
        expect(first.status).toBe(201);
        expect((await options(owner, id)).block).toBe(block);
        expect(await send(owner, id, body)).toEqual(first);
        // The same request with a new key is a new return, and refused.
        expect(await send(owner, id, { ...body, requestKey: crypto.randomUUID() })).toEqual({
          status: 409,
          body: { code: block },
        });
      };
      if (saved[0]) await retry('all_returned', saved[0]);
      clock.time = Date.parse('2027-11-30T18:30:00Z'); // 1 December: past the GST limit
      if (saved[1]) await retry('too_late', saved[1]);
      expect(await traces(owner)).toEqual(before);
      expect((await shelf(owner, rice)).quantity).toBe(99_000);
    });

    it('refuses a key used for another request or another bill, also when both arrive at once', async () => {
      const owner = await shop();
      const rice = await item(owner);
      const [first, second] = [
        await sell(owner, [{ item: rice, quantity: 2_000 }]),
        await sell(owner, [{ item: rice, quantity: 2_000 }]),
      ];
      const body = await request(owner, first.id, { 1: 1_000 });
      const answers = await Promise.all([
        send(owner, first.id, body),
        send(owner, second.id, body),
      ]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 422]);
      const refused = { status: 422, body: { code: 'key_reused' } };
      expect(answers.find((answer) => answer.status === 422)).toEqual(refused);
      for (const { id } of [first, second]) {
        expect(await send(owner, id, { ...body, reason: 'faulty' })).toEqual(refused);
      }
      expect((await traces(owner))?.notes).toBe(1);
    });

    it('lets either a return or a cancellation of one bill through, never both', async () => {
      const owner = await shop();
      const rice = await item(owner);
      for (let round = 0; round < 8; round += 1) {
        const saved = await sell(owner, [{ item: rice, quantity: 2_000 }]);
        const body = await request(owner, saved.id, { 1: 1_000 });
        const answers =
          round % 2 === 0
            ? await Promise.all([send(owner, saved.id, body), cancel(owner, saved.id)])
            : (await Promise.all([cancel(owner, saved.id), send(owner, saved.id, body)])).reverse();
        const [returned, cancelled] = answers;
        if (returned?.status === 201) {
          expect(cancelled).toEqual({ status: 409, body: { code: 'has_credit_notes' } });
        } else {
          expect(cancelled?.status).toBe(201);
          expect(returned).toEqual({ status: 409, body: { code: 'cancelled' } });
        }
      }
      const [count] = await rows<{ both: number }>(
        `select count(*)::int as both from credit_notes n
           join bill_cancellations c on c.bill_id = n.bill_id where n.business_id = $1`,
        [owner.businessId],
      );
      expect(count?.both).toBe(0);
    });

    it('never deadlocks with sales, payments and cancellations of the same goods', async () => {
      const owner = await shop();
      const meena = await customer(owner);
      const [rice, dal] = [await item(owner), await item(owner)];
      const sale: Sale = {
        customerId: meena,
        payments: [{ mode: 'udhaar', amountPaise: 2 * PRICE }],
      };
      const [returning, cancelling]: [SavedBillView, Body][][] = [[], []];
      const drafts: Body[] = [];
      for (let n = 0; n < 6; n += 1) {
        const one = await sell(owner, [{ item: rice }, { item: dal }], sale);
        returning?.push([one, await request(owner, one.id, { 1: 1_000, 2: 1_000 })]);
        cancelling?.push([await sell(owner, [{ item: dal }, { item: rice }], sale), {}]);
        drafts.push(await draft(owner, [{ item: dal }, { item: rice }], sale));
      }
      const answers = await Promise.all([
        ...(returning ?? []).map(([bill, body]) => send(owner, bill.id, body)),
        ...(cancelling ?? []).map(([bill]) => cancel(owner, bill.id)),
        ...drafts.map((body) => call('POST', '/bills', owner, body)),
      ]);
      expect(answers.map((answer) => answer.status)).toEqual(answers.map(() => 201));
      expect((await shelf(owner, rice)).quantity).toBe(94_000);
      expect((await shelf(owner, dal)).quantity).toBe(94_000);
      expect((await ledger(owner, meena)).balancePaise).toBe(6 * 2 * PRICE);

      // Payments change how a refund is split, so they race on their own.
      const more = await Promise.all(
        Array.from({ length: 6 }, () => sell(owner, [{ item: rice }, { item: dal }], sale)),
      );
      const bodies = await Promise.all(
        more.map((bill) => request(owner, bill.id, { 1: 1_000, 2: 1_000 })),
      );
      const raced = await Promise.all([
        ...more.map((bill, n) => send(owner, bill.id, bodies[n] ?? {})),
        ...more.map(() => pay(owner, meena, 1_000).then(() => ({ status: 201 }))),
      ]);
      expect(raced.map((answer) => answer.status)).toEqual(raced.map(() => 201));
      expect((await ledger(owner, meena)).balancePaise).toBe(6 * 2 * PRICE - 6 * 1_000);
    });
  });

  describe('the numbers', () => {
    it('are a series of their own per branch and year, with no gap after a refused return', async () => {
      const owner = await shop();
      await rows(`update businesses set invoice_prefix = 'ABC' where id = $1`, [owner.businessId]);
      const rice = await item(owner);
      const saved = await sell(owner, [{ item: rice, quantity: 9_000 }]);
      expect((await giveBack(owner, saved.id, { 1: 1_000 })).number).toBe('ABC/26-27/C1');
      // Refused at the very end, after its number was taken.
      const refused = await request(owner, saved.id, { 1: 1_000 }, { restMode: null });
      expect((await send(owner, saved.id, refused)).status).toBe(422);
      expect((await giveBack(owner, saved.id, { 1: 1_000 })).number).toBe('ABC/26-27/C2');
      expect((await sell(owner, [{ item: rice }])).number).toBe('ABC/26-27/2');

      // With a second branch both number with their codes, each from its own counter.
      const there = await addBranch(owner);
      const away = await sell(there, [{ item: rice, quantity: 2_000 }]);
      expect((await giveBack(there, away.id, { 1: 1_000 })).number).toBe('B2/26-27/C1');
      expect((await giveBack(owner, saved.id, { 1: 1_000 })).number).toBe('HO/26-27/C3');
      clock.time = Date.parse('2027-04-01T06:30:00Z');
      expect((await giveBack(owner, saved.id, { 1: 1_000 })).number).toBe('HO/27-28/C1');
    });

    it('stay unique when many are made at once', async () => {
      const owner = await shop();
      const rice = await item(owner);
      const bodies: [string, Body][] = [];
      for (let n = 0; n < 8; n += 1) {
        const { id } = await sell(owner, [{ item: rice }]);
        bodies.push([id, await request(owner, id, { 1: 1_000 })]);
      }
      const answers = await Promise.all(bodies.map(([id, body]) => send(owner, id, body)));
      expect(answers.map(({ body }) => body.number).sort()).toEqual(
        Array.from({ length: 8 }, (_, n) => `26-27/C${String(n + 1)}`),
      );
    });

    it("keep their label from another branch for the year, even with no bill of that year's", async () => {
      const owner = await shop();
      await rows(`update businesses set invoice_prefix = 'ABC' where id = $1`, [owner.businessId]);
      clock.time = Date.parse('2026-03-20T06:30:00Z');
      const saved = await sell(owner, [{ item: await item(owner), quantity: 2_000 }]);
      clock.time = Date.parse(NOON);
      expect((await giveBack(owner, saved.id, { 1: 1_000 })).number).toBe('ABC/26-27/C1');
      await rows(`update businesses set invoice_prefix = null where id = $1`, [owner.businessId]);
      const branch = (code: string) =>
        call('POST', '/branches', owner, {
          name: `Branch ${code}`,
          code,
          address: null,
          pinCode: null,
          stateCode: '27',
          gstin: null,
          drugLicence: null,
          fssai: null,
        });
      expect(await branch('ABC')).toEqual({ status: 409, body: { code: 'label_used_this_year' } });
      expect((await branch('ABD')).status).toBe(201);
    });
  });

  describe('who may, and when', () => {
    it.each([
      ['regular', true],
      ['composition', true],
      ['unregistered', false],
    ] as const)(
      'stops a %s shop after 30 November of the next year: %s (`02` #39)',
      async (scheme, stops) => {
        const owner = await shop(scheme);
        const rice = await item(owner, 100_000, {
          ...(scheme === 'regular' && { gstRate: 0, hsn: '1006' }),
        });
        const saved = await sell(owner, [{ item: rice, quantity: 3_000 }]);
        clock.time = Date.parse('2027-11-30T18:29:00Z'); // 23:59 in India
        expect((await options(owner, saved.id)).block).toBeNull();
        await giveBack(owner, saved.id, { 1: 1_000 });
        const body = await request(owner, saved.id, { 1: 1_000 });
        clock.time = Date.parse('2027-11-30T18:30:00Z'); // 1 December
        expect((await options(owner, saved.id)).block).toBe(stops ? 'too_late' : null);
        const answer = await send(owner, saved.id, body);
        expect(answer.status).toBe(stops ? 409 : 201);
        if (stops) expect(answer.body).toEqual({ code: 'too_late' });
      },
    );

    it('says why a bill is blocked, before the box is filled in', async () => {
      const owner = await shop();
      const there = await addBranch(owner);
      const rice = await item(owner);
      const cancelled = await sell(owner, [{ item: rice }]);
      const body = await request(owner, cancelled.id, { 1: 1_000 });
      expect((await options(there, cancelled.id)).block).toBe('other_branch');
      expect(await send(there, cancelled.id, body)).toEqual({
        status: 409,
        body: { code: 'other_branch' },
      });
      await cancel(owner, cancelled.id);
      expect((await options(owner, cancelled.id)).block).toBe('cancelled');
      expect(await send(owner, cancelled.id, body)).toEqual({
        status: 409,
        body: { code: 'cancelled' },
      });
      const all = await sell(owner, [{ item: rice }]);
      await giveBack(owner, all.id, { 1: 1_000 });
      expect((await options(owner, all.id)).block).toBe('all_returned');
      expect(await send(owner, all.id, body)).toEqual({
        status: 409,
        body: { code: 'all_returned' },
      });
      expect(await cancel(owner, all.id)).toEqual({
        status: 409,
        body: { code: 'has_credit_notes' },
      });
    });

    it('refuses what the bill does not have, with what it does', async () => {
      const owner = await shop();
      const [rice, soap] = [await item(owner), await item(owner, 10_000, { stockUnit: 'piece' })];
      const saved = await sell(owner, [
        { item: rice, quantity: 2_000 },
        { item: soap, quantity: 3_000 },
      ]);
      const good = await request(owner, saved.id, { 1: 1_000 });
      const line = (lineNo: number, quantityThousandths: number) => ({
        lineNo,
        quantityThousandths,
        toShelf: true,
      });
      const refused = async (overrides: Body) => send(owner, saved.id, { ...good, ...overrides });
      expect(await refused({ lines: [line(1, 1_000), line(3, 1_000)] })).toEqual({
        status: 422,
        body: { code: 'unknown_line', lineNo: 3 },
      });
      expect(await refused({ lines: [line(1, 2_001), line(2, 1_000)] })).toEqual({
        status: 409,
        body: { code: 'quantity_changed', lines: [{ lineNo: 1, leftThousandths: 2_000 }] },
      });
      expect(await refused({ lines: [line(2, 1_500)] })).toEqual({
        status: 422,
        body: { code: 'invalid_quantity', lineNo: 2, reason: 'whole_units_only' },
      });
      expect(await refused({ shownRefundPaise: PRICE + 100 })).toEqual({
        status: 409,
        body: { code: 'refund_changed', refundPaise: PRICE },
      });
      expect(await refused({ reason: 'other' })).toMatchObject({
        status: 400,
        body: { code: 'invalid_body', fields: { note: 'required' } },
      });
      expect(await traces(owner)).toEqual(NOTHING);
      expect((await send(owner, saved.id, good)).status).toBe(201);
    });

    it('needs the switch, which the owner always has (`02` #37)', async () => {
      const owner = await shop();
      const saved = await sell(owner, [{ item: await item(owner) }]);
      const body = await request(owner, saved.id, { 1: 1_000 });
      const cashier = staff(owner, ['billing.sell', 'billing.cancel']);
      const forbidden = { status: 403, body: { code: 'forbidden' } };
      expect(await call('GET', `/bills/${saved.id}/return-options`, cashier)).toMatchObject(
        forbidden,
      );
      expect(await send(cashier, saved.id, body)).toMatchObject(forbidden);
      expect(await traces(owner)).toEqual(NOTHING);
      const trusted = staff(owner, ['billing.sell', 'billing.return']);
      expect((await send(trusted, saved.id, body)).status).toBe(201);
    });

    it("hides another branch's bill and credit note from staff, not from the owner", async () => {
      const owner = await shop();
      const there = await addBranch(owner);
      const saved = await sell(owner, [{ item: await item(owner), quantity: 2_000 }]);
      const note = await giveBack(owner, saved.id, { 1: 1_000 });
      const body = await request(owner, saved.id, { 1: 1_000 });
      const cashier = staff(owner, ['billing.sell', 'billing.return'], there.branchId);
      const missing = { status: 404, body: { code: 'not_found' } };
      expect(await call('GET', `/bills/${saved.id}/return-options`, cashier)).toEqual(missing);
      expect(await send(cashier, saved.id, body)).toEqual(missing);
      expect(await call('GET', `/credit-notes/${note.id}`, cashier)).toEqual(missing);
      expect(await call('POST', `/credit-notes/${note.id}/reprints`, cashier)).toEqual(missing);
      expect((await call('GET', `/credit-notes/${note.id}`, there)).status).toBe(200);
      // Nor can they read a saved answer by sending its key.
      expect((await send(owner, saved.id, body)).status).toBe(201);
      expect(await send(cashier, saved.id, body)).toEqual({
        status: 422,
        body: { code: 'key_reused' },
      });
    });

    it("never finds another business's bill or credit note, or one that does not exist", async () => {
      const owner = await shop();
      const saved = await sell(owner, [{ item: await item(owner), quantity: 2_000 }]);
      const note = await giveBack(owner, saved.id, { 1: 1_000 });
      const body = await request(owner, saved.id, { 1: 1_000 });
      const stranger = await shop();
      const missing = { status: 404, body: { code: 'not_found' } };
      for (const id of [saved.id, crypto.randomUUID()]) {
        expect(await call('GET', `/bills/${id}/return-options`, stranger)).toEqual(missing);
        expect(await send(stranger, id, body)).toEqual(missing);
      }
      for (const id of [note.id, crypto.randomUUID()]) {
        expect(await call('GET', `/credit-notes/${id}`, stranger)).toEqual(missing);
        expect(await call('POST', `/credit-notes/${id}/reprints`, stranger)).toEqual(missing);
      }
      expect(await traces(stranger)).toEqual(NOTHING);
      expect((await traces(owner))?.notes).toBe(1);
    });
  });
});
