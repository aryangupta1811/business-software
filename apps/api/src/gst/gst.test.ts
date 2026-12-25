// Integration test on a throwaway PostgreSQL (ADR 0013), over real HTTP with a clock the test
// moves: the GST summary and its Excel file (P1.17; `02` #18, `04` #12). Every answer is compared
// with the bills, credit notes and purchases as they were saved.
import type { AddressInfo } from 'node:net';
import type { IncomingMessage, Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { createDatabase, type Database } from '@business-software/db';
import { startTestDatabase, type TestDatabase } from '@business-software/db/testing';
import {
  PERMISSIONS,
  priceCreditNote,
  pricePurchase,
  STAFF_SWITCHES,
  type CreditNoteView,
  type GstSummaryView,
  type ItemView,
  type PurchaseView,
  type ReturnOptionsView,
  type SavedBillView,
  type SupplierView,
} from '@business-software/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { hashToken } from '../auth/tokens.js';
import { createRandom } from '../demo/prng.js';
import type { Caller, SessionResolver } from '../http/session.js';
import { FakeClock } from '../testing/browser.js';
import { readXlsx, type ReadCell } from '../testing/read-xlsx.js';

const CSRF = 'csrf-token-for-tests';
/** Christmas noon in India. */
const NOON = '2026-12-25T06:30:00Z';
/** Made up, with correct check digits: Maharashtra (two PANs) and Karnataka. */
const GSTIN = '27ABCDE1234F1Z0';
const KARNATAKA = '29ABCDE1234F1ZW';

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
}
interface Sale {
  customerId?: string;
  placeOfSupply?: string;
}

describe('the GST summary', () => {
  let server: TestDatabase;
  let admin: Database;
  let app: INestApplication;
  let base: string;
  const clock = new FakeClock();
  let signups = 0;

  const at = (instant: string) => {
    clock.time = Date.parse(instant);
  };

  const send = (method: string, path: string, caller: Caller | null, body?: unknown, from = '') =>
    fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-csrf-token': CSRF,
        ...(caller && { 'x-test-caller': JSON.stringify(caller) }),
        ...(from !== '' && { 'x-forwarded-for': from }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });

  /** A request that must succeed. */
  async function call<T>(method: string, path: string, caller: Caller, body?: unknown): Promise<T> {
    const response = await send(method, path, caller, body);
    const answer = (await response.json()) as T;
    expect(response.ok, `${path} ${JSON.stringify(answer)}`).toBe(true);
    return answer;
  }

  const rows = async <T extends Body>(text: string, values: unknown[]) =>
    (await admin.pool.query<T>(text, values)).rows;

  async function shop(scheme: Scheme = 'regular'): Promise<Caller> {
    const tag = crypto.randomUUID().slice(0, 8);
    const created = await send(
      'POST',
      '/signup',
      null,
      {
        businessName: `Shop & <${tag}>`,
        businessType: 'hardware',
        phone: '1000000000',
        stateCode: '27',
        gstStatus: scheme,
        email: `gst-${tag}@example.com`,
        password: 'correct horse battery',
      },
      `10.4.${String(++signups)}.1`,
    );
    expect(created.status).toBe(201);
    const { businessId } = (await created.json()) as { businessId: string };
    if (scheme !== 'unregistered') {
      await rows('update branches set gstin = $2 where business_id = $1', [businessId, GSTIN]);
    }
    const [owner] = await rows<{ id: string; branch_id: string }>(
      `select u.id, b.id as branch_id from users u join branches b using (business_id)
        where u.business_id = $1 and u.role = 'owner'`,
      [businessId],
    );
    return {
      businessId,
      userId: owner?.id ?? '',
      sessionId: '0190f0f0-0000-7000-8000-0000000000c3',
      branchId: owner?.branch_id ?? '',
      role: 'owner',
      permissions: PERMISSIONS,
      locked: false,
      csrfHash: hashToken(CSRF),
    };
  }

  async function addBranch(owner: Caller, gstin: string): Promise<Caller> {
    const [branch] = await rows<{ id: string }>(
      `insert into branches (business_id, name, code, state_code, gstin)
       values ($1, 'Second', 'B2', left($2, 2), $2) returning id`,
      [owner.businessId, gstin],
    );
    return { ...owner, branchId: branch?.id ?? '' };
  }

  const item = (caller: Caller, overrides: Body = {}) =>
    call<ItemView>('POST', '/items', caller, {
      kind: 'goods',
      name: `Item ${crypto.randomUUID().slice(0, 8)}`,
      hindiName: null,
      code: null,
      categoryId: null,
      brand: null,
      stockUnit: 'kg',
      sellingPrice: 11_800,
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

  async function customer(caller: Caller, overrides: Body = {}): Promise<string> {
    const made = await call<{ id: string }>('POST', '/customers', caller, {
      name: '=Gupta & Sons',
      phone: null,
      gstin: null,
      legalName: null,
      address: 'Shop 1, Main Road',
      pinCode: null,
      stateCode: '27',
      ...overrides,
    });
    return made.id;
  }

  async function sell(caller: Caller, lines: Line[], sale: Sale = {}): Promise<SavedBillView> {
    const body = {
      billKey: crypto.randomUUID(),
      priceList: 'retail',
      customerId: sale.customerId ?? null,
      placeOfSupplyStateCode: sale.placeOfSupply ?? '27',
      lines: lines.map((line) => ({
        itemId: line.item.id,
        packId: null,
        quantityThousandths: line.quantity ?? 1_000,
        shownUnitPricePaise: line.item.sellingPrice,
      })),
      payments: [{ mode: 'cash', amountPaise: 1 }],
      shownGrandTotalPaise: 1,
    };
    // The refusal says what the server itself makes of the bill.
    const asked = await send('POST', '/bills', caller, body);
    const { grandTotalPaise, ...rest } = (await asked.json()) as { grandTotalPaise: number };
    expect(asked.status, JSON.stringify(rest)).toBe(409);
    return call<SavedBillView>('POST', '/bills', caller, {
      ...body,
      payments: grandTotalPaise === 0 ? [] : [{ mode: 'cash', amountPaise: grandTotalPaise }],
      shownGrandTotalPaise: grandTotalPaise,
    });
  }

  async function giveBack(caller: Caller, billId: string, quantities: Record<number, number>) {
    const back = Object.entries(quantities).map(
      ([no, quantity]) => [Number(no), quantity] as const,
    );
    const options = await call<ReturnOptionsView>('GET', `/bills/${billId}/return-options`, caller);
    return call<CreditNoteView>('POST', `/bills/${billId}/credit-notes`, caller, {
      requestKey: crypto.randomUUID(),
      lines: back.map(([lineNo, quantityThousandths]) => ({
        lineNo,
        quantityThousandths,
        toShelf: true,
      })),
      reason: 'changed_mind',
      note: null,
      restMode: 'cash',
      reference: null,
      shownRefundPaise: priceCreditNote(options.lines, new Map(back)).refundPaise,
    });
  }

  const cancelBill = (caller: Caller, billId: string) =>
    call('POST', `/bills/${billId}/cancel`, caller, {
      requestKey: crypto.randomUUID(),
      reason: 'Wrong item',
    });

  const supplier = (caller: Caller, gstin: string | null) =>
    call<SupplierView>('POST', '/suppliers', caller, {
      name: 'Mehta Traders',
      phone: null,
      gstin,
      stateCode: gstin?.slice(0, 2) ?? '27',
      creditDays: 30,
    });

  /** 10 kg at ₹100 before 18% GST, with ₹50 of freight at 5% when asked. */
  async function buy(
    caller: Caller,
    from: SupplierView,
    of: ItemView,
    freight = false,
  ): Promise<PurchaseView> {
    const line = { quantityThousandths: 10_000, unitCostPaise: 10_000, rateBasisPoints: 1_800 };
    const otherCharges = freight ? { amountPaise: 5_000, rateBasisPoints: 500 } : null;
    const free = from.gstin === null;
    const { calculatedPaise } = pricePurchase({
      scheme: 'regular',
      tax: free ? 'none' : 'igst',
      pricesIncludeTax: false,
      lines: [{ ...line, stockQuantity: 10_000 }],
      otherCharges,
      billTotalPaise: 0,
    });
    return call<PurchaseView>('POST', '/purchases', caller, {
      requestKey: crypto.randomUUID(),
      supplierId: from.id,
      billNumber: `M-${crypto.randomUUID().slice(0, 8)}`,
      billDate: '2026-11-20',
      pricesIncludeTax: false,
      lines: [{ itemId: of.id, packId: null, freeThousandths: 0, ...line }],
      otherCharges,
      billTotalPaise: calculatedPaise,
      payments: [],
    });
  }

  const cancelPurchase = (caller: Caller, id: string) =>
    call('POST', `/purchases/${id}/cancel`, caller, {
      requestKey: crypto.randomUUID(),
      reason: 'Typed twice',
    });

  const summary = (caller: Caller, query = 'month=2026-12') =>
    call<GstSummaryView>('GET', `/gst/summary?${query}`, caller);

  /** The Excel file's sheets, each without its heading row. */
  async function download(caller: Caller, body: Body = { month: '2026-12' }) {
    const response = await send('POST', '/gst/export', caller, body);
    expect(response.status).toBe(200);
    const file = Buffer.from(await response.arrayBuffer());
    const sheets = readXlsx(file);
    return {
      response,
      sheets,
      list: (name: string): ReadCell[][] => (sheets.get(name) ?? []).slice(1),
    };
  }

  /** An amount cell as whole paise. */
  const paise = (cell: ReadCell | undefined) => Math.round(Number(cell) * 100);

  beforeAll(async () => {
    server = await startTestDatabase();
    admin = createDatabase(server.adminUrl, () => undefined);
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
    at(NOON);
  });

  afterAll(async () => {
    await app.close();
    await admin.close();
    await server.stop();
  });

  it('puts every kind of sale in its table, in the summary and in the file', async () => {
    const owner = await shop();
    const biscuits = await item(owner);
    const flour = await item(owner, { gstRate: 0, hsn: '0401', sellingPrice: 5_050 });
    const steel = await item(owner, { sellingPrice: 11_800_000, hsn: '730660' });
    const business = await customer(owner, { gstin: GSTIN, legalName: '=Gupta Sons LLP' });
    const visitor = await customer(owner, { name: 'Asha', stateCode: '29' });

    const b2b = await sell(owner, [{ item: biscuits }, { item: flour }], { customerId: business });
    await sell(owner, [{ item: biscuits, quantity: 2_000 }, { item: flour }]);
    await sell(owner, [{ item: biscuits }], { placeOfSupply: '29' });
    const b2cl = await sell(owner, [{ item: steel }], {
      customerId: visitor,
      placeOfSupply: '29',
    });
    const wrong = await sell(owner, [{ item: biscuits, quantity: 7_000 }]);
    await cancelBill(owner, wrong.id);
    const cdnr = await giveBack(owner, b2b.id, { 1: 500 });
    const cdnur = await giveBack(owner, b2cl.id, { 1: 10 });

    const view = await summary(owner);
    expect(view).toMatchObject({
      from: '2026-12-01',
      to: '2026-12-31',
      finished: false,
      gstin: GSTIN,
      gstStatus: 'regular',
      filesReturn: true,
      registrations: [{ gstin: GSTIN }],
    });
    const { sections } = view.report;
    expect(sections.b2b).toMatchObject({ taxablePaise: 10_000, cgstPaise: 900, sgstPaise: 900 });
    expect(sections.b2cl).toMatchObject({ taxablePaise: 10_000_000, igstPaise: 1_800_000 });
    expect(sections.b2cs).toMatchObject({ taxablePaise: 30_000, cgstPaise: 1_800 });
    expect(sections.nil.totalPaise).toBe(10_100);
    expect(sections.cdnr.totalPaise).toBe(5_900);
    expect(sections.cdnur.totalPaise).toBe(118_000);
    expect(view.report.b2cs.map((row) => [row.placeOfSupplyStateCode, row.totalPaise])).toEqual([
      ['27', 23_600],
      ['29', 11_800],
    ]);
    expect(view.report.taxInvoices).toMatchObject({ bills: 4, creditNotes: 2 });
    expect(view.documents).toEqual([
      { source: 'bill', from: '26-27/1', to: '26-27/5', total: 5, cancelled: 1 },
      { source: 'credit_note', from: '26-27/C1', to: '26-27/C2', total: 2, cancelled: 0 },
    ]);

    const { response, sheets, list } = await download(owner);
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="gst-${GSTIN}-2026-12-01-to-2026-12-31.xlsx"`,
    );
    expect([...sheets.keys()]).toEqual([
      'Summary',
      'B2B',
      'B2CL',
      'B2CS',
      'CDNR',
      'CDNUR',
      'HSN B2B',
      'HSN B2C',
      'Documents',
      'Purchases',
    ]);
    // 25 December 2026 is Excel's day 46381. The 0% line of the bill is in Table 8, not here.
    const place = '27-Maharashtra';
    const day = 46_381;
    expect(list('B2B')).toEqual([
      [GSTIN, '=Gupta Sons LLP', b2b.number, day, 169, place, 18, 100, 0, 9, 9, 118],
    ]);
    expect(list('B2CL')).toEqual([
      [null, 'Asha', b2cl.number, day, 118_000, '29-Karnataka', 18, 100_000, 18_000, 0, 0, 118_000],
    ]);
    expect(list('CDNR')).toEqual([
      [
        ...[GSTIN, '=Gupta Sons LLP', cdnr.number, day, 59, place, 18, 50, 0, 4.5, 4.5, 59],
        ...[b2b.number, day],
      ],
    ]);
    expect(list('CDNUR')[0]?.slice(2, 5)).toEqual([cdnur.number, day, 1_180]);
    // The code keeps its leading zero.
    expect(list('HSN B2B').map((row) => row.slice(0, 5))).toEqual([
      ['0401', 'KGS', 1, 0, 50.5],
      ['1905', 'KGS', 0.5, 18, 50],
    ]);
    expect(list('Documents')).toEqual(
      [
        ['Credit Note', '26-27/C1', '26-27/C2', 2, 0, 2],
        ['Invoices for outward supply', '26-27/1', '26-27/5', 5, 1, 4],
      ].reverse(),
    );
    const words = JSON.stringify(sheets.get('Summary'));
    expect(words).toContain('A chartered accountant should check this');
    expect(words).toContain('This period is not over yet');
  });

  it('counts a credit note in its own month, and leaves the finished month as it was', async () => {
    const owner = await shop();
    const biscuits = await item(owner);
    at('2026-11-30T10:00:00Z');
    const old = await sell(owner, [{ item: biscuits, quantity: 3_000 }]);
    at(NOON);
    const november = await summary(owner, 'month=2026-11');
    await giveBack(owner, old.id, { 1: 1_000 });

    expect(await summary(owner, 'month=2026-11')).toEqual(november);
    expect(november).toMatchObject({ finished: true });
    const december = await summary(owner);
    expect(december.report.b2cs).toMatchObject([{ rateBasisPoints: 1_800, totalPaise: -11_800 }]);
    expect(december.report.hsnB2c).toMatchObject([{ quantityThousandths: -1_000 }]);
    expect(december.report.taxInvoices).toMatchObject({ bills: 0, creditNotes: 1 });
    // The quarter has both.
    const quarter = await summary(owner, 'month=2026-12&span=quarter');
    expect(quarter).toMatchObject({ from: '2026-10-01', to: '2026-12-31' });
    expect(quarter.report.b2cs).toMatchObject([{ totalPaise: 23_600 }]);
    await download(owner, { month: '2026-12', span: 'quarter' });
  });

  it('ends a month at midnight in India', async () => {
    const owner = await shop();
    const biscuits = await item(owner);
    at('2026-11-30T18:29:59Z');
    await sell(owner, [{ item: biscuits }]);
    at('2026-11-30T18:30:00Z');
    await sell(owner, [{ item: biscuits }]);
    await sell(owner, [{ item: biscuits }]);
    expect((await summary(owner, 'month=2026-11')).documents).toMatchObject([
      { from: '26-27/1', to: '26-27/1', total: 1 },
    ]);
    expect(await summary(owner)).toMatchObject({
      documents: [{ from: '26-27/2', to: '26-27/3', total: 2 }],
      report: { taxInvoices: { bills: 2 } },
    });
  });

  it('adds branches with one GSTIN together and keeps another state apart', async () => {
    const owner = await shop();
    const biscuits = await item(owner);
    await sell(owner, [{ item: biscuits }]);
    const second = await addBranch(owner, GSTIN);
    await sell(owner, [{ item: biscuits }]);
    await sell(second, [{ item: biscuits }]);
    const one = await summary(second);
    expect(one.report.taxInvoices.bills).toBe(3);
    // The second branch changed the first one's numbers from a prefix to its code.
    expect(one.documents.map(({ total }) => total)).toEqual([1, 1, 1]);

    await rows(`update branches set state_code = '29', gstin = $2 where id = $1`, [
      second.branchId,
      KARNATAKA,
    ]);
    await sell(second, [{ item: biscuits }], { placeOfSupply: '29' });
    const other = await summary(second);
    expect(other.gstin).toBe(KARNATAKA);
    expect(other.registrations.map(({ gstin }) => gstin)).toEqual([GSTIN, KARNATAKA]);
    expect(other.report.taxInvoices.bills).toBe(1);
    // Within Karnataka, so not IGST; the three older bills keep the GSTIN they were printed with.
    expect(other.report.sections.b2cs).toMatchObject({ cgstPaise: 900, igstPaise: 0 });
    expect((await summary(second, `month=2026-12&gstin=${GSTIN}`)).report.taxInvoices.bills).toBe(
      3,
    );
  });

  it.each(['composition', 'unregistered'] as const)(
    'gives a %s shop its sales, documents and purchases, and no GST tables',
    async (scheme) => {
      const owner = await shop(scheme);
      const biscuits = await item(owner);
      const bill = await sell(owner, [{ item: biscuits, quantity: 1_505 }]);
      await giveBack(owner, bill.id, { 1: 505 });
      await buy(owner, await supplier(owner, GSTIN), biscuits);

      const view = await summary(owner);
      expect(view).toMatchObject({
        gstin: scheme === 'composition' ? GSTIN : null,
        filesReturn: false,
      });
      expect(view.report.taxInvoices.bills).toBe(0);
      expect(view.report.otherBills).toMatchObject({
        bills: 1,
        creditNotes: 1,
        totalPaise: 11_800,
        grandTotalPaise: 11_800,
      });
      expect(view.purchases.claimable.totalPaise).toBe(0);
      expect(view.purchases.notClaimable.totalPaise).toBe(118_000);

      const { sheets, list } = await download(owner);
      expect([...sheets.keys()]).toEqual(['Summary', 'Documents', 'Purchases']);
      expect(list('Purchases')[0]?.[9]).toBe('Cannot be claimed');
    },
  );

  it('keeps both kinds of bill when a shop joins GST in the middle of a month', async () => {
    const owner = await shop('composition');
    const biscuits = await item(owner);
    await sell(owner, [{ item: biscuits }]);
    await rows(`update businesses set gst_status = 'regular' where id = $1`, [owner.businessId]);
    await sell(owner, [{ item: biscuits }]);
    const { report, documents } = await summary(owner);
    expect(report.taxInvoices.bills).toBe(1);
    expect(report.otherBills.bills).toBe(1);
    expect(report.sections.b2cs.totalPaise).toBe(11_800);
    expect(documents).toMatchObject([{ total: 2 }]);
    await download(owner);
  });

  it('gives an empty month a file, for a nil return', async () => {
    const owner = await shop();
    const view = await summary(owner, 'month=2026-06');
    expect(view.report.taxInvoices).toMatchObject({ bills: 0, totalPaise: 0 });
    expect(view.documents).toEqual([]);
    const { sheets, list } = await download(owner, { month: '2026-06' });
    expect(sheets.size).toBe(10);
    expect(list('B2B')).toEqual([]);
  });

  it('registers purchases by bill and rate, and takes a later cancellation off its own month', async () => {
    const owner = await shop();
    const biscuits = await item(owner);
    const mehta = await supplier(owner, KARNATAKA);
    const mandi = await supplier(owner, null);
    at('2026-11-28T06:30:00Z');
    const early = await buy(owner, mehta, biscuits, true);
    const typo = await buy(owner, mehta, biscuits);
    await cancelPurchase(owner, typo.id);
    const november = await summary(owner, 'month=2026-11');
    expect(november.purchases).toMatchObject({
      bills: 1,
      cancelled: 0,
      claimable: { taxablePaise: 105_000, igstPaise: 18_250, totalPaise: 123_250 },
    });
    const { list } = await download(owner, { month: '2026-11' });
    // 28 and 20 November 2026. Freight is at its own rate.
    const facts = ['Purchase', 46_354, KARNATAKA, 'Mehta Traders', '29-Karnataka'];
    const bill = [early.billNumber, 46_346, 1_232.5];
    const place = [november.registrations[0]?.branchNames[0], 'May be claimed'];
    expect(list('Purchases')).toEqual([
      [...facts, ...bill, ...place, 5, 50, 2.5, 0, 0, 52.5],
      [...facts, ...bill, ...place, 18, 1_000, 180, 0, 0, 1_180],
    ]);

    at(NOON);
    await cancelPurchase(owner, early.id);
    await buy(owner, mandi, biscuits);
    expect(await summary(owner, 'month=2026-11')).toEqual({ ...november, finished: true });
    const december = await summary(owner);
    expect(december.purchases).toMatchObject({
      bills: 1,
      cancelled: 1,
      claimable: { taxablePaise: 100_000 - 105_000, igstPaise: -18_250 },
    });
    const later = await download(owner);
    expect(later.list('Purchases').map((row) => [row[0], row[10], row[15]])).toEqual([
      ['Cancelled', 5, -52.5],
      ['Cancelled', 18, -1_180],
      ['Purchase', 0, 1_000],
    ]);
  });

  it('adds up to the saved bills and credit notes in a random shop, sheet by sheet', async () => {
    const owner = await shop();
    const seed = Math.floor(Math.random() * 1e9);
    const random = createRandom(seed);
    const next = (max: number) => random.int(0, max - 1);
    const goods: ItemView[] = [];
    for (const gstRate of [0, 25, 300, 500, 1_800, 4_000]) {
      const hsn = String(1000 + next(3));
      const sellingPrice = 1 + next(gstRate === 1_800 ? 9_000_000 : 40_000);
      goods.push(await item(owner, { gstRate, hsn, sellingPrice }));
    }
    const buyers = [
      await customer(owner, { gstin: KARNATAKA, stateCode: '29', legalName: 'Gupta Sons LLP' }),
      await customer(owner, { name: 'Asha', stateCode: '29' }),
    ];
    at('2026-11-30T06:30:00Z');
    for (let n = 0; n < 60; n += 1) {
      if (n === 15) at(NOON);
      const lines = goods
        .filter(() => next(3) === 0)
        .map((of) => ({ item: of, quantity: 1 + next(4_000) }));
      if (lines.length === 0) continue;
      const customerId = buyers[next(2)] ?? '';
      const bill = await sell(owner, lines, {
        customerId,
        placeOfSupply: next(2) === 0 ? '27' : '29',
      });
      if (next(8) === 0) await cancelBill(owner, bill.id);
      else if (next(3) === 0) {
        // A November bill's goods may come back in December.
        if (n < 15 && next(2) === 0) at(NOON);
        await giveBack(owner, bill.id, { 1: 1 + next(lines[0]?.quantity ?? 1) });
        if (n < 15) at('2026-11-30T06:30:00Z');
      }
    }

    for (const month of ['2026-11', '2026-12']) {
      const what = `${month}, seed ${String(seed)}`;
      const [saved] = await rows<Record<'taxable' | 'igst' | 'cgst' | 'total' | 'rupees', string>>(
        `select coalesce(sum(s * taxable_paise), 0) as taxable, coalesce(sum(s * igst_paise), 0) as igst,
           coalesce(sum(s * cgst_paise), 0) as cgst, coalesce(sum(s * total_paise), 0) as total,
           coalesce(sum(s * paid), 0) as rupees
         from (
           select 1 as s, taxable_paise, igst_paise, cgst_paise, total_paise,
             grand_total_paise as paid from bills b
           where business_id = $1 and to_char(business_date, 'YYYY-MM') = $2
             and not exists (select 1 from bill_cancellations c where c.bill_id = b.id)
           union all
           select -1, taxable_paise, igst_paise, cgst_paise, total_paise, refund_paise
           from credit_notes
           where business_id = $1 and to_char(business_date, 'YYYY-MM') = $2
         ) documents`,
        [owner.businessId, month],
      );
      const { report } = await summary(owner, `month=${month}`);
      expect(report.taxInvoices, what).toMatchObject({
        taxablePaise: Number(saved?.taxable),
        igstPaise: Number(saved?.igst),
        cgstPaise: Number(saved?.cgst),
        totalPaise: Number(saved?.total),
        grandTotalPaise: Number(saved?.rupees),
      });
      // The same from the file's own cells: every table, credit notes taken off, plus Table 8.
      const { list } = await download(owner, { month });
      const last = (name: string) =>
        list(name).reduce((sum, row) => sum + paise(row[name === 'B2CS' ? 6 : 11]), 0);
      const tables = last('B2B') + last('B2CL') + last('B2CS') - last('CDNR') - last('CDNUR');
      expect(tables + report.sections.nil.totalPaise, what).toBe(Number(saved?.total));
      const hsn = [...list('HSN B2B'), ...list('HSN B2C')];
      expect(
        hsn.reduce((sum, row) => sum + paise(row[8]), 0),
        what,
      ).toBe(Number(saved?.total));
    }
    // About 60 bills one after another: 17 seconds alone, longer beside the other suites.
  }, 90_000);

  it('refuses to answer when a bill differs from its lines', async () => {
    const owner = await shop();
    await sell(owner, [{ item: await item(owner) }]);
    await rows(
      `update bills set taxable_paise = taxable_paise + 100, total_paise = total_paise + 100,
         grand_total_paise = grand_total_paise + 100 where business_id = $1`,
      [owner.businessId],
    );
    expect((await send('GET', '/gst/summary?month=2026-12', owner)).status).toBe(500);
    expect((await send('POST', '/gst/export', owner, { month: '2026-12' })).status).toBe(500);
    expect(
      await rows(`select 1 from entry_log where business_id = $1 and action = 'gst.exported'`, [
        owner.businessId,
      ]),
    ).toEqual([]);
  });

  it('is the owner’s alone, of their own shop, and each download is logged', async () => {
    const owner = await shop();
    await sell(owner, [{ item: await item(owner) }]);
    const staff: Caller = {
      ...owner,
      role: 'staff',
      permissions: ['session.own', ...STAFF_SWITCHES.map(({ permission }) => permission)],
    };
    expect((await send('GET', '/gst/summary?month=2026-12', staff)).status).toBe(403);
    expect((await send('POST', '/gst/export', staff, { month: '2026-12' })).status).toBe(403);
    const stranger = await shop();
    expect((await summary(stranger)).report.taxInvoices.bills).toBe(0);

    await download(owner, { month: '2026-12', gstin: 'none' });
    expect(
      await rows<{ after: Body }>(
        `select after from entry_log where business_id = $1 and action = 'gst.exported'`,
        [owner.businessId],
      ),
    ).toEqual([{ after: { from: '2026-12-01', to: '2026-12-31', gstin: null } }]);
  });

  it('refuses a period that has not started, and a query it does not know', async () => {
    const owner = await shop();
    const status = async (query: string) => {
      const response = await send('GET', `/gst/summary?${query}`, owner);
      return [response.status, ((await response.json()) as { code?: string }).code];
    };
    expect(await status('month=2027-01')).toEqual([422, 'future_period']);
    expect(await status('month=2026-13')).toEqual([400, 'invalid_body']);
    expect(await status('month=2026-12&gstin=27AAAAA0000A1Z0')).toEqual([400, 'invalid_body']);
  });
});
