// Integration test on a throwaway PostgreSQL (ADR 0013), over real HTTP with a clock the test
// moves: every number on the dashboard (P2.9, P2.10; Module 08). One business per concern keeps
// each figure checkable by hand: sales and profit (08 #1, #2, #6-#8), payments, udhaar (`03` #13),
// low stock, attendance, top items, the layout (#12), the branches next to each other (#4), a
// staff login's own numbers and what the owner's switches add (#10, #11).
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { createDatabase, type Database } from '@business-software/db';
import { startTestDatabase, type TestDatabase } from '@business-software/db/testing';
import {
  calculateBill,
  cartToBillInput,
  DASHBOARD_WIDGETS,
  linePrice,
  priceCreditNote,
  salaryTotals,
  STAFF_SWITCHES,
  type AttendancePerson,
  type AttendanceWidget,
  type BillListPage,
  type BranchesWidget,
  type CartLine,
  type CatalogueEntry,
  type CatalogueView,
  type ItemPage,
  type ItemView,
  type MySalesWidget,
  type PaymentsWidget,
  type ProfitWidget,
  type ReturnOptionsView,
  type SalaryMonthView,
  type SalaryWidget,
  type SalesWidget,
  type StockWidget,
  type TopItemsWidget,
  type UdhaarSummaryView,
  type UdhaarWidget,
} from '@business-software/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { Browser, FakeClock } from '../testing/browser.js';

const PASSWORD = 'correct horse battery';
const GSTIN = '27ABCDE1234F1Z0';
/** Wednesday 18 November 2026, 12:00 in India. */
const NOW = '2026-11-18T06:30:00Z';

type Scheme = 'regular' | 'composition' | 'unregistered';

interface Shop {
  owner: Browser;
  businessId: string;
  email: string;
  branchId: string;
  scheme: Scheme;
  items: Map<string, string>;
  catalogue: Map<string, CatalogueEntry>;
}

interface Staff {
  id: string;
  username: string;
  browser: Browser;
}

interface Line {
  item: string;
  /** Whole units of the item. */
  units: number;
}

describe('the owner dashboard', () => {
  let server: TestDatabase;
  let admin: Database;
  let app: INestApplication;
  let base: string;
  const clock = new FakeClock();
  let count = 0;

  const browser = () => {
    count += 1;
    return new Browser(base, `198.51.100.${String(count)}`);
  };

  /** The clock at `iso`, and the owner logged in again (the lock rule would shut a long gap). */
  async function at(shop: Shop, iso: string, browserOf = shop.owner) {
    clock.time = Date.parse(iso);
    const answer = await browserOf.call('POST', '/login', {
      email: shop.email,
      password: PASSWORD,
      branchId: shop.branchId,
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  }

  async function open(name: string, scheme: Scheme): Promise<Shop> {
    const owner = browser();
    const email = `${name}@example.com`;
    clock.time = Date.parse('2026-10-01T04:00:00Z');
    const signed = await owner.call('POST', '/signup', {
      businessName: `Shop ${name}`,
      businessType: 'kirana',
      phone: '1000000000',
      stateCode: '27',
      gstStatus: scheme,
      email,
      password: PASSWORD,
    });
    expect(signed.status).toBe(201);
    const { businessId } = signed.body as { businessId: string };
    const session = (await owner.session()).body as { branch: { id: string } };
    if (scheme === 'regular') {
      const settings = await owner.call('GET', '/settings');
      const { business } = settings.body as { business: Record<string, unknown> };
      const saved = await owner.call('PUT', '/settings/business', {
        ...business,
        address: 'Market Road, Pune',
        pinCode: '411005',
        gstin: GSTIN,
      });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    }
    return {
      owner,
      businessId,
      email,
      branchId: session.branch.id,
      scheme,
      items: new Map(),
      catalogue: new Map(),
    };
  }

  /** An item with its opening stock (units) and cost; `cost: null` leaves the cost unknown. */
  async function addItem(
    shop: Shop,
    spec: {
      key: string;
      price: number;
      gst?: number;
      cost: number | null;
      opening: number;
      level?: number;
      kind?: 'goods' | 'service';
      levels?: { branchId: string; lowStockLevel: number }[];
    },
  ) {
    const isService = spec.kind === 'service';
    const regular = shop.scheme === 'regular';
    const made = await shop.owner.call('POST', '/items', {
      kind: spec.kind ?? 'goods',
      name: spec.key,
      hindiName: null,
      code: null,
      categoryId: null,
      brand: null,
      stockUnit: 'piece',
      sellingPrice: spec.price,
      wholesalePrice: null,
      purchasePrice: spec.cost,
      mrp: null,
      priceIncludesTax: true,
      gstRate: regular ? (spec.gst ?? 0) : null,
      hsn: regular ? (isService ? '996812' : '1006') : null,
      packs: [],
      levels:
        spec.levels ??
        (spec.level === undefined
          ? []
          : [{ branchId: shop.branchId, lowStockLevel: spec.level * 1_000 }]),
      barcodes: [],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const { id } = made.body as unknown as ItemView;
    shop.items.set(spec.key, id);
    // No opening stock: the item's cost stays unknown, and a sale takes it below zero (warned).
    if (!isService && spec.opening > 0) {
      const opened = await shop.owner.call('POST', `/items/${id}/stock/opening`, {
        quantity: spec.opening * 1_000,
        unitCost: spec.cost,
        requestKey: crypto.randomUUID(),
      });
      expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    }
  }

  async function loadCatalogue(shop: Shop, who = shop.owner) {
    const view = (await who.call('GET', '/billing/catalogue')).body as unknown as CatalogueView;
    shop.catalogue = new Map(view.items.map((entry) => [entry.id, entry]));
  }

  /** A saved bill at `iso`, priced as the counter prices it. Answers the bill's total. */
  async function sell(
    shop: Shop,
    iso: string,
    lines: Line[],
    options: {
      payments?: { mode: string; amountPaise: number }[];
      customerId?: string;
      who?: Browser;
      /** A staff login sells, instead of the owner. */
      staff?: Staff;
    } = {},
  ): Promise<number> {
    const who = options.staff?.browser ?? options.who ?? shop.owner;
    if (options.staff === undefined) await at(shop, iso, who);
    else await staffAt(options.staff, iso);
    await loadCatalogue(shop, who);
    const cart: CartLine[] = lines.map((line) => {
      const item = shop.catalogue.get(shop.items.get(line.item) ?? '');
      if (item === undefined || item.archived) throw new Error(`No item ${line.item}`);
      return {
        itemId: item.id,
        packId: null,
        quantityThousandths: line.units * 1_000,
        shownUnitPricePaise: linePrice(item, null, 'retail'),
      };
    });
    const total = calculateBill(
      cartToBillInput(
        { priceList: 'retail', placeOfSupplyStateCode: '27', lines: cart },
        { scheme: shop.scheme, supplierStateCode: '27', catalogue: shop.catalogue },
      ),
    ).grandTotalPaise;
    const saved = await who.call('POST', '/bills', {
      billKey: crypto.randomUUID(),
      priceList: 'retail',
      customerId: options.customerId ?? null,
      placeOfSupplyStateCode: '27',
      lines: cart,
      payments: options.payments?.map((p) => ({ ...p })) ?? [{ mode: 'cash', amountPaise: total }],
      shownGrandTotalPaise: total,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    return total;
  }

  /** The newest bill's id. */
  async function newestBill(shop: Shop) {
    const page = await shop.owner.call('GET', '/bills');
    return (page.body as unknown as BillListPage).bills[0]?.id ?? '';
  }

  /** The owner takes `units` of the bill's first line back now, refunded in `restMode`. */
  async function takeBack(shop: Shop, billId: string, units: number, restMode: 'cash' | 'upi') {
    const options = (await shop.owner.call('GET', `/bills/${billId}/return-options`))
      .body as unknown as ReturnOptionsView;
    const priced = priceCreditNote(options.lines, new Map([[1, units * 1_000]]));
    const answer = await shop.owner.call('POST', `/bills/${billId}/credit-notes`, {
      requestKey: crypto.randomUUID(),
      lines: [{ lineNo: 1, quantityThousandths: units * 1_000, toShelf: true }],
      reason: 'changed_mind',
      note: null,
      restMode,
      reference: null,
      shownRefundPaise: priced.refundPaise,
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  }

  /** A second branch, and the owner's browser on a computer in it. */
  async function addBranch(shop: Shop, name: string, code: string) {
    const made = await shop.owner.call('POST', '/branches', {
      name,
      code,
      address: shop.scheme === 'regular' ? 'Station Road, Pune' : null,
      pinCode: shop.scheme === 'regular' ? '411001' : null,
      stateCode: '27',
      gstin: shop.scheme === 'regular' ? GSTIN : null,
      drugLicence: null,
      fssai: null,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const { id } = made.body as unknown as { id: string };
    const there = browser();
    const login = await there.call('POST', '/login', {
      email: shop.email,
      password: PASSWORD,
      branchId: id,
    });
    expect(login.status, JSON.stringify(login.body)).toBe(200);
    return { id, owner: there };
  }

  /** A staff login on the computer `counter` is on, in a browser of its own. */
  async function addStaff(shop: Shop, username: string, permissions?: string[]): Promise<Staff> {
    const made = await shop.owner.call('POST', '/staff', {
      name: username,
      homeBranchId: shop.branchId,
      joiningDate: '2026-01-01',
      username,
      password: PASSWORD,
      ownerPassword: PASSWORD,
      ...(permissions !== undefined && { permissions }),
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const { id } = made.body as unknown as { id: string };
    return { id, username, browser: counterOf(shop.owner) };
  }

  /** Another browser on the same counter computer. */
  function counterOf(owner: Browser) {
    const counter = new Browser(base, owner.ip);
    counter.jar.set('__Host-device', owner.jar.get('__Host-device') ?? '');
    return counter;
  }

  async function staffAt(staff: Staff, iso: string) {
    clock.time = Date.parse(iso);
    const login = await staff.browser.call('POST', '/login/staff', {
      username: staff.username,
      password: PASSWORD,
    });
    expect(login.status, JSON.stringify(login.body)).toBe(200);
  }

  const read = async <T>(who: Browser, path: string) => {
    const answer = await who.call('GET', path);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    return answer.body as unknown as T;
  };

  const widget = async <T>(shop: Shop, name: string, query = '') => {
    const answer = await shop.owner.call('GET', `/dashboard/${name}${query}`);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    return answer.body as unknown as T;
  };

  beforeAll(async () => {
    server = await startTestDatabase();
    admin = createDatabase(server.adminUrl, () => undefined);
    app = await createApp(
      { databaseUrl: server.runtimeUrl, host: '127.0.0.1', port: 0, jsonLogs: false },
      { clock },
    );
    app.useLogger(false);
    await app.listen(0, '127.0.0.1');
    const { port } = (app.getHttpServer() as Server).address() as AddressInfo;
    base = `http://127.0.0.1:${String(port)}/api`;
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await admin.close();
    await server.stop();
  });

  describe('sales, profit, payments and top items', () => {
    let shop: Shop;

    beforeAll(async () => {
      shop = await open('sales', 'regular');
      // A: ₹118 with 18% GST (₹100 + ₹18), cost ₹70. B: ₹50, no GST, cost ₹40. C: ₹30, cost
      // unknown. S: a service, ₹59 with GST (₹50 + ₹9).
      await addItem(shop, { key: 'A', price: 11_800, gst: 1800, cost: 7_000, opening: 100 });
      await addItem(shop, { key: 'B', price: 5_000, gst: 0, cost: 4_000, opening: 100 });
      await addItem(shop, { key: 'C', price: 3_000, gst: 0, cost: null, opening: 0 });
      await addItem(shop, {
        key: 'S',
        price: 5_900,
        gst: 1800,
        cost: null,
        opening: 0,
        kind: 'service',
      });
      // October, the week before, this week, and today (a bill at 11:30 and one at 11:40).
      await sell(shop, '2026-10-05T05:00:00Z', [{ item: 'A', units: 2 }]);
      await sell(shop, '2026-11-10T05:00:00Z', [{ item: 'A', units: 1 }]);
      await sell(shop, '2026-11-12T05:00:00Z', [{ item: 'B', units: 2 }]);
      await sell(shop, '2026-11-16T05:00:00Z', [{ item: 'B', units: 1 }]);
      await sell(shop, '2026-11-17T05:30:00Z', [{ item: 'A', units: 1 }]);
      await sell(shop, '2026-11-17T08:30:00Z', [{ item: 'B', units: 1 }]);
      await sell(
        shop,
        '2026-11-18T06:00:00Z',
        [
          { item: 'A', units: 1 },
          { item: 'B', units: 1 },
        ],
        {
          payments: [
            { mode: 'cash', amountPaise: 10_000 },
            { mode: 'upi', amountPaise: 6_800 },
          ],
        },
      );
      await sell(
        shop,
        '2026-11-18T06:10:00Z',
        [
          { item: 'C', units: 1 },
          { item: 'S', units: 1 },
        ],
        { payments: [{ mode: 'card', amountPaise: 8_900 }] },
      );
      await at(shop, NOW);
    });

    describe('net sales, with and without GST (08 #6)', () => {
      it('shows today against yesterday up to the same time', async () => {
        const sales = await widget<SalesWidget>(shop, 'sales');
        expect(sales.range).toMatchObject({
          from: '2026-11-18',
          to: '2026-11-18',
          compareFrom: '2026-11-17',
          untilSameTime: true,
        });
        // Today: 16,800 and 8,900 with GST; 15,000 and 8,000 without. Two bills.
        expect(sales.inclusivePaise).toEqual({ current: 25_700, previous: 11_800 });
        expect(sales.exclusivePaise).toEqual({ current: 23_000, previous: 10_000 });
        // Yesterday's 14:00 bill hadn't happened yet at 12:00, so only its 11:00 one counts.
        expect(sales.bills).toEqual({ current: 2, previous: 1 });
      });

      it('counts all of yesterday once the day has got past the same time', async () => {
        await at(shop, '2026-11-18T13:00:00Z');
        const sales = await widget<SalesWidget>(shop, 'sales');
        expect(sales.inclusivePaise.previous).toBe(16_800);
        expect(sales.bills.previous).toBe(2);
        await at(shop, NOW);
      });

      it('compares yesterday with the day before, whole', async () => {
        const sales = await widget<SalesWidget>(shop, 'sales', '?range=yesterday');
        expect(sales.inclusivePaise).toEqual({ current: 16_800, previous: 5_000 });
        expect(sales.bills).toEqual({ current: 2, previous: 1 });
      });

      it('adds up this week from Monday against the same days of the week before', async () => {
        const sales = await widget<SalesWidget>(shop, 'sales', '?range=week');
        expect(sales.range).toMatchObject({ from: '2026-11-16', compareFrom: '2026-11-09' });
        expect(sales.inclusivePaise).toEqual({ current: 47_500, previous: 11_800 });
        expect(sales.exclusivePaise).toEqual({ current: 43_000, previous: 10_000 });
        expect(sales.bills).toEqual({ current: 5, previous: 1 });
      });

      it('adds up this month against the same days of the month before', async () => {
        const sales = await widget<SalesWidget>(shop, 'sales', '?range=month');
        expect(sales.inclusivePaise).toEqual({ current: 69_300, previous: 23_600 });
        expect(sales.exclusivePaise).toEqual({ current: 63_000, previous: 20_000 });
        expect(sales.bills).toEqual({ current: 7, previous: 1 });
      });

      it('adds up last month whole against the month before it', async () => {
        const sales = await widget<SalesWidget>(shop, 'sales', '?range=last_month');
        expect(sales.inclusivePaise).toEqual({ current: 23_600, previous: 0 });
        expect(sales.bills).toEqual({ current: 1, previous: 0 });
      });

      it('adds up a custom range against as many days just before it', async () => {
        const sales = await widget<SalesWidget>(
          shop,
          'sales',
          '?range=custom&from=2026-11-10&to=2026-11-12',
        );
        expect(sales.inclusivePaise).toEqual({ current: 21_800, previous: 0 });
        expect(sales.range).toMatchObject({ compareFrom: '2026-11-07', compareTo: '2026-11-09' });
      });

      it('counts a bill on its business date, not its UTC date', async () => {
        // 22:00 UTC on the 17th is 03:30 on the 18th in India: it belongs to the 18th.
        const lateShop = await open('latenight', 'unregistered');
        await addItem(lateShop, { key: 'B', price: 5_000, cost: 4_000, opening: 10 });
        await sell(lateShop, '2026-11-17T22:00:00Z', [{ item: 'B', units: 1 }]);
        await at(lateShop, '2026-11-18T05:00:00Z');
        const sales = await widget<SalesWidget>(lateShop, 'sales');
        expect(sales.inclusivePaise.current).toBe(5_000);
        expect(sales.bills.current).toBe(1);
      });

      it('answers zeros for a shop with no sales, so the page can say so', async () => {
        const empty = await open('empty', 'unregistered');
        await at(empty, NOW);
        const sales = await widget<SalesWidget>(empty, 'sales');
        expect(sales.inclusivePaise).toEqual({ current: 0, previous: 0 });
        expect(sales.bills).toEqual({ current: 0, previous: 0 });
      });

      it('refuses a custom range without its dates, or the wrong way round', async () => {
        const wrong = await shop.owner.call('GET', '/dashboard/sales?range=custom');
        expect(wrong.status).toBe(400);
        const back = await shop.owner.call(
          'GET',
          '/dashboard/sales?range=custom&from=2026-11-12&to=2026-11-10',
        );
        expect(back.status).toBe(400);
      });
    });

    describe('gross profit (08 #7, #8)', () => {
      it('is sales without GST minus the cost saved on each bill, and counts what it left out', async () => {
        const { profit } = await widget<ProfitWidget>(shop, 'profit');
        // A and B sold today: ₹100 + ₹50 without GST, cost ₹70 + ₹40: profit ₹40.
        // C (no cost) and the service (never costed) are left out: ₹30 + ₹50.
        expect(profit.current).toEqual({
          salesPaise: 15_000,
          costPaise: 11_000,
          profitPaise: 4_000,
          uncostedSalesPaise: 8_000,
        });
        // Yesterday up to 12:00: one A.
        expect(profit.previous).toEqual({
          salesPaise: 10_000,
          costPaise: 7_000,
          profitPaise: 3_000,
          uncostedSalesPaise: 0,
        });
      });

      it("keeps each bill's own cost when the average cost moves later", async () => {
        // Stock comes in dearer after the bills; their saved cost doesn't change.
        const before = await widget<ProfitWidget>(shop, 'profit', '?range=month');
        const item = shop.items.get('A');
        await shop.owner.call('POST', `/items/${item ?? ''}/stock/adjustments`, {
          quantity: 5_000,
          reason: 'count_mismatch',
          note: null,
          requestKey: crypto.randomUUID(),
        });
        const after = await widget<ProfitWidget>(shop, 'profit', '?range=month');
        expect(after.profit.current).toEqual(before.profit.current);
      });

      it('uses the full price, GST included, for an unregistered business', async () => {
        const plain = await open('plain', 'unregistered');
        await addItem(plain, { key: 'A', price: 10_000, cost: 8_000, opening: 10 });
        await sell(plain, '2026-11-18T05:00:00Z', [{ item: 'A', units: 1 }]);
        await at(plain, NOW);
        const { profit } = await widget<ProfitWidget>(plain, 'profit');
        expect(profit.current).toEqual({
          salesPaise: 10_000,
          costPaise: 8_000,
          profitPaise: 2_000,
          uncostedSalesPaise: 0,
        });
      });
    });

    describe('payments by mode, sales and collections apart (08 #5)', () => {
      it("lists what the day's bills were paid with", async () => {
        const payments = await widget<PaymentsWidget>(shop, 'payments');
        expect(payments.sales).toEqual([
          { mode: 'card', amountPaise: 8_900 },
          { mode: 'cash', amountPaise: 10_000 },
          { mode: 'upi', amountPaise: 6_800 },
        ]);
        expect(payments.collections).toEqual([]);
      });
    });

    describe('top-selling items', () => {
      it('ranks by money, GST included, and by quantity: not the same list', async () => {
        const top = await widget<TopItemsWidget>(shop, 'top-items', '?range=week');
        expect(top.byMoney.map((row) => [row.name, row.salesPaise])).toEqual([
          ['A', 23_600],
          ['B', 15_000],
          ['S', 5_900],
          ['C', 3_000],
        ]);
        // Quantity is in the stock unit; a service has none.
        expect(top.byQuantity.map((row) => [row.name, row.quantity])).toEqual([
          ['B', 3_000],
          ['A', 2_000],
          ['C', 1_000],
        ]);
      });

      it('counts only the range asked for', async () => {
        const top = await widget<TopItemsWidget>(shop, 'top-items');
        expect(top.byMoney.map((row) => row.name)).toEqual(['A', 'S', 'B', 'C']);
      });
    });

    describe('who may look, and the layout (08 #12)', () => {
      it('hides nothing at first, and remembers what the owner hid, per person', async () => {
        const first = await shop.owner.call('GET', '/dashboard/layout');
        expect(first.body).toEqual({ hidden: [] });
        const saved = await shop.owner.call('PUT', '/dashboard/layout', {
          hidden: ['top_items', 'profit', 'profit'],
        });
        expect(saved.status).toBe(200);
        // In the page's own order, once each.
        expect(saved.body).toEqual({ hidden: ['profit', 'top_items'] });
        // Another login of the same person (another browser) sees it too.
        const other = browser();
        await other.call('POST', '/login', {
          email: shop.email,
          password: PASSWORD,
          branchId: shop.branchId,
        });
        expect((await other.call('GET', '/dashboard/layout')).body).toEqual({
          hidden: ['profit', 'top_items'],
        });
        await shop.owner.call('PUT', '/dashboard/layout', { hidden: [] });
      });

      it('refuses a widget that does not exist', async () => {
        const answer = await shop.owner.call('PUT', '/dashboard/layout', {
          hidden: ['salaries'],
        });
        expect(answer.status).toBe(400);
        expect(DASHBOARD_WIDGETS).not.toContain('salaries');
      });

      it('keeps shop totals from a cashier, whatever other switches are on (08 #10)', async () => {
        const made = await shop.owner.call('POST', '/staff', {
          name: 'Cashier',
          homeBranchId: shop.branchId,
          username: 'cash1',
          password: 'a long enough password',
          ownerPassword: PASSWORD,
          permissions: [
            'billing.sell',
            'customers.view',
            'items.view',
            'items.view_cost',
            'stock.view',
            'attendance.mark',
            'attendance.view_all',
          ],
        });
        expect(made.status, JSON.stringify(made.body)).toBe(201);
        const cashier = new Browser(base, shop.owner.ip);
        cashier.jar.set('__Host-device', shop.owner.jar.get('__Host-device') ?? '');
        const login = await cashier.call('POST', '/login/staff', {
          username: 'cash1',
          password: 'a long enough password',
        });
        expect(login.status).toBe(200);
        for (const path of [
          'sales',
          'profit',
          'payments',
          'udhaar',
          'branches',
          'top-items',
          'salary',
          'layout',
        ]) {
          const answer = await cashier.call('GET', `/dashboard/${path}`);
          expect(answer.status, path).toBe(403);
        }
        expect((await cashier.call('PUT', '/dashboard/layout', { hidden: [] })).status).toBe(403);
      });

      it('answers nobody who is not logged in', async () => {
        const answer = await browser().call('GET', '/dashboard/sales');
        expect(answer.status).toBe(401);
      });
    });
  });

  describe('a cancelled bill (08 #6; ADR 0051)', () => {
    it('counts nowhere, on its own day or beside it, however late that day it was cancelled', async () => {
      const shop = await open('cancelled', 'regular');
      await addItem(shop, { key: 'A', price: 11_800, gst: 1800, cost: 7_000, opening: 100 });
      await addItem(shop, { key: 'B', price: 5_000, gst: 0, cost: 4_000, opening: 100 });
      const cancel = async (billId: string) => {
        const answer = await shop.owner.call('POST', `/bills/${billId}/cancel`, {
          requestKey: crypto.randomUUID(),
          reason: 'Wrong item',
        });
        // The owner as signup makes them: no switch to turn on, and no name to show.
        expect(answer.status, JSON.stringify(answer.body)).toBe(201);
        expect(answer.body).toMatchObject({ cancelledBy: null });
      };
      const numbers = async (query = '') => {
        const sales = await widget<SalesWidget>(shop, 'sales', query);
        const profit = await widget<ProfitWidget>(shop, 'profit', query);
        const payments = await widget<PaymentsWidget>(shop, 'payments', query);
        const top = await widget<TopItemsWidget>(shop, 'top-items', query);
        return {
          bills: sales.bills,
          inclusive: sales.inclusivePaise,
          exclusive: sales.exclusivePaise,
          profit: {
            current: profit.profit.current.profitPaise,
            previous: profit.profit.previous.profitPaise,
          },
          payments: payments.sales,
          byMoney: top.byMoney.map((item) => [item.name, item.salesPaise]),
          byQuantity: top.byQuantity.map((item) => [item.name, item.quantity]),
        };
      };

      // Yesterday: B at 10:00, and A at 11:00. Today: B at 10:00, and A at 11:00 by UPI.
      await sell(shop, '2026-11-17T04:30:00Z', [{ item: 'B', units: 1 }]);
      await sell(shop, '2026-11-17T05:30:00Z', [{ item: 'A', units: 1 }]);
      const yesterdays = await newestBill(shop);
      await at(shop, '2026-11-17T12:30:00Z');
      const kept = { current: 1, previous: 0 };
      expect((await numbers()).bills).toEqual({ current: 2, previous: 0 });
      // Cancelled at 18:00, later in the day than "the same time" of today's noon.
      await cancel(yesterdays);
      expect((await numbers()).bills).toEqual(kept);

      await sell(shop, '2026-11-18T04:30:00Z', [{ item: 'B', units: 1 }]);
      await sell(shop, '2026-11-18T05:30:00Z', [{ item: 'A', units: 2 }], {
        payments: [{ mode: 'upi', amountPaise: 23_600 }],
      });
      await at(shop, NOW);
      expect(await numbers()).toEqual({
        bills: { current: 2, previous: 1 },
        inclusive: { current: 28_600, previous: 5_000 },
        exclusive: { current: 25_000, previous: 5_000 },
        profit: { current: 7_000, previous: 1_000 },
        payments: [
          { mode: 'cash', amountPaise: 5_000 },
          { mode: 'upi', amountPaise: 23_600 },
        ],
        byMoney: [
          ['A', 23_600],
          ['B', 5_000],
        ],
        byQuantity: [
          ['A', 2_000],
          ['B', 1_000],
        ],
      });

      await cancel(await newestBill(shop));
      const onlyB = {
        payments: [{ mode: 'cash', amountPaise: 5_000 }],
        byMoney: [['B', 5_000]],
        byQuantity: [['B', 1_000]],
      };
      expect(await numbers()).toEqual({
        bills: { current: 1, previous: 1 },
        inclusive: { current: 5_000, previous: 5_000 },
        exclusive: { current: 5_000, previous: 5_000 },
        profit: { current: 1_000, previous: 1_000 },
        ...onlyB,
      });
      expect(await numbers('?range=yesterday')).toMatchObject({ bills: kept, ...onlyB });
    });
  });

  describe('a credit note (08 #6; ADR 0051)', () => {
    let shop: Shop;

    const numbers = async (query = '') => {
      const sales = await widget<SalesWidget>(shop, 'sales', query);
      const profit = await widget<ProfitWidget>(shop, 'profit', query);
      const payments = await widget<PaymentsWidget>(shop, 'payments', query);
      const top = await widget<TopItemsWidget>(shop, 'top-items', query);
      return {
        bills: sales.bills,
        inclusive: sales.inclusivePaise,
        exclusive: sales.exclusivePaise,
        returned: sales.returnedPaise,
        profit: {
          current: profit.profit.current.profitPaise,
          previous: profit.profit.previous.profitPaise,
        },
        payments: payments.sales,
        refunds: payments.refunds,
        byMoney: top.byMoney.map((item) => [item.name, item.salesPaise]),
        byQuantity: top.byQuantity.map((item) => [item.name, item.quantity]),
      };
    };

    beforeAll(async () => {
      shop = await open('returned', 'regular');
      await addItem(shop, { key: 'A', price: 11_800, gst: 1800, cost: 7_000, opening: 100 });
      await addItem(shop, { key: 'B', price: 5_000, gst: 0, cost: 4_000, opening: 100 });
      // The 17th: B at 10:00, three A at 11:00. The 18th: one A comes back at 11:00, by UPI.
      await sell(shop, '2026-11-17T04:30:00Z', [{ item: 'B', units: 1 }]);
      await sell(shop, '2026-11-17T05:30:00Z', [{ item: 'A', units: 3 }]);
      const billId = await newestBill(shop);
      await at(shop, '2026-11-18T05:30:00Z');
      await takeBack(shop, billId, 1, 'upi');
    });

    it("comes off on its own day, and never off the bill's", async () => {
      await at(shop, NOW);
      const billDay = {
        payments: [{ mode: 'cash', amountPaise: 40_400 }],
        refunds: [],
        byMoney: [
          ['A', 35_400],
          ['B', 5_000],
        ],
        byQuantity: [
          ['A', 3_000],
          ['B', 1_000],
        ],
      };
      expect(await numbers()).toEqual({
        bills: { current: 0, previous: 2 },
        inclusive: { current: -11_800, previous: 40_400 },
        exclusive: { current: -10_000, previous: 35_000 },
        returned: 11_800,
        // Its cost comes off too: ₹100 - ₹70.
        profit: { current: -3_000, previous: 10_000 },
        payments: [],
        refunds: [{ mode: 'upi', amountPaise: 11_800 }],
        // Nothing sold today: an item that only came back isn't a best seller.
        byMoney: [],
        byQuantity: [],
      });
      expect(await numbers('?range=yesterday')).toEqual({
        bills: { current: 2, previous: 0 },
        inclusive: { current: 40_400, previous: 0 },
        exclusive: { current: 35_000, previous: 0 },
        returned: 0,
        profit: { current: 10_000, previous: 0 },
        ...billDay,
      });
    });

    it('comes off a range that has both days once, and never off the bill count', async () => {
      await at(shop, NOW);
      expect(await numbers('?range=week')).toEqual({
        bills: { current: 2, previous: 0 },
        inclusive: { current: 28_600, previous: 0 },
        exclusive: { current: 25_000, previous: 0 },
        returned: 11_800,
        profit: { current: 7_000, previous: 0 },
        payments: [{ mode: 'cash', amountPaise: 40_400 }],
        refunds: [{ mode: 'upi', amountPaise: 11_800 }],
        byMoney: [
          ['A', 23_600],
          ['B', 5_000],
        ],
        byQuantity: [
          ['A', 2_000],
          ['B', 1_000],
        ],
      });
    });

    it("counts on yesterday's side of today only up to the same time", async () => {
      await at(shop, '2026-11-19T04:30:00Z'); // 10:00, an hour before the return
      expect((await numbers()).inclusive).toEqual({ current: 0, previous: 0 });
      await at(shop, '2026-11-19T06:30:00Z');
      expect(await numbers()).toMatchObject({
        inclusive: { current: 0, previous: -11_800 },
        profit: { current: 0, previous: -3_000 },
      });
    });

    it('counts at its own branch only', async () => {
      await at(shop, NOW);
      const { rows } = await admin.pool.query<{ id: string }>(
        `insert into branches (business_id, name, code, state_code)
         values ($1, 'Second', 'B2', '27') returning id`,
        [shop.businessId],
      );
      expect(await numbers(`?branch=${rows[0]?.id ?? ''}`)).toMatchObject({
        inclusive: { current: 0, previous: 0 },
        refunds: [],
      });
      expect(await numbers(`?branch=${shop.branchId}`)).toMatchObject({
        inclusive: { current: -11_800, previous: 40_400 },
        refunds: [{ mode: 'upi', amountPaise: 11_800 }],
      });
    });

    it('leaves nothing but the bill count of goods sold and returned on one day', async () => {
      await sell(shop, '2026-11-20T04:30:00Z', [{ item: 'B', units: 2 }]);
      await takeBack(shop, await newestBill(shop), 2, 'cash');
      expect(await numbers()).toMatchObject({
        bills: { current: 1, previous: 0 },
        inclusive: { current: 0, previous: 0 },
        exclusive: { current: 0, previous: 0 },
        profit: { current: 0, previous: 0 },
        payments: [{ mode: 'cash', amountPaise: 10_000 }],
        refunds: [{ mode: 'cash', amountPaise: 10_000 }],
        byMoney: [],
        byQuantity: [],
      });
    });
  });

  describe('udhaar (08 #5; `03` #4, #13)', () => {
    let shop: Shop;
    let ravi: string;
    let meena: string;

    beforeAll(async () => {
      shop = await open('udhaar', 'unregistered');
      await addItem(shop, { key: 'B', price: 5_000, cost: 4_000, opening: 100 });
      const make = async (name: string, phone: string) => {
        const made = await shop.owner.call('POST', '/customers', {
          name,
          phone,
          gstin: null,
          legalName: null,
          address: null,
          pinCode: null,
          stateCode: null,
        });
        expect(made.status, JSON.stringify(made.body)).toBe(201);
        return (made.body as unknown as { id: string }).id;
      };
      await at(shop, '2026-10-01T04:30:00Z');
      ravi = await make('Ravi', '1000000101');
      meena = await make('Meena', '1000000102');
      // Ravi: ₹200 on credit on 1 October, due on 31 October (30 days). Meena: ₹100 on 2 November.
      await sell(shop, '2026-10-01T05:00:00Z', [{ item: 'B', units: 4 }], {
        customerId: ravi,
        payments: [{ mode: 'udhaar', amountPaise: 20_000 }],
      });
      await sell(shop, '2026-11-02T05:00:00Z', [{ item: 'B', units: 2 }], {
        customerId: meena,
        payments: [{ mode: 'udhaar', amountPaise: 10_000 }],
      });
      const pay = async (iso: string, customerId: string, amountPaise: number, mode: string) => {
        await at(shop, iso);
        const answer = await shop.owner.call('POST', '/udhaar/payments', {
          requestKey: crypto.randomUUID(),
          customerId,
          amountPaise,
          mode,
        });
        expect(answer.status, JSON.stringify(answer.body)).toBe(201);
        return (answer.body as unknown as { entry: { id: string } }).entry.id;
      };
      // From Ravi: ₹10 eight days ago and ₹20 on the 12th, the first of the last seven days. This
      // week: ₹20 from Ravi by UPI, ₹10 from Meena by cash, and ₹5 from Meena that is taken back.
      await pay('2026-11-11T05:00:00Z', ravi, 1_000, 'cash');
      await pay('2026-11-12T05:00:00Z', ravi, 2_000, 'cash');
      await pay('2026-11-17T05:00:00Z', ravi, 2_000, 'upi');
      await pay('2026-11-17T05:05:00Z', meena, 1_000, 'cash');
      const mistaken = await pay('2026-11-17T05:10:00Z', meena, 500, 'cash');
      const reversed = await shop.owner.call('POST', `/udhaar/payments/${mistaken}/reverse`, {
        ownerPassword: PASSWORD,
        reason: 'Typed twice',
      });
      expect(reversed.status, JSON.stringify(reversed.body)).toBe(201);
      await at(shop, NOW);
    });

    it('adds up what customers owe and what is past its due date', async () => {
      const udhaar = await widget<UdhaarWidget>(shop, 'udhaar');
      // Ravi 20,000 - 3,000 - 2,000; Meena 10,000 - 1,000.
      expect(udhaar.duePaise).toBe(24_000);
      expect(udhaar.customersOwing).toBe(2);
      // Only Ravi's October bill is late; Meena's falls due on 2 December.
      expect(udhaar.overduePaise).toBe(15_000);
      expect(udhaar.customersOverdue).toBe(1);
    });

    it('counts the money taken in the last seven days, a payment taken back not counted (`03` #12)', async () => {
      const udhaar = await widget<UdhaarWidget>(shop, 'udhaar');
      expect(udhaar.collectedThisWeekPaise).toBe(5_000);
    });

    it('shows what the Customers page it opens shows', async () => {
      const udhaar = await widget<UdhaarWidget>(shop, 'udhaar');
      const page = await read<UdhaarSummaryView>(shop.owner, '/udhaar/summary');
      expect(udhaar).toMatchObject({
        duePaise: page.owedPaise,
        overduePaise: page.overduePaise,
        collectedThisWeekPaise: page.collected.paise,
      });
      expect(
        udhaar.topDebtors.map((row) => [row.name, row.balancePaise, row.overduePaise]),
      ).toEqual(page.topOwing.map((row) => [row.name, row.balancePaise, row.overduePaise]));
    });

    it('says who owes the most, largest first, with what of it is overdue', async () => {
      const udhaar = await widget<UdhaarWidget>(shop, 'udhaar');
      expect(udhaar.topDebtors).toEqual([
        { customerId: ravi, name: 'Ravi', balancePaise: 15_000, overduePaise: 15_000 },
        { customerId: meena, name: 'Meena', balancePaise: 9_000, overduePaise: 0 },
      ]);
    });

    it('lists udhaar collections apart from sales, by mode, a taken-back payment left out', async () => {
      const payments = await widget<PaymentsWidget>(shop, 'payments', '?range=week');
      expect(payments.collections).toEqual([
        { mode: 'cash', amountPaise: 1_000 },
        { mode: 'upi', amountPaise: 2_000 },
      ]);
      expect(payments.sales).toEqual([]);
      const month = await widget<PaymentsWidget>(shop, 'payments', '?range=month');
      // The 10,000 put on Meena's account this month is a sale paid by udhaar.
      expect(month.sales).toEqual([{ mode: 'udhaar', amountPaise: 10_000 }]);
      expect(month.collections).toEqual([
        { mode: 'cash', amountPaise: 4_000 },
        { mode: 'upi', amountPaise: 2_000 },
      ]);
    });

    it('is the same whichever branch is asked for: balances belong to the business', async () => {
      const all = await widget<UdhaarWidget>(shop, 'udhaar');
      const one = await widget<UdhaarWidget>(shop, 'udhaar', `?branch=${shop.branchId}`);
      expect(one.duePaise).toBe(all.duePaise);
    });

    it('is quiet for a shop nobody owes: zeros, no one on the list', async () => {
      const empty = await open('nobodyowes', 'unregistered');
      await at(empty, NOW);
      expect(await widget<UdhaarWidget>(empty, 'udhaar')).toEqual({
        duePaise: 0,
        customersOwing: 0,
        overduePaise: 0,
        customersOverdue: 0,
        collectedThisWeekPaise: 0,
        topDebtors: [],
      });
    });
  });

  describe('low stock (08 #5, #11; `07` #4)', () => {
    let shop: Shop;

    beforeAll(async () => {
      shop = await open('lowstock', 'unregistered');
      await addItem(shop, { key: 'Low', price: 1_000, cost: 800, opening: 25, level: 20 });
      await addItem(shop, { key: 'Out', price: 1_000, cost: 800, opening: 3, level: 2 });
      await addItem(shop, { key: 'Fine', price: 1_000, cost: 800, opening: 50, level: 5 });
      await addItem(shop, { key: 'NoLevel', price: 1_000, cost: 800, opening: 0 });
      await addItem(shop, { key: 'Gone', price: 1_000, cost: 800, opening: 1, level: 5 });
      await addItem(shop, {
        key: 'Delivery',
        price: 1_000,
        cost: null,
        opening: 0,
        kind: 'service',
      });
      await sell(shop, '2026-11-17T05:00:00Z', [
        { item: 'Low', units: 6 },
        { item: 'Out', units: 3 },
      ]);
      // An archived item no longer needs buying.
      await shop.owner.call('POST', `/items/${shop.items.get('Gone') ?? ''}/archive`, {});
      await at(shop, NOW);
    });

    it('lists what is at or below its level, out of stock first, then the lowest against its level', async () => {
      const stock = await widget<StockWidget>(shop, 'stock');
      expect(stock.lowCount).toBe(2);
      expect(stock.outCount).toBe(1);
      expect(stock.rows.map((row) => [row.name, row.quantity, row.lowStockLevel])).toEqual([
        ['Out', 0, 2_000],
        ['Low', 19_000, 20_000],
      ]);
    });

    it('leaves out an item with no level, one well stocked, a service and an archived item', async () => {
      const stock = await widget<StockWidget>(shop, 'stock');
      const names = stock.rows.map((row) => row.name);
      expect(names).not.toContain('Fine');
      expect(names).not.toContain('NoLevel');
      expect(names).not.toContain('Delivery');
      expect(names).not.toContain('Gone');
    });

    it('shows a new shop nothing', async () => {
      const empty = await open('nostock', 'unregistered');
      await at(empty, NOW);
      expect(await widget<StockWidget>(empty, 'stock')).toEqual({
        lowCount: 0,
        outCount: 0,
        rows: [],
      });
    });
  });

  describe('attendance today (08 #5)', () => {
    let shop: Shop;

    beforeAll(async () => {
      shop = await open('attendance', 'unregistered');
      clock.time = Date.parse('2026-11-18T04:00:00Z');
      await at(shop, '2026-11-18T04:00:00Z');
      const person = async (name: string, weeklyOffDay: number | null) => {
        const made = await shop.owner.call('POST', '/staff', {
          name,
          homeBranchId: shop.branchId,
          joiningDate: '2026-01-01',
          weeklyOffDay,
        });
        expect(made.status, JSON.stringify(made.body)).toBe(201);
        return (made.body as unknown as { id: string }).id;
      };
      await person('Default present', null);
      // 18 November is a Wednesday, day 3.
      await person('Weekly off today', 3);
      const absent = await person('Absent', null);
      const leave = await person('On leave', null);
      const half = await person('Half day', null);
      const mark = async (id: string, status: string) => {
        const answer = await shop.owner.call('PUT', `/attendance/${id}/2026-11-18`, {
          status,
          late: false,
          overtimeMinutes: 0,
          version: null,
        });
        expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      };
      await mark(absent, 'absent');
      await mark(leave, 'paid_leave');
      await mark(half, 'half_day');
      await at(shop, NOW);
    });

    it('counts present, absent, on leave and off: an unmarked day is its default', async () => {
      const attendance = await widget<AttendanceWidget>(shop, 'attendance');
      expect(attendance).toEqual({
        date: '2026-11-18',
        // The unmarked one, and the half day: they came in.
        present: 2,
        absent: 1,
        onLeave: 1,
        off: 1,
        people: 5,
      });
    });

    it('leaves out people who have not joined yet or have been deactivated', async () => {
      const later = await shop.owner.call('POST', '/staff', {
        name: 'Joins next week',
        homeBranchId: shop.branchId,
        joiningDate: '2026-11-25',
      });
      expect(later.status).toBe(201);
      const attendance = await widget<AttendanceWidget>(shop, 'attendance');
      expect(attendance.people).toBe(5);
    });
  });

  describe('pending salaries and advances (08 #5, #9)', () => {
    let shop: Shop;
    let second: string;
    const people = new Map<string, string>();
    const post = async (path: string, body: object) => {
      const answer = await shop.owner.call('POST', path, {
        requestKey: crypto.randomUUID(),
        ...body,
      });
      expect(answer.status, `${path} ${JSON.stringify(answer.body)}`).toBe(201);
    };
    const id = (name: string) => people.get(name) ?? '';
    const salary = (query = '') => widget<SalaryWidget>(shop, 'salary', query);

    beforeAll(async () => {
      shop = await open('salaries', 'unregistered');
      await at(shop, '2026-10-01T05:00:00Z');
      second = (await addBranch(shop, 'Second shop', 'S2')).id;
      for (const [name, branchId, rupees] of [
        ['Asha', shop.branchId, 12_000],
        ['Bala', second, 9_000],
        ['Chitra', shop.branchId, 6_000],
      ] as const) {
        const made = await shop.owner.call('POST', '/staff', {
          name,
          homeBranchId: branchId,
          joiningDate: '2026-10-01',
        });
        expect(made.status, JSON.stringify(made.body)).toBe(201);
        people.set(name, (made.body as unknown as { id: string }).id);
        const rate = await shop.owner.call('POST', `/staff/${id(name)}/salary-rates`, {
          kind: 'monthly',
          amountPaise: rupees * 100,
          fromMonth: '2026-10',
        });
        expect(rate.status, JSON.stringify(rate.body)).toBe(201);
      }
      await at(shop, NOW);
    });

    it('counts a finished month nobody finalized yet, and owes nothing for it', async () => {
      expect(await salary()).toEqual({
        month: '2026-10',
        duePaise: 0,
        peopleDue: 0,
        advancePaise: 0,
        peopleWithAdvance: 0,
        toFinalize: 3,
        topDue: [],
      });
    });

    it('adds up what is still to pay and to come back, most owed first, branch by branch', async () => {
      await post(`/salary/people/${id('Chitra')}/advances`, { amountPaise: 500_000, mode: 'cash' });
      for (const [name, payablePaise] of [
        ['Asha', 1_200_000],
        ['Bala', 900_000],
      ] as const) {
        await post(`/salary/people/${id(name)}/months/2026-10/finalize`, { payablePaise });
      }
      await post(`/salary/people/${id('Asha')}/payments`, { amountPaise: 1_000_000, mode: 'upi' });
      const all = await salary();
      expect(all).toEqual({
        month: '2026-10',
        duePaise: 1_100_000,
        peopleDue: 2,
        advancePaise: 500_000,
        peopleWithAdvance: 1,
        toFinalize: 1,
        topDue: [
          { userId: id('Bala'), name: 'Bala', duePaise: 900_000 },
          { userId: id('Asha'), name: 'Asha', duePaise: 200_000 },
        ],
      });
      expect(await salary(`?branch=${second}`)).toMatchObject({ duePaise: 900_000, toFinalize: 0 });
      // The page it opens says the same.
      const page = await read<SalaryMonthView>(shop.owner, '/salary/months/2026-10');
      expect(salaryTotals(page.people)).toMatchObject({ duePaise: 1_100_000, toFinalize: 1 });
      // Always now, whatever period the page shows (#1).
      expect(await salary('?range=last_month')).toEqual(all);
    });

    it('keeps someone who left, until they are paid', async () => {
      const left = await shop.owner.call('POST', `/staff/${id('Bala')}/deactivate`, {});
      expect(left.status, JSON.stringify(left.body)).toBeLessThan(300);
      expect(await salary()).toMatchObject({ duePaise: 1_100_000, peopleDue: 2 });
      await post(`/salary/people/${id('Bala')}/payments`, { amountPaise: 900_000, mode: 'cash' });
      expect(await salary()).toMatchObject({ duePaise: 200_000, peopleDue: 1 });
    });

    it('shows nothing of another business', async () => {
      const other = await open('salaries-other', 'unregistered');
      await at(other, NOW);
      expect(await widget<SalaryWidget>(other, 'salary')).toMatchObject({
        duePaise: 0,
        toFinalize: 0,
        topDue: [],
      });
      await at(shop, NOW);
    });
  });

  describe('branches (08 #4)', () => {
    let shop: Shop;
    let second: string;
    let secondOwner: Browser;

    beforeAll(async () => {
      shop = await open('branches', 'unregistered');
      // The second shop's own computer, logged in there.
      await at(shop, '2026-11-18T04:00:00Z');
      ({ id: second, owner: secondOwner } = await addBranch(shop, 'Second shop', 'S2'));
      // A: low level 10 at the head office and 5 at the second shop.
      await addItem(shop, {
        key: 'A',
        price: 10_000,
        cost: 8_000,
        opening: 8,
        levels: [
          { branchId: shop.branchId, lowStockLevel: 10_000 },
          { branchId: second, lowStockLevel: 5_000 },
        ],
      });
      const opened = await secondOwner.call(
        'POST',
        `/items/${shop.items.get('A') ?? ''}/stock/opening`,
        { quantity: 20_000, unitCost: 8_000, requestKey: crypto.randomUUID() },
      );
      expect(opened.status, JSON.stringify(opened.body)).toBe(201);
      await sell(shop, '2026-11-18T05:00:00Z', [{ item: 'A', units: 1 }]);
      await sell(shop, '2026-11-18T05:10:00Z', [{ item: 'A', units: 2 }], { who: secondOwner });
      await at(shop, NOW);
    });

    it('adds the branches up for the owner, and a switcher narrows it to one', async () => {
      const all = await widget<SalesWidget>(shop, 'sales');
      expect(all.inclusivePaise.current).toBe(30_000);
      const head = await widget<SalesWidget>(shop, 'sales', `?branch=${shop.branchId}`);
      expect(head.inclusivePaise.current).toBe(10_000);
      const other = await widget<SalesWidget>(shop, 'sales', `?branch=${second}`);
      expect(other.inclusivePaise.current).toBe(20_000);
      expect(other.bills.current).toBe(1);
    });

    it('narrows profit and top items the same way', async () => {
      const profit = await widget<ProfitWidget>(shop, 'profit', `?branch=${second}`);
      expect(profit.profit.current.profitPaise).toBe(4_000);
      const top = await widget<TopItemsWidget>(shop, 'top-items', `?branch=${shop.branchId}`);
      expect(top.byQuantity.map((row) => row.quantity)).toEqual([1_000]);
    });

    it("judges low stock by each branch's own level, and names the branch", async () => {
      const stock = await widget<StockWidget>(shop, 'stock');
      // The head office has 7 against a level of 10 (low); the second shop 18 against 5.
      expect(stock.rows.map((row) => [row.branchName, row.quantity, row.lowStockLevel])).toEqual([
        ['Shop branches', 7_000, 10_000],
      ]);
      const onlySecond = await widget<StockWidget>(shop, 'stock', `?branch=${second}`);
      expect(onlySecond.lowCount).toBe(0);
    });

    it("shows nothing of a branch id that is not the business's, and not another business's data", async () => {
      const stranger = await widget<SalesWidget>(
        shop,
        'sales',
        '?branch=0190f0f0-0000-7000-8000-0000000000aa',
      );
      expect(stranger.inclusivePaise.current).toBe(0);
    });

    describe('next to each other', () => {
      /** The rows as [name, this period, the one before, bills, profit]. */
      const rows = async (query = '') =>
        (await widget<BranchesWidget>(shop, 'branches', query)).rows.map((row) => [
          row.name,
          row.inclusivePaise.current,
          row.inclusivePaise.previous,
          row.bills,
          row.profitPaise,
        ]);

      it("puts the best seller first, each row what the switcher shows for it, adding up to the card's total", async () => {
        await at(shop, NOW);
        expect(await rows()).toEqual([
          ['Second shop', 20_000, 0, 1, 4_000],
          ['Shop branches', 10_000, 0, 1, 2_000],
        ]);
        const { rows: all } = await widget<BranchesWidget>(shop, 'branches');
        for (const row of all) {
          const one = await widget<SalesWidget>(shop, 'sales', `?branch=${row.branchId}`);
          expect(row.inclusivePaise).toEqual(one.inclusivePaise);
          const profit = await widget<ProfitWidget>(shop, 'profit', `?branch=${row.branchId}`);
          expect(row.profitPaise).toBe(profit.profit.current.profitPaise);
        }
        const total = await widget<SalesWidget>(shop, 'sales');
        expect(all.reduce((sum, row) => sum + row.inclusivePaise.current, 0)).toBe(
          total.inclusivePaise.current,
        );
      });

      it('takes a return off its own branch on the day it is made, and leaves a cancelled bill out', async () => {
        const soldThere = await newestBill(shop);
        await at(shop, '2026-11-19T05:00:00Z', secondOwner);
        await takeBack({ ...shop, owner: secondOwner }, soldThere, 1, 'cash');
        await sell(shop, '2026-11-19T05:10:00Z', [{ item: 'A', units: 1 }]);
        const cancelled = await shop.owner.call('POST', `/bills/${await newestBill(shop)}/cancel`, {
          requestKey: crypto.randomUUID(),
          reason: 'Wrong item',
        });
        expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(201);
        await at(shop, '2026-11-19T06:30:00Z');
        expect(await rows()).toEqual([
          ['Shop branches', 0, 10_000, 0, 0],
          ['Second shop', -10_000, 20_000, 0, -2_000],
        ]);
        expect(await rows('?range=yesterday')).toEqual([
          ['Second shop', 20_000, 0, 1, 4_000],
          ['Shop branches', 10_000, 0, 1, 2_000],
        ]);
      });

      it('keeps an archived branch only where it sold something, so the rows still add up', async () => {
        await at(shop, '2026-11-19T06:30:00Z');
        const archived = await shop.owner.call('POST', `/branches/${second}/archive`, {
          ownerPassword: PASSWORD,
        });
        expect(archived.status, JSON.stringify(archived.body)).toBe(200);
        const week = await widget<BranchesWidget>(shop, 'branches', '?range=week');
        expect(
          week.rows.map((row) => [row.name, row.archived, row.inclusivePaise.current]),
        ).toEqual([
          ['Second shop', true, 10_000],
          ['Shop branches', false, 10_000],
        ]);
        const october = await widget<BranchesWidget>(shop, 'branches', '?range=last_month');
        expect(october.rows.map((row) => row.name)).toEqual(['Shop branches']);
      });

      it('shows a business only its own branches', async () => {
        const other = await open('otherbranches', 'unregistered');
        await at(other, NOW);
        const { rows: theirs } = await widget<BranchesWidget>(other, 'branches');
        expect(theirs.map((row) => row.name)).toEqual(['Shop otherbranches']);
      });
    });
  });

  describe('low stock over several branches', () => {
    it('counts an item once, as the Items page it opens does, and never for an archived branch', async () => {
      const shop = await open('lowbranches', 'unregistered');
      await at(shop, NOW);
      const second = await addBranch(shop, 'Second shop', 'S2');
      const levels = [
        { branchId: shop.branchId, lowStockLevel: 10_000 },
        { branchId: second.id, lowStockLevel: 5_000 },
      ];
      // Low is short at both; Half only at the second shop, which never had any.
      await addItem(shop, { key: 'Low', price: 1_000, cost: 800, opening: 8, levels });
      await addItem(shop, { key: 'Half', price: 1_000, cost: 800, opening: 50, levels });
      const listed = async () =>
        (await read<ItemPage>(shop.owner, '/items?low=true&branch=all')).items.map(
          (item) => item.name,
        );
      const before = await widget<StockWidget>(shop, 'stock');
      expect(before.rows).toHaveLength(3);
      expect([before.lowCount, before.outCount]).toEqual([2, 2]);
      expect(await listed()).toEqual(['Half', 'Low']);

      const archived = await shop.owner.call('POST', `/branches/${second.id}/archive`, {
        ownerPassword: PASSWORD,
      });
      expect(archived.status, JSON.stringify(archived.body)).toBe(200);
      const after = await widget<StockWidget>(shop, 'stock');
      expect([after.lowCount, after.outCount]).toEqual([1, 0]);
      expect(await listed()).toEqual(['Low']);
    });
  });

  describe("a staff login's own sales today (08 #10)", () => {
    let shop: Shop;
    let meena: Staff;
    let ravi: Staff;
    const mine = (who: Staff) => read<MySalesWidget>(who.browser, '/dashboard/my-sales');
    const figures = async (who: Staff) => {
      const { bills, billedPaise, returnedPaise, netPaise } = await mine(who);
      return { bills, billedPaise, returnedPaise, netPaise };
    };

    beforeAll(async () => {
      shop = await open('ownsales', 'regular');
      await addItem(shop, { key: 'A', price: 11_800, gst: 1800, cost: 7_000, opening: 100 });
      await addItem(shop, { key: 'B', price: 5_000, gst: 0, cost: 4_000, opening: 100 });
      await at(shop, '2026-11-17T04:00:00Z');
      meena = await addStaff(shop, 'meena');
      ravi = await addStaff(shop, 'ravi');
      // Yesterday Meena sold three A. Today: Meena an A and a B, Ravi an A, the owner a B.
      await sell(shop, '2026-11-17T05:30:00Z', [{ item: 'A', units: 3 }], { staff: meena });
      await sell(shop, '2026-11-18T05:00:00Z', [{ item: 'A', units: 1 }], { staff: meena });
      await sell(shop, '2026-11-18T05:05:00Z', [{ item: 'B', units: 1 }], { staff: meena });
      await sell(shop, '2026-11-18T05:10:00Z', [{ item: 'A', units: 1 }], { staff: ravi });
      await sell(shop, '2026-11-18T05:15:00Z', [{ item: 'B', units: 1 }]);
    });

    it("counts only the person's own bills of today, GST included, newest first", async () => {
      await staffAt(meena, NOW);
      const sales = await mine(meena);
      expect(sales).toMatchObject({
        date: '2026-11-18',
        bills: 2,
        billedPaise: 16_800,
        returnedPaise: 0,
        netPaise: 16_800,
      });
      expect(sales.recent.map((bill) => bill.totalPaise)).toEqual([5_000, 11_800]);
      await staffAt(ravi, NOW);
      expect(await figures(ravi)).toMatchObject({ bills: 1, netPaise: 11_800 });
    });

    it('takes a return of an older bill off whoever sold it, whoever took the goods back', async () => {
      await staffAt(meena, NOW);
      const page = await read<BillListPage>(
        meena.browser,
        '/bills?from=2026-11-17&to=2026-11-17&mine=true',
      );
      await at(shop, NOW);
      await takeBack(shop, page.bills[0]?.id ?? '', 2, 'cash');
      expect(await figures(meena)).toEqual({
        bills: 2,
        billedPaise: 16_800,
        returnedPaise: 23_600,
        netPaise: -6_800,
      });
      expect(await figures(ravi)).toMatchObject({ returnedPaise: 0, netPaise: 11_800 });
    });

    it('leaves a cancelled bill out', async () => {
      await sell(shop, '2026-11-18T06:40:00Z', [{ item: 'B', units: 2 }], { staff: ravi });
      expect(await figures(ravi)).toMatchObject({ bills: 2, netPaise: 21_800 });
      await at(shop, '2026-11-18T06:45:00Z');
      const cancelled = await shop.owner.call('POST', `/bills/${await newestBill(shop)}/cancel`, {
        requestKey: crypto.randomUUID(),
        reason: 'Wrong item',
      });
      expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(201);
      const after = await mine(ravi);
      expect(after).toMatchObject({ bills: 1, netPaise: 11_800 });
      expect(after.recent).toHaveLength(1);
    });

    it('equals the bills the page it opens lists: "Only my bills", today', async () => {
      await staffAt(meena, '2026-11-18T06:45:00Z');
      for (const who of [meena, ravi]) {
        const { bills: listed } = await read<BillListPage>(
          who.browser,
          '/bills?from=2026-11-18&to=2026-11-18&mine=true',
        );
        const counted = listed.filter((bill) => !bill.cancelled);
        const own = await figures(who);
        expect(counted).toHaveLength(own.bills);
        expect(counted.reduce((sum, bill) => sum + bill.grandTotalPaise, 0)).toBe(own.billedPaise);
      }
    });

    it("adds up over everyone to the branch's net sales", async () => {
      const people = [meena.browser, ravi.browser, shop.owner];
      let sum = 0;
      for (const who of people) {
        sum += (await read<MySalesWidget>(who, '/dashboard/my-sales')).netPaise;
      }
      expect(sum).toBe((await widget<SalesWidget>(shop, 'sales')).inclusivePaise.current);
    });

    it('counts only the branch they are logged in at', async () => {
      await at(shop, '2026-11-18T06:50:00Z');
      const second = await addBranch(shop, 'Second shop', 'S2');
      const allowed = await shop.owner.call('PUT', `/staff/${ravi.id}/branches`, {
        branchIds: [second.id],
        ownerPassword: PASSWORD,
      });
      expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
      const there: Staff = { ...ravi, browser: counterOf(second.owner) };
      await sell(shop, '2026-11-18T06:55:00Z', [{ item: 'B', units: 3 }], { staff: there });
      expect(await figures(there)).toMatchObject({ bills: 1, netPaise: 15_000 });
      expect(await figures(ravi)).toMatchObject({ bills: 1, netPaise: 11_800 });
    });

    it('starts again at midnight in India, not at midnight UTC', async () => {
      await staffAt(meena, '2026-11-18T18:29:00Z'); // 23:59 on the 18th
      expect((await mine(meena)).bills).toBe(2);
      await staffAt(meena, '2026-11-18T18:30:00Z'); // 00:00 on the 19th
      expect(await mine(meena)).toMatchObject({ date: '2026-11-19', bills: 0, netPaise: 0 });
      await sell(shop, '2026-11-18T18:31:00Z', [{ item: 'B', units: 1 }], { staff: meena });
      expect(await figures(meena)).toMatchObject({ bills: 1, netPaise: 5_000 });
    });

    it('shows nothing of another business', async () => {
      const other = await open('ownsalesother', 'unregistered');
      await at(other, NOW);
      const stranger = await addStaff(other, 'meena');
      await staffAt(stranger, NOW);
      expect(await figures(stranger)).toEqual({
        bills: 0,
        billedPaise: 0,
        returnedPaise: 0,
        netPaise: 0,
      });
    });

    it('needs the sell permission (#11)', async () => {
      await at(shop, NOW);
      const helper = await addStaff(shop, 'helper', ['stock.view']);
      await staffAt(helper, NOW);
      expect((await helper.browser.call('GET', '/dashboard/my-sales')).status).toBe(403);
    });
  });

  describe("what the owner's switches add for a staff login (08 #10, #11)", () => {
    let shop: Shop;
    let second: string;
    let cashier: Staff;
    const DEFAULTS = [
      'billing.sell',
      'customers.view',
      'customers.manage',
      'items.view',
      'stock.view',
    ];
    const ROUTES = [
      'sales',
      'profit',
      'payments',
      'udhaar',
      'stock',
      'attendance',
      'salary',
      'top-items',
    ];

    /** Sets the cashier's switches; answers which widgets the open login may read right after. */
    async function openedWith(permissions: string[]) {
      const saved = await shop.owner.call('PUT', `/staff/${cashier.id}/permissions`, {
        permissions,
        discountLimitBasisPoints: null,
        ownerPassword: PASSWORD,
      });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      const opened: string[] = [];
      for (const route of ROUTES) {
        const { status } = await cashier.browser.call('GET', `/dashboard/${route}`);
        if (status === 200) opened.push(route);
        else expect(status, route).toBe(403);
      }
      return opened;
    }

    beforeAll(async () => {
      shop = await open('switches', 'unregistered');
      await addItem(shop, { key: 'A', price: 10_000, cost: 8_000, opening: 50 });
      await at(shop, '2026-11-18T04:00:00Z');
      const branch = await addBranch(shop, 'Second shop', 'S2');
      second = branch.id;
      cashier = await addStaff(shop, 'cashier');
      await sell(shop, '2026-11-18T05:00:00Z', [{ item: 'A', units: 1 }]);
      await sell(shop, '2026-11-18T05:10:00Z', [{ item: 'A', units: 2 }], { who: branch.owner });
      await staffAt(cashier, NOW);
      await at(shop, NOW);
    });

    it('opens nothing but low stock by default', async () => {
      expect(await openedWith(DEFAULTS)).toEqual(['stock']);
    });

    it('opens exactly what each switch says, on the next click, and shuts it again', async () => {
      const sales = [...DEFAULTS, 'dashboard.sales'];
      expect(await openedWith(sales)).toEqual(['sales', 'payments', 'stock', 'top-items']);
      expect(await openedWith([...sales, 'dashboard.profit'])).toEqual([
        'sales',
        'profit',
        'payments',
        'stock',
        'top-items',
      ]);
      expect(await openedWith([...DEFAULTS, 'dashboard.udhaar'])).toEqual(['udhaar', 'stock']);
      expect(await openedWith([...DEFAULTS, 'attendance.view_all'])).toEqual([
        'stock',
        'attendance',
      ]);
      expect(await openedWith([...DEFAULTS, 'salary.view'])).toEqual(['stock', 'salary']);
      expect(await openedWith(DEFAULTS)).toEqual(['stock']);
    });

    it('shows low stock and top sellers only with the Items page behind them', async () => {
      const withoutItems = ['billing.sell', 'stock.view', 'dashboard.sales'];
      expect(await openedWith(withoutItems)).toEqual(['sales', 'payments']);
      expect(await openedWith(['billing.sell', 'items.view'])).toEqual([]);
    });

    it('always answers for the branch they are logged in at, whatever they ask for', async () => {
      await openedWith([...DEFAULTS, 'dashboard.sales', 'dashboard.profit']);
      const own = await widget<SalesWidget>(shop, 'sales', `?branch=${shop.branchId}`);
      expect(own.inclusivePaise.current).toBe(10_000);
      for (const branch of ['', '?branch=all', `?branch=${second}`]) {
        const path = `/dashboard/sales${branch}`;
        expect(await read<SalesWidget>(cashier.browser, path)).toEqual(own);
      }
      const profit = await read<ProfitWidget>(cashier.browser, '/dashboard/profit?branch=all');
      expect(profit.profit.current.profitPaise).toBe(2_000);
    });

    it('never sends udhaar collections without the udhaar switch, not even inside Payments', async () => {
      const sales = [...DEFAULTS, 'dashboard.sales'];
      await openedWith(sales);
      const without = await read<PaymentsWidget>(cashier.browser, '/dashboard/payments');
      expect(without.collections).toBeNull();
      expect(without.sales).toEqual([{ mode: 'cash', amountPaise: 10_000 }]);
      await openedWith([...sales, 'dashboard.udhaar']);
      const with_ = await read<PaymentsWidget>(cashier.browser, '/dashboard/payments');
      expect(with_.collections).toEqual([]);
    });

    it("keeps the branches' comparison and hiding widgets for the owner, whatever is on", async () => {
      await openedWith(STAFF_SWITCHES.map((entry) => entry.permission));
      expect((await cashier.browser.call('GET', '/dashboard/branches')).status).toBe(403);
      expect((await cashier.browser.call('GET', '/dashboard/layout')).status).toBe(403);
    });

    it('lets someone who sees the attendance of a branch they help at still open their own month', async () => {
      await openedWith([...DEFAULTS, 'attendance.view_all']);
      const allowed = await shop.owner.call('PUT', `/staff/${cashier.id}/branches`, {
        branchIds: [second],
        ownerPassword: PASSWORD,
      });
      expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
      const there = browser();
      await at({ ...shop, branchId: second }, NOW, there);
      const helping: Staff = { ...cashier, browser: counterOf(there) };
      await staffAt(helping, NOW);
      const people = await read<AttendancePerson[]>(helping.browser, '/attendance/people');
      expect(people.map((person) => person.id)).toEqual([cashier.id]);
    });
  });
});
