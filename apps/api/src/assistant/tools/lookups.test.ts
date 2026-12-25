// Integration test on a throwaway PostgreSQL (ADR 0013): the assistant's lookups (P3.2; Module 09
// #1-#13). One small shop whose figures can be worked out by hand, with a cancelled bill, a
// return and two branches; a second shop with the same records beside it, whose names or money must
// never show up; and a third with nothing in it.
import type { AddressInfo } from 'node:net';
import type { IncomingMessage, Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { createDatabase, items, type Database } from '@business-software/db';
import { startTestDatabase, type TestDatabase } from '@business-software/db/testing';
import {
  addDays,
  ASSISTANT_TOOLS,
  businessDate,
  calculateBill,
  cartToBillInput,
  formatPaise,
  linePrice,
  PERMISSIONS,
  priceCreditNote,
  type BillListPage,
  type CartLine,
  type CatalogueView,
  type ItemView,
  type Permission,
  type PurchaseView,
  type ReturnOptionsView,
  type SalaryMonthView,
  type SalesWidget,
} from '@business-software/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.js';
import { hashToken } from '../../auth/tokens.js';
import type { Caller, SessionResolver } from '../../http/session.js';
import { FakeClock } from '../../testing/browser.js';
import { inReadOnly } from './common.js';
import { LookupsService } from './lookups.service.js';

const CSRF = 'csrf-token-for-tests';
const PASSWORD = 'correct horse battery';
const GSTIN = '27ABCDE1234F1Z0';
/** Friday 25 December 2026, noon in India. */
const NOW = new Date('2026-12-25T06:30:00Z');
const DECEMBER = { from: '2026-12-01', to: '2026-12-25' };
const NOVEMBER = { from: '2026-11-01', to: '2026-11-25' };

const headerSessions: SessionResolver = {
  resolve(request: IncomingMessage) {
    const header = request.headers['x-test-caller'];
    return Promise.resolve(typeof header === 'string' ? (JSON.parse(header) as Caller) : null);
  },
  recordActivity: () => Promise.resolve(),
};

type Body = Record<string, unknown>;

const bag = {
  id: null,
  unitCode: 'bag',
  unitId: null,
  size: 10_000,
  sellingPrice: 580_000,
  mrp: null,
  soldAsPack: true,
  boughtAsPack: true,
};

interface Shop {
  owner: Caller;
  /** The owner, at the second branch. */
  station: Caller;
  asha: Caller;
  ravi: Caller;
  mainBranch: string;
}

describe('the lookups', () => {
  let server: TestDatabase;
  let admin: Database;
  let runtime: Database;
  let app: INestApplication;
  let base: string;
  let lookups: LookupsService;
  let shop: Shop;
  let other: Shop;
  let empty: Caller;
  const clock = new FakeClock();
  let signups = 0;

  async function call<T = Body>(method: string, path: string, caller: Caller | null, body?: Body) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-csrf-token': CSRF,
        'x-forwarded-for': `10.9.${String(signups)}.1`,
        ...(caller && { 'x-test-caller': JSON.stringify(caller) }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const answer = (await response.json()) as T;
    expect(response.ok, `${method} ${path}: ${JSON.stringify(answer)}`).toBe(true);
    return answer;
  }
  const rows = async <T extends Body>(text: string, values: unknown[]) =>
    (await admin.pool.query<T>(text, values)).rows;
  const paise = async (text: string, values: unknown[]) =>
    Number((await rows<{ n: string | null }>(text, values))[0]?.n ?? 0);
  /** `YYYY-MM-DD HH:MM` in India. */
  const at = (time: string) => {
    clock.time = Date.parse(`${time.replace(' ', 'T')}:00+05:30`);
  };

  async function signUp(name: string): Promise<Caller> {
    signups += 1;
    const { businessId } = await call<{ businessId: string }>('POST', '/signup', null, {
      businessName: name,
      businessType: 'kirana',
      phone: '1000000000',
      stateCode: '27',
      gstStatus: 'regular',
      email: `lookups-${String(signups)}@example.com`,
      password: PASSWORD,
    });
    const [owner] = await rows<{ id: string; branch_id: string }>(
      `select u.id, b.id as branch_id from users u join branches b using (business_id)
        where u.business_id = $1 and u.role = 'owner'`,
      [businessId],
    );
    await rows('update branches set name = $2 where business_id = $1', [
      businessId,
      `${name} Main Bazaar`,
    ]);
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

  /** Every name in the shop starts with `tag`, so one that leaks out can be seen. */
  async function open(tag: string): Promise<Shop> {
    at('2026-09-01 10:00');
    const owner = await signUp(tag.trim() === '' ? 'Sharma' : tag.trim());
    const { business } = await call<{ business: Body }>('GET', '/settings', owner);
    await call('PUT', '/settings/business', owner, {
      ...business,
      address: 'Market Road, Pune',
      pinCode: '411005',
      gstin: GSTIN,
    });
    const second = await call<{ id: string }>('POST', '/branches', owner, {
      name: `${tag}Station Road`,
      code: 'B2',
      address: 'Station Road, Pune',
      pinCode: '411001',
      stateCode: '27',
      gstin: GSTIN,
      drugLicence: null,
      fssai: null,
    });
    const station = { ...owner, branchId: second.id };
    const person = async (name: string, branchId: string): Promise<Caller> => {
      const [row] = await rows<{ id: string }>(
        `insert into users (business_id, role, username, name, password_hash, home_branch_id,
           joining_date, paid_leaves_per_month, overtime_rate_paise)
         values ($1, 'staff', $2, $3, 'x', $4, '2026-10-01', 1, 5000) returning id`,
        [owner.businessId, name.toLowerCase().replaceAll(' ', ''), `${tag}${name}`, branchId],
      );
      return { ...owner, userId: row?.id ?? '', role: 'staff', branchId };
    };
    const asha = await person('Asha Rao', owner.branchId);
    const ravi = await person('Ravi Kumar', second.id);

    // ---- Items: opening stock on 1 September ----
    const grains = await call<{ id: string }>('POST', '/categories', owner, {
      name: `${tag}Grains`,
    });
    const item = async (name: string, spec: Body, opening: number, unitCost: number | null) => {
      const made = await call<ItemView>('POST', '/items', owner, {
        kind: 'goods',
        name: `${tag}${name}`,
        hindiName: null,
        code: null,
        categoryId: null,
        brand: null,
        stockUnit: 'piece',
        wholesalePrice: null,
        purchasePrice: unitCost,
        mrp: null,
        priceIncludesTax: true,
        gstRate: 0,
        hsn: '1006',
        packs: [],
        levels: [],
        barcodes: [],
        ...spec,
      });
      if (opening > 0) {
        await call('POST', `/items/${made.id}/stock/opening`, owner, {
          quantity: opening * 1_000,
          unitCost,
          requestKey: crypto.randomUUID(),
        });
      }
      return made;
    };
    const atta = await item(
      'Atta',
      {
        hindiName: 'आटा',
        sellingPrice: 11_800,
        gstRate: 1_800,
        levels: [{ branchId: owner.branchId, lowStockLevel: 15_000 }],
      },
      20,
      6_000,
    );
    const rice = await item(
      'Basmati Rice',
      { sellingPrice: 5_000, stockUnit: 'kg', categoryId: grains.id },
      100,
      4_000,
    );
    // Never bought, so its cost isn't known.
    const oil = await item('Rice Bran Oil', { sellingPrice: 10_500, gstRate: 500 }, 0, null);
    const ghee = await item('Ghee', { sellingPrice: 60_000, packs: [bag] }, 5, 50_000);
    const sugar = await item('Sugar', { sellingPrice: 4_500, stockUnit: 'kg' }, 0, 4_000);
    await item('Home Delivery', { kind: 'service', sellingPrice: 2_000, hsn: '996812' }, 0, null);

    const customer = async (name: string, phone: string) =>
      (
        await call<{ id: string }>('POST', '/customers', owner, {
          name: `${tag}${name}`,
          phone,
          gstin: null,
          legalName: null,
          address: null,
          pinCode: null,
          stateCode: null,
          creditLimitPaise: 100_000,
        })
      ).id;
    const kumar = await customer('Ramesh Kumar', '9876500011');
    const gupta = await customer('Ramesh Gupta', '9876500012');
    // The shop typed a phone number into the name too.
    const sunita = await customer('Sunita 98765 00013', '9876500013');
    const purana = await customer('Purana Mitra', '9876500014');

    // ---- Bills ----
    const sell = async (
      who: Caller,
      time: string,
      sold: [ItemView, number][],
      customerId: string | null,
      mode = 'cash',
    ) => {
      at(time);
      const { items: list } = await call<CatalogueView>('GET', '/billing/catalogue', who);
      const catalogue = new Map(list.map((entry) => [entry.id, entry]));
      const lines = sold.map(([of, units]): CartLine => {
        const entry = catalogue.get(of.id);
        if (entry === undefined || entry.archived) throw new Error('No such item');
        return {
          itemId: of.id,
          packId: null,
          quantityThousandths: units * 1_000,
          shownUnitPricePaise: linePrice(entry, null, 'retail'),
        };
      });
      const total = calculateBill(
        cartToBillInput(
          { priceList: 'retail', placeOfSupplyStateCode: '27', lines },
          { scheme: 'regular', supplierStateCode: '27', catalogue },
        ),
      ).grandTotalPaise;
      await call('POST', '/bills', who, {
        billKey: crypto.randomUUID(),
        priceList: 'retail',
        customerId,
        placeOfSupplyStateCode: '27',
        lines,
        payments: [{ mode, amountPaise: total }],
        shownGrandTotalPaise: total,
      });
      return (await call<BillListPage>('GET', '/bills', who)).bills[0]?.id ?? '';
    };
    await sell(owner, '2026-11-02 11:00', [[rice, 1]], purana, 'udhaar'); // 50
    await sell(owner, '2026-11-10 11:00', [[atta, 2]], kumar); // 236
    const returned = await sell(asha, '2026-12-01 10:15', [[atta, 3]], kumar); // 354
    await sell(owner, '2026-12-04 18:30', [[rice, 4]], null, 'upi'); // 200
    const mixed: [ItemView, number][] = [
      [atta, 1],
      [rice, 2],
    ];
    await sell(asha, '2026-12-05 18:45', mixed, gupta, 'udhaar'); // 218
    await sell(station, '2026-12-08 10:05', [[oil, 2]], sunita); // 210
    const wrong = await sell(asha, '2026-12-09 12:00', [[rice, 10]], kumar); // 500, cancelled
    await call('POST', `/bills/${wrong}/cancel`, owner, {
      requestKey: crypto.randomUUID(),
      reason: 'Wrong item, call 9876500099',
    });
    at('2026-12-11 11:00');
    const options = await call<ReturnOptionsView>(
      'GET',
      `/bills/${returned}/return-options`,
      owner,
    );
    await call('POST', `/bills/${returned}/credit-notes`, owner, {
      requestKey: crypto.randomUUID(),
      lines: [{ lineNo: 1, quantityThousandths: 1_000, toShelf: true }],
      reason: 'changed_mind',
      note: null,
      restMode: 'cash',
      reference: null,
      shownRefundPaise: priceCreditNote(options.lines, new Map([[1, 1_000]])).refundPaise, // 118
    });
    await sell(asha, '2026-12-25 11:30', [[rice, 1]], null); // 50

    // ---- Udhaar paid back ----
    at('2026-12-20 10:00');
    const pay = (customerId: string, amountPaise: number, mode: string) =>
      call('POST', '/udhaar/payments', owner, {
        requestKey: crypto.randomUUID(),
        customerId,
        amountPaise,
        mode,
      });
    await pay(purana, 2_000, 'cash');
    // More than she owes: an advance.
    await pay(sunita, 10_000, 'upi');

    // ---- Suppliers: 10 kg of sugar for ₹400, ₹100 of it paid, and one bill typed twice ----
    at('2026-12-12 10:00');
    const supplier = async (name: string, gstin: string | null) =>
      (
        await call<{ id: string }>('POST', '/suppliers', owner, {
          name: `${tag}${name}`,
          phone: '9876500021',
          gstin,
          stateCode: '27',
          creditDays: 30,
        })
      ).id;
    const traders = await supplier('Gupta Traders', GSTIN);
    await supplier('Gupta Stores', null);
    const buy = (billNumber: string, billDate: string) =>
      call<PurchaseView>('POST', '/purchases', owner, {
        requestKey: crypto.randomUUID(),
        supplierId: traders,
        billNumber,
        billDate,
        pricesIncludeTax: false,
        lines: [
          {
            itemId: sugar.id,
            packId: null,
            quantityThousandths: 10_000,
            freeThousandths: 0,
            unitCostPaise: 4_000,
            rateBasisPoints: 0,
          },
        ],
        otherCharges: null,
        billTotalPaise: 40_000,
        payments: [{ mode: 'cash', amountPaise: 10_000, reference: null }],
      });
    await buy('8-2026-12345', '2026-12-10');
    const twice = await buy('G-2', '2026-12-11');
    await call('POST', `/purchases/${twice.id}/cancel`, owner, {
      requestKey: crypto.randomUUID(),
      reason: 'Typed twice',
    });

    // ---- Written off, and a new price ----
    at('2026-12-15 16:20');
    await call('POST', `/items/${rice.id}/stock/adjustments`, owner, {
      quantity: -2_000,
      reason: 'damaged',
      note: 'Wet, told +91 98765-00098',
      requestKey: crypto.randomUUID(),
    });
    await call(
      'PUT',
      `/items/${ghee.id}`,
      owner,
      asUpdate(ghee, {
        sellingPrice: 65_000,
        packs: [{ ...bag, id: ghee.packs[0]?.id, sellingPrice: 620_000, mrp: 700_000 }],
      }),
    );

    // ---- Attendance and salary ----
    at('2026-12-24 20:00');
    const mark = (date: string, status: string, extra: Body = {}) =>
      call('PUT', `/attendance/${asha.userId}/${date}`, owner, {
        status,
        version: null,
        reason: 'Checked the notebook',
        ...extra,
      });
    await mark('2026-12-02', 'absent');
    await mark('2026-12-03', 'paid_leave');
    await mark('2026-12-04', 'present', { late: true });
    await mark('2026-12-07', 'half_day');
    await mark('2026-12-08', 'present', { overtimeMinutes: 90 });
    for (const [who, amountPaise] of [
      [asha, 1_000_000],
      [ravi, 900_000],
    ] as const) {
      await call('POST', `/staff/${who.userId}/salary-rates`, owner, {
        fromMonth: '2026-11',
        kind: 'monthly',
        amountPaise,
      });
    }
    await call('POST', `/salary/people/${asha.userId}/months/2026-11/finalize`, owner, {
      requestKey: crypto.randomUUID(),
      payablePaise: 1_000_000,
    });
    const money = (what: string, amountPaise: number) =>
      call('POST', `/salary/people/${asha.userId}/${what}`, owner, {
        requestKey: crypto.randomUUID(),
        amountPaise,
        mode: 'cash',
      });
    await money('payments', 400_000);
    await money('advances', 50_000);
    return { owner, station, asha, ravi, mainBranch: owner.branchId };
  }

  /** What the edit screen sends back. */
  function asUpdate(item: ItemView, changes: Body): Body {
    return {
      kind: item.kind,
      name: item.name,
      hindiName: item.hindiName,
      code: item.code,
      categoryId: item.categoryId,
      brand: item.brand,
      stockUnit: item.stockUnit,
      sellingPrice: item.sellingPrice,
      wholesalePrice: item.wholesalePrice,
      purchasePrice: item.purchasePrice,
      mrp: item.mrp,
      priceIncludesTax: item.priceIncludesTax,
      gstRate: item.gstRate,
      hsn: item.hsn,
      packs: [],
      levels: [],
      version: item.version,
      ...changes,
    };
  }

  /** What the model gets for a question, with the scope the person sees. */
  async function ask(caller: Caller, name: string, input: unknown, now = NOW) {
    clock.time = now.getTime();
    const result = await lookups.run(caller, name, input, now);
    if ('invalid' in result) throw new Error(result.invalid);
    if (result.answer.refused) throw new Error('refused');
    return result.answer;
  }
  const data = async (caller: Caller, name: string, input: unknown, now = NOW) =>
    (await ask(caller, name, input, now)).data;
  const refused = async (caller: Caller, name: string, input: unknown) => {
    const result = await lookups.run(caller, name, input, NOW);
    expect(result, `${name} ${JSON.stringify(input)}`).toEqual({ answer: { refused: true } });
  };
  const invalid = async (name: string, input: unknown) => {
    const result = await lookups.run(shop.owner, name, input, NOW);
    if (!('invalid' in result)) throw new Error(`Not invalid: ${JSON.stringify(input)}`);
    return result.invalid;
  };
  const as = (caller: Caller, permissions: Permission[]): Caller => ({ ...caller, permissions });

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
    lookups = app.get(LookupsService);
    shop = await open('');
    other = await open('Zzz ');
    empty = await signUp('Empty');
  }, 240_000);

  afterAll(async () => {
    await app.close();
    await runtime.close();
    await admin.close();
    await server.stop();
  });

  // ---- What the model is told ----

  describe('definitions', () => {
    it('are the same list in the same order every time', () => {
      expect(lookups.definitions().map(({ name }) => name)).toEqual([...ASSISTANT_TOOLS]);
      expect(JSON.stringify(lookups.definitions())).toBe(JSON.stringify(lookups.definitions()));
    });

    it('carry a plain closed schema and a description without em dashes', () => {
      for (const { name, description, input_schema: schema } of lookups.definitions()) {
        expect(schema, name).toMatchObject({ type: 'object', additionalProperties: false });
        expect(Object.keys(schema), name).not.toContain('$schema');
        expect(JSON.stringify(schema), name).not.toMatch(/\$ref|\$defs|—/);
        expect(description, name).not.toContain('—');
        expect(description.length, name).toBeGreaterThan(40);
      }
    });
  });

  it('answers a text to correct itself with, whatever the model sends', async () => {
    const result = await lookups.run(shop.owner, 'drop_tables', {}, NOW);
    expect(result).toEqual({ invalid: expect.stringContaining('festival_dates') as string });
    expect(await invalid('sales', null)).toContain('Wrong input');
    expect(await invalid('sales', { period: { from: '2026-02-30', to: '2026-03-01' } })).toContain(
      'real date',
    );
    const backwards = { from: '2026-12-25', to: '2026-12-01' };
    expect(await invalid('sales', { period: backwards })).toContain("can't be before");
    expect(await invalid('sales', { period: { from: '2024-01-01', to: '2026-12-25' } })).toContain(
      '366 days',
    );
    // A business is never a question's to name.
    const smuggled = { period: DECEMBER, businessId: other.owner.businessId };
    expect(await invalid('sales', smuggled)).toContain('businessId');
    expect(await invalid('customers', { kind: 'by_sales' })).toContain('Needed for by_sales');
    expect(await invalid('udhaar', { kind: 'owing', branch: 'Main' })).toContain('all branches');
    expect(await invalid('stock', { kind: 'item' })).toContain('Needed for kind item');
    // "Who owed in November?" must not be answered with who owes today.
    expect(await invalid('udhaar', { kind: 'owing', period: NOVEMBER })).toContain('as of now');
    expect(await invalid('customers', { kind: 'not_come', period: NOVEMBER })).toContain(
      'counts back from today',
    );
  });

  it("can't write: its transaction is read only", async () => {
    const write = inReadOnly(runtime, shop.owner, (tx) => tx.update(items).set({ name: 'Hacked' }));
    await expect(write).rejects.toMatchObject({ cause: { code: '25006' } });
  });

  // ---- Sales ----

  describe('sales', () => {
    it('is bills less returns, without the cancelled bill, as plain SQL has it', async () => {
      const { scope, data: december } = await ask(shop.owner, 'sales', { period: DECEMBER });
      expect(scope).toEqual(DECEMBER);
      expect(december).toMatchObject({
        covers: DECEMBER,
        netSales: '₹914.00', // 354 + 200 + 218 + 210 + 50 - 118
        netSalesWithoutGst: '₹850.00', // 300 + 200 + 200 + 200 + 50 - 100
        bills: 5,
        averageBill: '₹206.40', // 1,032 / 5: the return doesn't pull it down
        goodsReturned: '₹118.00',
      });
      const values = [shop.owner.businessId, DECEMBER.from, DECEMBER.to];
      const billed = await paise(
        `select sum(grand_total_paise) n from bills b
          where business_id = $1 and business_date between $2 and $3
            and not exists (select 1 from bill_cancellations c where c.bill_id = b.id)`,
        values,
      );
      const back = await paise(
        `select sum(refund_paise) n from credit_notes
          where business_id = $1 and business_date between $2 and $3`,
        values,
      );
      expect(december.netSales).toBe(formatPaise(billed - back));
    });

    it("says the dashboard's own figures", async () => {
      clock.time = NOW.getTime();
      const query = `range=custom&from=${DECEMBER.from}&to=${DECEMBER.to}`;
      const widget = await call<SalesWidget>('GET', `/dashboard/sales?${query}`, shop.owner);
      const answer = await data(shop.owner, 'sales', { period: DECEMBER });
      expect(answer.netSales).toBe(formatPaise(widget.inclusivePaise.current));
      expect(answer.netSalesWithoutGst).toBe(formatPaise(widget.exclusivePaise.current));
      expect(answer.bills).toBe(widget.bills.current);
    });

    it('compares with an earlier period, and works out the change', async () => {
      const compared = await data(shop.owner, 'sales', {
        period: DECEMBER,
        compare_with: NOVEMBER,
      });
      expect(compared).toMatchObject({
        earlierPeriod: { netSales: '₹286.00', bills: 2 },
        changeInNetSales: '+219.58%', // 628 / 286
        differenceInNetSales: '₹628.00',
        changeInBills: '+150%',
        notes: ['Today is not over yet.'],
      });
      const longer = { from: '2026-11-01', to: '2026-11-30' };
      expect(
        (await data(shop.owner, 'sales', { period: DECEMBER, compare_with: longer })).notes,
      ).toContain('The periods are not equally long: 25 and 30 days.');
    });

    it('counts yesterday only up to the same time as today', async () => {
      const [today, yesterday] = [
        { from: '2026-12-05', to: '2026-12-05' },
        { from: '2026-12-04', to: '2026-12-04' },
      ];
      const question = { period: today, compare_with: yesterday };
      // Yesterday's only bill was at 18:30, so at 18:00 there is nothing to compare with yet.
      const early = await data(shop.owner, 'sales', question, new Date('2026-12-05T12:30:00Z'));
      expect(early).toMatchObject({ earlierPeriod: { bills: 0 } });
      expect(early.notes).toEqual(['Yesterday is counted up to the same time as now, 18:00.']);
      const late = await data(shop.owner, 'sales', question, new Date('2026-12-05T13:30:00Z'));
      expect(late).toMatchObject({ earlierPeriod: { netSales: '₹200.00' }, changeInBills: '0%' });
    });

    it('splits by day, with the best and the lowest one', async () => {
      const period = { from: '2026-12-01', to: '2026-12-11' };
      const { split } = await data(shop.owner, 'sales', { period, by: 'day' });
      expect(split).toMatchObject({
        bestDay: { date: '2026-12-01', netSales: '₹354.00' },
        lowestDayWithBills: { date: '2026-12-04', weekday: 'Friday', netSales: '₹200.00' },
        daysWithoutBills: 7,
        order: 'by date',
      });
      const days = (split as { rows: { date: string; netSales: string }[] }).rows;
      expect(days).toHaveLength(11);
      // The return counts on the day the goods came back.
      expect(days.at(-1)).toMatchObject({ date: '2026-12-11', netSales: '-₹118.00', bills: 0 });
      const month = await data(shop.owner, 'sales', { period: DECEMBER, by: 'day' });
      expect(month.split).toMatchObject({
        order: 'best day first',
        rowsShown: 20,
        moreRows: 5,
      });
    });

    it('averages each weekday over how often it came', async () => {
      const { split } = await data(shop.owner, 'sales', { period: DECEMBER, by: 'weekday' });
      const days = (split as { rows: { weekday: string }[] }).rows;
      // Four Fridays: 200, -118, 0 and 50. Four Tuesdays: 354 and 210.
      expect(days[0]).toEqual({
        weekday: 'Tuesday',
        days: 4,
        bills: 2,
        averageNetSalesPerDay: '₹141.00',
        netSales: '₹564.00',
      });
      expect(days.find((row) => row.weekday === 'Friday')).toMatchObject({
        days: 4,
        bills: 2,
        netSales: '₹132.00',
        averageNetSalesPerDay: '₹33.00',
      });
      const before = { from: '2026-10-01', to: '2026-11-02' };
      const early = await data(shop.owner, 'sales', { period: before, by: 'weekday' });
      expect(early.notes).toEqual([
        'Averages count the days from 2026-11-02, the day of the first bill.',
      ]);
      expect(early.split).toMatchObject({ rows: [{ weekday: 'Monday', days: 1 }] });
    });

    it('splits by hour in India, branch, payment mode and person', async () => {
      const split = async (by: string, extra: Body = {}) =>
        (await data(shop.owner, 'sales', { period: DECEMBER, by, ...extra })).split;
      expect(await split('hour')).toMatchObject({
        rows: [
          { time: '10:00 to 11:00', netSales: '₹564.00', bills: 2 },
          { time: '18:00 to 19:00', netSales: '₹418.00', bills: 2 },
          { time: '11:00 to 12:00', netSales: '-₹68.00', bills: 1 },
        ],
      });
      expect(await split('branch', { compare_with: NOVEMBER })).toMatchObject({
        rows: [
          { branch: 'Sharma Main Bazaar', netSales: '₹704.00', change: '+146.15%' },
          {
            branch: 'Station Road',
            netSales: '₹210.00',
            change: 'no earlier figure to compare with',
          },
        ],
      });
      expect(await split('payment_mode')).toEqual({
        rows: [
          { mode: 'cash', billsPaid: '₹614.00', refunded: '₹118.00' },
          { mode: 'udhaar', billsPaid: '₹218.00', refunded: '₹0.00' },
          { mode: 'upi', billsPaid: '₹200.00', refunded: '₹0.00' },
        ],
      });
      // The return comes off Asha, who made the bill, not off the owner who took it back.
      expect(await split('person')).toMatchObject({
        rows: [
          { person: 'Asha Rao', netSales: '₹504.00', bills: 3 },
          { person: 'Owner', netSales: '₹410.00', bills: 2 },
        ],
      });
    });

    it('says when a period has not started', async () => {
      const period = { from: '2027-01-01', to: '2027-01-31' };
      expect(await data(shop.owner, 'sales', { period })).toEqual({
        covers: period,
        notes: ['This period has not started yet.'],
      });
    });
  });

  // ---- Items, profit, customers ----

  it('ranks items by sales, quantity, profit and margin', async () => {
    const ranked = async (input: Body) =>
      (await data(shop.owner, 'top_items', { period: DECEMBER, ...input })) as {
        rows: Body[];
        notes?: string[];
      };
    expect((await ranked({ by: 'sales' })).rows).toEqual([
      { item: 'Atta', hindiName: 'आटा', netSales: '₹354.00', quantity: '3 piece' },
      { item: 'Basmati Rice', netSales: '₹350.00', quantity: '7 kg' },
      { item: 'Rice Bran Oil', netSales: '₹210.00', quantity: '2 piece' },
    ]);
    expect((await ranked({ by: 'quantity', order: 'worst' })).rows[0]).toMatchObject({
      item: 'Rice Bran Oil',
    });
    // Atta 300 - 180; rice 350 - 280; what the oil cost isn't known.
    const profit = await ranked({ by: 'profit' });
    expect(profit.rows).toMatchObject([
      { item: 'Atta', grossProfit: '₹120.00', margin: '40%' },
      { item: 'Basmati Rice', grossProfit: '₹70.00', margin: '20%' },
    ]);
    expect(profit.notes?.join()).toContain('₹200.00');
    expect((await ranked({ by: 'margin', order: 'worst' })).rows[0]).toMatchObject({
      item: 'Basmati Rice',
    });
    const grains = await ranked({ by: 'sales', category: 'grains' });
    expect(grains.rows).toHaveLength(1);
    expect(grains).toMatchObject({ netSalesOfCategory: grains.rows[0]?.netSales });
    expect((await ranked({ by: 'quantity', item: 'आटा' })).rows).toEqual([
      { item: 'Atta', hindiName: 'आटा', netSales: '₹354.00', quantity: '3 piece' },
    ]);
    expect(await ranked({ by: 'sales', item: 'rice' })).toEqual({
      ambiguous: ['Basmati Rice', 'Rice Bran Oil'],
    });
    // One item's sales must not read as its whole category's.
    const both = { period: DECEMBER, by: 'sales', item: 'atta', category: 'grains' };
    expect(await invalid('top_items', both)).toContain('Leave out when item is given');
    expect((await ranked({ by: 'sales', customer: 'ramesh kumar' })).rows).toEqual([
      { item: 'Atta', hindiName: 'आटा', netSales: '₹236.00', quantity: '2 piece' },
    ]);
    expect((await ranked({ by: 'sales', branch: 'station' })).rows).toMatchObject([
      { item: 'Rice Bran Oil' },
    ]);
  });

  it('gives the gross profit, and what it leaves out', async () => {
    const answer = await data(shop.owner, 'profit', { period: DECEMBER, compare_with: NOVEMBER });
    expect(answer).toMatchObject({
      grossProfit: '₹190.00',
      salesCounted: '₹650.00',
      costOfThoseSales: '₹460.00',
      margin: '29.23%',
      // Atta 200 - 120, rice 50 - 40.
      earlierPeriod: { grossProfit: '₹90.00' },
      changeInGrossProfit: '+111.11%',
      differenceInGrossProfit: '₹100.00',
    });
    const notes = (answer.notes as string[]).join(' ');
    expect(notes).toContain('other expenses are not taken off');
    expect(notes).toContain('Sales of ₹200.00 are not counted');
  });

  it('ranks named customers, and says bills without a name are left out', async () => {
    const bySales = await data(shop.owner, 'customers', { kind: 'by_sales', period: DECEMBER });
    expect(bySales).toMatchObject({
      rows: [
        { customer: 'Ramesh Kumar', netSales: '₹236.00', bills: 1 },
        { customer: 'Ramesh Gupta', netSales: '₹218.00', bills: 1 },
        { customer: 'Sunita (number hidden)', netSales: '₹210.00', bills: 1 },
      ],
      customersWhoBought: 3,
      billsWithoutAName: { bills: 2, netSales: '₹250.00' },
    });
    expect((bySales.notes as string[])[0]).toContain('Only named customers count');
    const gupta = { kind: 'by_sales', period: DECEMBER, customer: 'gupta' };
    expect(await data(shop.owner, 'customers', gupta)).toMatchObject({
      covers: { name: 'Ramesh Gupta' },
      customer: 'Ramesh Gupta',
      netSales: '₹218.00',
      bills: 1,
    });

    const all = { from: '2026-11-01', to: '2026-12-25' };
    const byBills = await data(shop.owner, 'customers', { kind: 'by_bills', period: all });
    expect((byBills.rows as Body[])[0]).toMatchObject({ customer: 'Ramesh Kumar', bills: 2 });

    const fresh = await data(shop.owner, 'customers', { kind: 'new_and_repeat', period: DECEMBER });
    expect(fresh).toMatchObject({
      newCustomers: { customers: 2, netSales: '₹428.00', bills: 2 },
      repeatCustomers: { customers: 1, netSales: '₹236.00', bills: 1 },
    });

    const main = { kind: 'new_and_repeat', period: DECEMBER, branch: 'Main Bazaar' };
    expect((await data(shop.owner, 'customers', main)).notes).toContain(
      'New means their first bill at this branch.',
    );

    expect(await data(shop.owner, 'customers', { kind: 'not_come' })).toMatchObject({
      customers: 1,
      rows: [
        {
          customer: 'Purana Mitra',
          lastBill: '2026-11-02',
          daysAgo: 53,
          boughtInAll: '₹50.00',
        },
      ],
    });
    const mitra = { kind: 'not_come', customer: 'purana' };
    expect(await data(shop.owner, 'customers', mitra)).toMatchObject({
      customer: 'Purana Mitra',
      lastBill: '2026-11-02',
      daysAgo: 53,
    });
    // The cancelled bill of the 9th is no visit: Kumar last came on the 1st, 24 days ago.
    const lately = await data(shop.owner, 'customers', { kind: 'not_come', days: 24 });
    expect((lately.rows as Body[]).map((row) => row.customer)).toEqual([
      'Ramesh Kumar',
      'Purana Mitra',
    ]);
  });

  // ---- Udhaar ----

  it('says who owes, since when, who is late and what was collected', async () => {
    expect(await data(shop.owner, 'udhaar', { kind: 'owing' })).toEqual({
      owedInAll: '₹248.00',
      customersOwing: 2,
      overdueInAll: '₹30.00',
      order: 'owes most first',
      rows: [
        { customer: 'Ramesh Gupta', owes: '₹218.00', since: '2026-12-05', overdue: '₹0.00' },
        { customer: 'Purana Mitra', owes: '₹30.00', since: '2026-11-02', overdue: '₹30.00' },
      ],
      notes: ['As of now, and what a customer owes is one balance for all branches.'],
    });
    const owed = await paise(
      `select sum(balance_paise) n from udhaar_accounts
        where business_id = $1 and balance_paise > 0`,
      [shop.owner.businessId],
    );
    expect(owed).toBe(24_800);

    // The November bill fell due 30 days later, on 2 December.
    expect(await data(shop.owner, 'udhaar', { kind: 'overdue', days: 23 })).toMatchObject({
      overdueInAll: '₹30.00',
      rows: [{ customer: 'Purana Mitra', overdue: '₹30.00', oldestIsDaysLate: 23 }],
    });
    expect(await data(shop.owner, 'udhaar', { kind: 'overdue', days: 24 })).toMatchObject({
      customersOverdue: 0,
      rows: [],
    });
    expect(await data(shop.owner, 'udhaar', { kind: 'collected', period: DECEMBER })).toMatchObject(
      { collected: '₹120.00', payments: 2 },
    );
    expect(
      await data(shop.owner, 'udhaar', { kind: 'collected', period: DECEMBER, customer: 'purana' }),
    ).toMatchObject({ covers: { name: 'Purana Mitra' }, collected: '₹20.00', payments: 1 });
    // She paid ₹100 more than she owed.
    expect(await data(shop.owner, 'udhaar', { kind: 'owing', customer: 'Sunita' })).toMatchObject({
      owes: '₹0.00',
      advancePaidByCustomer: '₹100.00',
    });
  });

  // ---- Staff ----

  it('counts leave, lateness and overtime as the register does', async () => {
    const own = await data(shop.owner, 'attendance', { period: DECEMBER, person: 'asha' });
    expect(own).toMatchObject({
      person: 'Asha Rao',
      daysOffTaken: 2.5,
      absent: 1,
      paidLeave: 1,
      halfDays: 1,
      lateDays: 1,
      overtime: '1.5 hours',
      paidLeavesAllowedPerMonth: 1,
      daysOffAndLate: [
        { date: '2026-12-02', what: 'absent' },
        { date: '2026-12-03', what: 'paid leave' },
        { date: '2026-12-04', what: 'late' },
        { date: '2026-12-07', what: 'half day' },
      ],
    });
    expect((own.notes as string[])[0]).toContain('counts as present');
    const all = await data(shop.owner, 'attendance', { period: DECEMBER });
    expect((all.rows as Body[]).map((row) => row.person)).toEqual(['Asha Rao', 'Ravi Kumar']);
    const station = { period: DECEMBER, branch: 'Station Road' };
    expect((await data(shop.owner, 'attendance', station)).rows).toMatchObject([
      { person: 'Ravi Kumar', daysOffTaken: 0 },
    ]);
  });

  it("gives the Salary page's own figures", async () => {
    // November, the last finished month: Asha's is finalized, Ravi's still a draft.
    const all = await data(shop.owner, 'salaries', {});
    expect(all).toMatchObject({
      covers: { from: '2026-11-01', to: '2026-11-30' },
      payOfTheMonth: '₹19,000.00',
      stillDueInAll: '₹6,000.00',
      peopleStillDue: 1,
      advancesLeft: '₹500.00',
      rows: [
        {
          person: 'Asha Rao',
          status: 'finalized',
          pay: '₹10,000.00',
          stillDueInAll: '₹6,000.00',
          advanceLeft: '₹500.00',
        },
        { person: 'Ravi Kumar', status: 'draft, can still change', pay: '₹9,000.00' },
      ],
    });
    const { people } = await call<SalaryMonthView>('GET', '/salary/months/2026-11', shop.owner);
    expect(people.map((row) => formatPaise(row.slip.payablePaise))).toEqual(
      (all.rows as Body[]).map((row) => row.pay),
    );
    expect(await data(shop.owner, 'salaries', { person: 'Asha' })).toMatchObject({
      stillDueForThisMonth: '₹6,000.00',
      parts: { basic: '₹10,000.00' },
    });
  });

  // ---- Stock, purchases, activity ----

  it("reads one item's stock, by its Hindi name too", async () => {
    const atta = await data(shop.owner, 'stock', { kind: 'item', item: 'आटा' });
    // 20 - 2 - 3 - 1 + 1 came back.
    expect(atta).toMatchObject({
      covers: { name: 'Atta' },
      stockInAll: '15 piece',
      rows: [
        {
          branch: 'Sharma Main Bazaar',
          stock: '15 piece',
          low: true,
          lowStockLevel: '15 piece',
          // Sold on two days of the last 30.
          lastsAboutDays: 'not enough sales to say',
        },
        { branch: 'Station Road', stock: '0 piece' },
      ],
    });
    // 100 - 1 - 7 sold - 2 damaged; 7 kg in 30 days.
    const rice = await data(shop.owner, 'stock', { kind: 'item', item: 'basmati' });
    expect((rice.rows as Body[])[0]).toMatchObject({
      stock: '90 kg',
      averageDailySales: '0.233 kg',
      lastsAboutDays: 385.7,
    });
    expect(await data(shop.owner, 'stock', { kind: 'item', item: 'delivery' })).toMatchObject({
      notes: ['A service has no stock.'],
    });
  });

  it('lists what is low, what runs out and what does not sell', async () => {
    expect(await data(shop.owner, 'stock', { kind: 'low' })).toMatchObject({
      itemsLowOrOut: 1,
      itemsOut: 0,
      rows: [{ item: 'Atta', stock: '15 piece', lowStockLevel: '15 piece' }],
    });
    expect(await data(shop.owner, 'stock', { kind: 'running_out' })).toMatchObject({
      withinDays: 7,
      items: 0,
      itemsWithNotEnoughSalesToSay: 2,
    });
    expect(await data(shop.owner, 'stock', { kind: 'running_out', days: 386 })).toMatchObject({
      rows: [{ item: 'Basmati Rice', branch: 'Sharma Main Bazaar', lastsAboutDays: 385.7 }],
    });
    // The sugar came in two weeks ago, so it isn't dead stock yet.
    expect(await data(shop.owner, 'stock', { kind: 'not_sold' })).toMatchObject({
      items: 1,
      rows: [{ item: 'Ghee', stock: '5 piece', lastSold: 'never' }],
    });
    expect((await data(shop.owner, 'stock', { kind: 'not_sold', days: 20 })).rows).toMatchObject([
      { item: 'Ghee' },
      { item: 'Atta', lastSold: '2026-12-05', daysAgo: 20 },
    ]);
  });

  it('adds up purchases without the cancelled one', async () => {
    const total = { bought: '₹400.00', bills: 1, unpaidWhenEntered: '₹300.00' };
    expect(await data(shop.owner, 'purchases', { period: DECEMBER })).toMatchObject({
      ...total,
      rows: [{ supplier: 'Gupta Traders', ...total }],
    });
    const by = async (input: Body) =>
      (await data(shop.owner, 'purchases', { period: DECEMBER, ...input })).rows;
    expect(await by({ by: 'item' })).toEqual([
      { item: 'Sugar', quantity: '10 kg', bought: '₹400.00' },
    ]);
    expect(await by({ by: 'bill', supplier: 'gupta traders' })).toEqual([
      {
        date: '2026-12-10',
        supplier: 'Gupta Traders',
        billNumber: '8-2026-12345',
        total: '₹400.00',
        unpaidWhenEntered: '₹300.00',
        dueDate: '2027-01-09',
      },
    ]);
    expect(await by({ item: 'sugar' })).toEqual([
      {
        date: '2026-12-10',
        supplier: 'Gupta Traders',
        quantity: '10 kg',
        costPerUnit: '₹40.00 per kg',
        total: '₹400.00',
      },
    ]);
  });

  it('tells the owner who cancelled, took back, wrote off and repriced', async () => {
    const activity = (kind: string, input: Body = {}, now = NOW) =>
      data(shop.owner, 'activity', { kind, period: DECEMBER, ...input }, now);
    expect(await activity('cancelled_bills')).toMatchObject({
      count: 1,
      billsWorth: '₹500.00',
      byPerson: [{ person: 'Owner', count: 1 }],
      rows: [
        {
          date: '2026-12-09',
          time: '12:00',
          who: 'Owner',
          amount: '₹500.00',
          reason: 'Wrong item, call (number hidden)',
          billMadeBy: 'Asha Rao',
        },
      ],
    });
    expect(await activity('returns')).toMatchObject({
      count: 1,
      refunded: '₹118.00',
      rows: [{ date: '2026-12-11', time: '11:00', refund: '₹118.00', reason: 'changed mind' }],
    });
    expect(await activity('returns', { branch: 'Station Road' })).toMatchObject({ count: 0 });
    expect(await activity('stock_write_offs')).toMatchObject({
      count: 1,
      costOfStock: '₹80.00',
      rows: [
        {
          item: 'Basmati Rice',
          quantity: '2 kg',
          cost: '₹80.00',
          reason: 'damaged',
          note: 'Wet, told (number hidden)',
        },
      ],
    });
    // The entry log keeps the database's own time, so this looks at the real today. The sugar's
    // purchase is in the log too, but it changed no price.
    const today = businessDate(new Date());
    const period = { from: addDays(today, -1), to: today };
    expect(await activity('price_changes', { period }, new Date())).toMatchObject({
      count: 1,
      rows: [
        {
          item: 'Ghee',
          who: 'Owner',
          changes: [
            { price: 'selling price', from: '₹600.00', to: '₹650.00' },
            { price: 'bag price', from: '₹5,800.00', to: '₹6,200.00' },
            { price: 'bag MRP', from: 'none', to: '₹7,000.00' },
          ],
        },
      ],
    });
  });

  it('knows the festivals, and says which Eid dates are only expected', async () => {
    expect(await data(shop.owner, 'festival_dates', { festival: 'diwali', year: 2026 })).toEqual({
      rows: [{ festival: 'Diwali (Lakshmi Puja)', date: '2026-11-08', weekday: 'Sunday' }],
    });
    const eid = await data(shop.owner, 'festival_dates', { festival: 'eid_al_fitr' });
    expect(eid.rows).toMatchObject([
      { date: '2024-04-11' },
      { date: '2025-03-31' },
      { date: '2026-03-21' },
      { date: '2027-03-10', expected: true },
      { date: '2028-02-27', expected: true },
    ]);
    expect((eid.rows as Body[])[2]).not.toHaveProperty('expected');
    expect((await data(shop.owner, 'festival_dates', { year: 2031 })).notes).toEqual([
      'That year is not in the table.',
    ]);
  });

  // ---- Names ----

  it('takes one match, asks about several, and says when there is none', async () => {
    const owing = (customer: string) => data(shop.owner, 'udhaar', { kind: 'owing', customer });
    expect(await owing('RAMESH')).toEqual({ ambiguous: ['Ramesh Gupta', 'Ramesh Kumar'] });
    expect(await owing('gupta')).toMatchObject({ covers: { name: 'Ramesh Gupta' } });
    expect(await owing('Mahesh')).toEqual({ notFound: 'Mahesh' });
    expect(await data(shop.owner, 'stock', { kind: 'item', item: 'rice' })).toEqual({
      ambiguous: ['Basmati Rice', 'Rice Bran Oil'],
    });
    const gupta = { period: DECEMBER, supplier: 'gupta' };
    expect(await data(shop.owner, 'purchases', gupta)).toEqual({
      ambiguous: ['Gupta Stores', 'Gupta Traders'],
    });
    const nowhere = { period: DECEMBER, branch: 'Nagpur' };
    expect(await data(shop.owner, 'sales', nowhere)).toEqual({ notFound: 'Nagpur' });
    // Nor does another business's name exist.
    expect(await owing('Zzz')).toEqual({ notFound: 'Zzz' });
  });

  // ---- Who may see what ----

  /** Every lookup, with exactly what a staff login needs for it. */
  const NEEDS: [string, Body, Permission[]][] = [
    ['sales', { period: DECEMBER, by: 'person' }, ['dashboard.sales']],
    ['top_items', { period: DECEMBER, by: 'sales' }, ['dashboard.sales', 'items.view']],
    [
      'top_items',
      { period: DECEMBER, by: 'profit' },
      ['dashboard.sales', 'dashboard.profit', 'items.view', 'items.view_cost'],
    ],
    [
      'top_items',
      { period: DECEMBER, by: 'margin' },
      ['dashboard.sales', 'dashboard.profit', 'items.view', 'items.view_cost'],
    ],
    [
      'top_items',
      { period: DECEMBER, by: 'sales', customer: 'Ramesh Kumar' },
      ['dashboard.sales', 'items.view', 'customers.view'],
    ],
    ['profit', { period: DECEMBER }, ['dashboard.profit']],
    ['customers', { kind: 'by_sales', period: DECEMBER }, ['dashboard.sales', 'customers.view']],
    ['customers', { kind: 'not_come' }, ['dashboard.sales', 'customers.view']],
    ['udhaar', { kind: 'owing' }, ['dashboard.udhaar']],
    ['udhaar', { kind: 'overdue' }, ['dashboard.udhaar']],
    ['udhaar', { kind: 'collected', period: DECEMBER }, ['dashboard.udhaar']],
    ['attendance', { period: DECEMBER }, ['attendance.view_all']],
    ['salaries', {}, ['salary.view']],
    ['stock', { kind: 'low' }, ['items.view', 'stock.view']],
    ['stock', { kind: 'item', item: 'Atta' }, ['items.view', 'stock.view']],
    ['stock', { kind: 'running_out' }, ['items.view', 'stock.view']],
    ['stock', { kind: 'not_sold' }, ['items.view', 'stock.view']],
    ['purchases', { period: DECEMBER }, ['purchases.enter', 'items.view_cost']],
    ['purchases', { period: DECEMBER, item: 'sugar' }, ['purchases.enter', 'items.view_cost']],
  ];

  it.each(NEEDS)('%s %j needs %j and nothing else', async (name, input, needed) => {
    await ask(as(shop.asha, needed), name, input);
    for (const missing of needed) {
      const rest = PERMISSIONS.filter((permission) => permission !== missing);
      await refused(as(shop.asha, rest), name, input);
    }
  });

  it("is the owner's alone to see who did what", async () => {
    for (const kind of ['cancelled_bills', 'returns', 'price_changes', 'stock_write_offs']) {
      await refused(shop.asha, 'activity', { kind, period: DECEMBER });
    }
  });

  it('keeps a staff login to its own branch', async () => {
    const own = await ask(shop.asha, 'sales', { period: DECEMBER });
    expect(own.scope).toMatchObject({ branch: 'Sharma Main Bazaar' });
    expect(own.data).toMatchObject({ covers: { branch: 'Sharma Main Bazaar' }, bills: 4 });
    expect((await data(shop.asha, 'sales', { period: DECEMBER, branch: 'Main' })).bills).toBe(4);
    expect((await data(shop.asha, 'sales', { period: DECEMBER, by: 'branch' })).split).toEqual({
      order: 'best first',
      rows: [expect.objectContaining({ branch: 'Sharma Main Bazaar' })],
    });
    const lists: [string, Body][] = [
      ['sales', { period: DECEMBER }],
      ['top_items', { period: DECEMBER, by: 'sales' }],
      ['profit', { period: DECEMBER }],
      ['customers', { kind: 'not_come' }],
      ['udhaar', { kind: 'collected', period: DECEMBER }],
      ['attendance', { period: DECEMBER }],
      ['salaries', {}],
      ['stock', { kind: 'low' }],
      ['purchases', { period: DECEMBER }],
    ];
    for (const [name, input] of lists) {
      // A branch that exists and one that doesn't get the same answer: nothing to learn from it.
      await refused(shop.asha, name, { ...input, branch: 'Station Road' });
      await refused(shop.asha, name, { ...input, branch: 'Nagpur' });
    }
    const stock = await data(shop.asha, 'stock', { kind: 'item', item: 'Atta' });
    expect(stock.rows).toHaveLength(1);
    // Ravi works at the other branch.
    expect(await data(shop.asha, 'salaries', { person: 'Ravi' })).toEqual({ notFound: 'Ravi' });
    expect(await data(shop.asha, 'attendance', { period: DECEMBER, person: 'Ravi' })).toEqual({
      notFound: 'Ravi',
    });
    const station = await data(shop.ravi, 'purchases', { period: DECEMBER });
    expect(station).toMatchObject({ bills: 0, bought: '₹0.00' });
  });

  it("always lets a person see their own days and finalized pay, and nobody else's", async () => {
    const asha = as(shop.asha, []);
    for (const person of ['me', 'Asha', 'asha rao']) {
      const days = await data(asha, 'attendance', { period: DECEMBER, person });
      expect(days).toMatchObject({ person: 'Asha Rao', daysOffTaken: 2.5 });
      expect(await data(asha, 'salaries', { person })).toMatchObject({
        person: 'Asha Rao',
        pay: '₹10,000.00',
        stillDueInAll: '₹6,000.00',
      });
    }
    // A draft is not theirs to see yet (`05` #26).
    const draft = await data(asha, 'salaries', { person: 'me', month: '2026-12' });
    expect(draft).toMatchObject({ status: 'this month is not finalized' });
    expect(draft).not.toHaveProperty('pay');
    for (const person of [undefined, 'Ravi', 'Ravi Kumar', 'Nobody']) {
      const who = person === undefined ? {} : { person };
      await refused(asha, 'attendance', { period: DECEMBER, ...who });
      await refused(asha, 'salaries', who);
    }
    const none = await data(shop.owner, 'attendance', { period: DECEMBER, person: 'me' });
    expect(none.notes).toEqual([expect.stringContaining('only staff do')]);
  });

  // ---- What must never be in an answer ----

  /** Every lookup in every shape it takes. */
  function everything(): [string, Body][] {
    const dated = { period: { from: '2026-09-01', to: '2026-12-25' }, compare_with: NOVEMBER };
    const { period } = dated;
    const splits = ['day', 'weekday', 'hour', 'branch', 'payment_mode', 'person'];
    const kinds = ['cancelled_bills', 'returns', 'stock_write_offs'];
    return [
      ['sales', dated],
      ...splits.map((by): [string, Body] => ['sales', { ...dated, by }]),
      ...['sales', 'quantity', 'profit', 'margin'].map((by): [string, Body] => [
        'top_items',
        { period, by },
      ]),
      ['profit', dated],
      ...['by_sales', 'by_bills', 'new_and_repeat'].map((kind): [string, Body] => [
        'customers',
        { kind, period },
      ]),
      ['customers', { kind: 'not_come', days: 1 }],
      ['udhaar', { kind: 'owing' }],
      ['udhaar', { kind: 'owing', customer: 'Sunita' }],
      ['udhaar', { kind: 'overdue' }],
      ['udhaar', { kind: 'collected', period }],
      ['attendance', { period }],
      ['attendance', { period, person: 'Asha Rao' }],
      ['salaries', {}],
      ['salaries', { month: '2026-12' }],
      ['salaries', { person: 'Asha Rao' }],
      ['stock', { kind: 'low' }],
      ['stock', { kind: 'running_out', days: 3_650 }],
      ['stock', { kind: 'not_sold', days: 1 }],
      ['stock', { kind: 'item', item: 'Atta' }],
      ['purchases', { period }],
      ['purchases', { period, by: 'item' }],
      ['purchases', { period, by: 'bill' }],
      ['purchases', { period, item: 'Sugar' }],
      ...kinds.map((kind): [string, Body] => ['activity', { kind, period }]),
      ['festival_dates', {}],
    ];
  }

  it("never holds an id, a phone number or another business's name", async () => {
    const written: string[] = [];
    for (const [name, input] of everything()) {
      written.push(JSON.stringify(await ask(shop.owner, name, input)));
    }
    const today = businessDate(new Date());
    const prices = { kind: 'price_changes', period: { from: today, to: today } };
    written.push(JSON.stringify(await ask(shop.owner, 'activity', prices, new Date())));
    for (const text of written) {
      expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
      expect(text).not.toMatch(/98765[\s-]?000/);
      expect(text).not.toContain('Zzz');
      expect(text).not.toMatch(/undefined|NaN|"[a-zA-Z]*(?:Id|Paise|phone)":/);
    }
  });

  it('answers a shop with nothing in it', async () => {
    for (const [name, input] of everything()) {
      const { data: nothing } = await ask(empty, name, input);
      if (name !== 'festival_dates') {
        expect(JSON.stringify(nothing), name).not.toMatch(/₹(?!0\.00)|NaN|null/);
      }
    }
  });
});
