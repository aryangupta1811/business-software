// Integration test on a throwaway PostgreSQL (ADR 0013): the demo seed (P1.20, ADR 0016). It builds
// a few days of a shop through the real HTTP routes, then checks what a seed that inserted rows
// directly could get wrong: stock against its movements, invoice numbers without gaps, udhaar
// balances against their ledger, the log, the business dates, and that nothing a real person could
// answer to is in it. It also checks that the reset only ever adds and archives.
import { createDatabase, type Database } from '@business-software/db';
import { startTestDatabase, type TestDatabase } from '@business-software/db/testing';
import { businessDate, isValidGstin } from '@business-software/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findDemoBusiness } from './registry.js';
import { assertSeedAllowed, ensureDemoShop } from './reset.js';
import { createRandom } from './prng.js';
import { earlierBills, earlierStart, gstinWith, supplyPlan, totalSupply } from './seed.js';
import {
  BUSINESS_CUSTOMER,
  CATEGORIES,
  CUSTOMERS,
  ITEMS,
  SERVICE,
  SHOP,
  STAFF,
  SUPPLIERS,
} from './shop.js';

// Four days that cross the end of a month, so November's salaries are paid.
const NOW = new Date('2026-12-02T06:00:00Z');
const DAYS = 4;

describe('the demo seed', () => {
  let server: TestDatabase;
  let admin: Database;
  let businessId: string;
  let ownerEmail: string;
  let first: Awaited<ReturnType<typeof ensureDemoShop>>;

  const rows = async <T>(text: string, values: unknown[] = []) =>
    (await admin.pool.query<T & Record<string, unknown>>(text, values)).rows;
  const one = async <T>(text: string, values: unknown[] = []) => (await rows<T>(text, values))[0];

  beforeAll(async () => {
    server = await startTestDatabase();
    admin = createDatabase(server.adminUrl, () => undefined);
    first = await ensureDemoShop({ databaseUrl: server.runtimeUrl, now: NOW, days: DAYS });
    if (first.action !== 'created') throw new Error('Expected a new shop');
    businessId = first.result.businessId;
    ownerEmail = first.result.ownerEmail;
  }, 300_000);

  afterAll(async () => {
    await admin.close();
    await server.stop();
  });

  it('registers one demo business, flagged, with the owner and a cashier login', async () => {
    const found = await findDemoBusiness(createDatabase(server.runtimeUrl, () => undefined));
    expect(found?.businessId).toBe(businessId);
    expect(await one('select demo from businesses where id = $1', [businessId])).toMatchObject({
      demo: true,
    });
    const people = await rows<{
      role: string;
      username: string | null;
      name: string | null;
      added: string[];
    }>(
      'select role, username, name, permissions_added as added from users where business_id = $1 order by role, name',
      [businessId],
    );
    // Every usual switch, and one more: a visitor can see the assistant refuse a cashier.
    expect(people.find((person) => person.username === 'cashier')?.added).toEqual([
      'assistant.use',
    ]);
    expect(people.filter((person) => person.role === 'owner')).toHaveLength(1);
    expect(people.filter((person) => person.role === 'staff').map((p) => p.name)).toEqual([
      STAFF.cashier.name,
      STAFF.helper.name,
    ]);
  });

  it('puts the lock times back to the ordinary ones when it has finished', async () => {
    expect(
      await one('select owner_lock_minutes, staff_idle_minutes from businesses where id = $1', [
        businessId,
      ]),
    ).toEqual({ owner_lock_minutes: 5, staff_idle_minutes: 30 });
  });

  it('makes DAYS full days of history before today, in Indian time, and today up to now', async () => {
    const range = await one<{ first: string; last: string; days: string; latest: Date }>(
      `select min(business_date)::text as first, max(business_date)::text as last,
              count(distinct business_date)::text as days, max(created_at) as latest
         from bills where business_id = $1`,
      [businessId],
    );
    expect(businessDate(NOW)).toBe('2026-12-02');
    expect(range?.first).toBe('2026-11-28');
    // Today has its morning (NOW is 11:30 in India), so "today vs yesterday" isn't empty.
    expect(range?.last).toBe('2026-12-02');
    expect(Number(range?.days)).toBe(DAYS + 1);
    // Nothing from the future: the demo's clock never passes the real one.
    expect(range?.latest.getTime()).toBeLessThanOrEqual(NOW.getTime());
  });

  it('adds no bills for today when it runs before the shop opens', async () => {
    const early = await startTestDatabase();
    try {
      // 05:30 in India: before the 07:55 logins.
      const made = await ensureDemoShop({
        databaseUrl: early.runtimeUrl,
        now: new Date('2026-11-28T00:00:00Z'),
        days: 1,
      });
      if (made.action !== 'created') throw new Error('Expected a new shop');
      const db = createDatabase(early.adminUrl, () => undefined);
      try {
        const { rows: dates } = await db.pool.query<{ d: string }>(
          'select distinct business_date::text d from bills where business_id = $1',
          [made.result.businessId],
        );
        expect(dates.map((row) => row.d)).toEqual(['2026-11-27']);
      } finally {
        await db.close();
      }
    } finally {
      await early.stop();
    }
  }, 300_000);

  it("numbers every branch's invoices from 1 with no gaps, as the counter does", async () => {
    const gaps = await rows(
      `select financial_year, count(*), max(sequence) from bills
        where business_id = $1 group by financial_year having count(*) <> max(sequence)`,
      [businessId],
    );
    expect(gaps).toEqual([]);
    const total = await one<{ count: string }>(
      'select count(*) from bills where business_id = $1',
      [businessId],
    );
    expect(Number(total?.count)).toBe((first as { result: { bills: number } }).result.bills);
    expect(Number(total?.count)).toBeGreaterThan(60);
  });

  it("keeps every item's stock equal to the sum of its movements, never below zero", async () => {
    const mismatches = await rows(
      `select s.item_id from item_stock s
        where s.business_id = $1
          and s.quantity <> (select coalesce(sum(m.quantity), 0) from stock_movements m
                              where m.item_id = s.item_id and m.branch_id = s.branch_id)`,
      [businessId],
    );
    expect(mismatches).toEqual([]);
    const negative = await rows(
      'select item_id from item_stock where business_id = $1 and quantity < 0',
      [businessId],
    );
    expect(negative).toEqual([]);
    const sold = await one<{ lines: string }>(
      `select count(*) as lines from stock_movements where business_id = $1 and kind = 'sale'`,
      [businessId],
    );
    expect(Number(sold?.lines)).toBeGreaterThan(100);
  });

  it('gives every bill its log entry and the payments of exactly its total', async () => {
    const unlogged = await rows(
      `select b.id from bills b
        where b.business_id = $1
          and not exists (select 1 from entry_log e where e.entity_id = b.id and e.action = 'bill.created')`,
      [businessId],
    );
    expect(unlogged).toEqual([]);
    const unbalanced = await rows(
      `select b.id from bills b
        where b.business_id = $1
          and b.grand_total_paise <> (select coalesce(sum(p.amount_paise), 0) from bill_payments p
                                       where p.bill_id = b.id)`,
      [businessId],
    );
    expect(unbalanced).toEqual([]);
  });

  it('adds GST to the bills: tax invoices with CGST and SGST, GST-inclusive prices', async () => {
    const tax = await one<{ taxed: string; cgst: string; sgst: string; igst: string }>(
      `select count(*) filter (where cgst_paise > 0) as taxed, sum(cgst_paise)::text as cgst,
              sum(sgst_paise)::text as sgst, sum(igst_paise)::text as igst
         from bills where business_id = $1`,
      [businessId],
    );
    expect(Number(tax?.taxed)).toBeGreaterThan(0);
    // The shop and every customer are in Maharashtra: no IGST, and CGST equals SGST.
    expect(tax?.igst).toBe('0');
    expect(tax?.cgst).toBe(tax?.sgst);
    const rates = await rows<{ rate_basis_points: number }>(
      'select distinct rate_basis_points from bill_lines where business_id = $1 order by 1',
      [businessId],
    );
    expect(rates.map((row) => row.rate_basis_points).length).toBeGreaterThan(2);
  });

  it('keeps each udhaar account equal to the last entry of its ledger, and some owe money', async () => {
    const mismatches = await rows(
      `select a.customer_id from udhaar_accounts a
        where a.business_id = $1
          and a.balance_paise <> coalesce((select e.balance_after_paise from udhaar_entries e
                                            where e.customer_id = a.customer_id
                                            order by e.id desc limit 1), 0)`,
      [businessId],
    );
    expect(mismatches).toEqual([]);
    const owing = await one<{ count: string }>(
      'select count(*) from udhaar_accounts where business_id = $1 and balance_paise > 0',
      [businessId],
    );
    expect(Number(owing?.count)).toBeGreaterThan(0);
  });

  it('uses no phone number a real person could answer: every one starts with 1', async () => {
    const phones = await rows<{ phone: string }>(
      `select phone from businesses where id = $1 and phone is not null
       union all select phone from customers where business_id = $1 and phone is not null
       union all select phone from users where business_id = $1 and phone is not null
       union all select phone from suppliers where business_id = $1 and phone is not null`,
      [businessId],
    );
    expect(phones.length).toBeGreaterThan(10);
    for (const { phone } of phones) expect(phone).toMatch(/^1\d{9}$/);
    // The same holds for the fixed data, so a new customer added to it can't slip through.
    for (const phone of [
      SHOP.phone,
      BUSINESS_CUSTOMER.phone,
      STAFF.cashier.phone,
      STAFF.helper.phone,
      ...CUSTOMERS.map((customer) => customer.phone),
      ...SUPPLIERS.map((supplier) => supplier.phone),
    ]) {
      expect(phone).toMatch(/^1\d{9}$/);
    }
  });

  it('uses made-up GSTINs that pass the same check as real ones', () => {
    expect(isValidGstin(SHOP.gstin)).toBe(true);
    expect(isValidGstin(gstinWith(BUSINESS_CUSTOMER.gstin.slice(0, 14)))).toBe(true);
    for (const { gstin } of SUPPLIERS) {
      if (gstin !== null) expect(isValidGstin(gstinWith(gstin))).toBe(true);
    }
  });

  it('has items with GST rates, HSN codes, MRPs and packs, plus a service', async () => {
    const items = await rows<{ name: string; gst_rate: number | null; hsn: string | null }>(
      'select name, gst_rate, hsn from items where business_id = $1',
      [businessId],
    );
    expect(items).toHaveLength(ITEMS.length + 1);
    expect(items.every((item) => item.hsn !== null && item.gst_rate !== null)).toBe(true);
    expect(items.find((item) => item.name === SERVICE.name)?.hsn).toBe(SERVICE.sac);
    const packs = await one<{ count: string }>(
      'select count(*) from item_units where business_id = $1',
      [businessId],
    );
    expect(Number(packs?.count)).toBe(ITEMS.filter((item) => item.pack !== undefined).length);
  });

  it('brings stock in on supplier bills: GST by state, some paid, some on credit', async () => {
    const bills = await rows<{ supplier: string; igst: string; cgst: string; unpaid: string }>(
      `select s.name as supplier, p.igst_paise::text as igst, p.cgst_paise::text as cgst,
              (p.bill_total_paise - coalesce((select sum(m.amount_paise) from purchase_payments m
                                               where m.purchase_id = p.id), 0))::text as unpaid
         from purchases p join suppliers s on s.id = p.supplier_id
        where p.business_id = $1 order by p.id`,
      [businessId],
    );
    expect(bills.map((bill) => bill.supplier)).toEqual(SUPPLIERS.map((supplier) => supplier.name));
    const [grain, wholesale, dairy] = bills;
    expect([Number(grain?.cgst) > 0, grain?.igst]).toEqual([true, '0']);
    expect([wholesale?.cgst, Number(wholesale?.igst) > 0]).toEqual(['0', true]);
    expect([dairy?.cgst, dairy?.igst, dairy?.unpaid]).toEqual(['0', '0', '0']);
    expect(Number(wholesale?.unpaid)).toBeGreaterThan(0);
    // The average cost of what is on the shelf is known for every item.
    expect(
      await rows(
        `select item_id from item_stock where business_id = $1 and quantity > 0 and average_cost is null`,
        [businessId],
      ),
    ).toEqual([]);
  });

  it('has a cancelled bill and goods that came back', async () => {
    if (first.action !== 'created') throw new Error('Expected a new shop');
    expect(first.result).toMatchObject({ cancelledBills: 1, returns: 1, purchases: 3 });
    expect(
      await one(
        `select (select count(*) from bill_cancellations where business_id = $1)::int as cancelled,
                (select count(*) from credit_notes where business_id = $1)::int as returned`,
        [businessId],
      ),
    ).toEqual({ cancelled: 1, returned: 1 });
  });

  it('pays November on the 1st: the cashier in full, the helper in part, the advance recovered', async () => {
    const months = await rows<{
      name: string;
      month: string;
      recovery: string;
      overtime: string;
      due: string;
    }>(
      `select m.person_name as name, m.month::text, m.recovery_paise::text as recovery,
              m.overtime_paise::text as overtime, a.due_paise::text as due
         from salary_months m join salary_accounts a on a.user_id = m.user_id
        where m.business_id = $1 order by m.person_name`,
      [businessId],
    );
    expect(months.map(({ name, month }) => [name, month])).toEqual([
      [STAFF.cashier.name, '2026-11-01'],
      [STAFF.helper.name, '2026-11-01'],
    ]);
    const [cashier, helper] = months;
    expect(cashier).toMatchObject({ due: '0', recovery: '0' });
    expect(helper).toMatchObject({ recovery: '300000', overtime: '12000' });
    expect(Number(helper?.due)).toBeGreaterThan(0);
  });

  it('delivers every category once, and no more in all than the history is planned for', () => {
    expect(SUPPLIERS.flatMap((supplier) => supplier.categories).sort()).toEqual(
      [...CATEGORIES].sort(),
    );
    for (const item of ITEMS) {
      for (const days of [1, 4, 42]) {
        const plan = supplyPlan(item, days);
        expect(plan.reduce((sum, part) => sum + part, 0)).toBe(totalSupply(item, days));
        expect(plan.every((part) => part >= 0 && part % 1_000 === 0)).toBe(true);
      }
      expect(supplyPlan(item, 42)).toHaveLength(7);
    }
  });

  it('gives the same shop for the same seed and the same day', async () => {
    const again = await ensureDemoShop({
      databaseUrl: server.runtimeUrl,
      now: NOW,
      days: DAYS,
      force: true,
    });
    if (again.action !== 'created' || first.action !== 'created') throw new Error('Expected shops');
    expect(again.result.bills).toBe(first.result.bills);
    expect(again.result.billedPaise).toBe(first.result.billedPaise);
    expect(again.result.udhaarPayments).toBe(first.result.udhaarPayments);
    expect(again.result.ownerEmail).not.toBe(ownerEmail);
  }, 300_000);

  it('starts before the last two Diwalis, with quiet months between busy weeks', () => {
    // 20 October 2025 and 8 November 2026.
    expect(earlierStart('2026-12-24')).toBe('2025-10-07');
    // The day before this year's Diwali the last two are 2024's and 2025's.
    expect(earlierStart('2026-11-07')).toBe('2024-10-18');
    const total = (first: string, days: number) => {
      const random = createRandom(1);
      const dates = Array.from({ length: days }, (_, index) =>
        new Date(Date.parse(first) + index * 86_400_000).toISOString().slice(0, 10),
      );
      return dates.reduce((sum, date) => sum + earlierBills(date, '2026-12-24', random), 0);
    };
    const [last, current, quiet] = [
      total('2025-10-07', 14),
      total('2026-10-26', 14),
      total('2026-06-01', 14),
    ];
    expect(current).toBeGreaterThan(last);
    expect(last).toBeGreaterThan(quiet * 5);
    expect(quiet).toBeGreaterThanOrEqual(28);
  });

  it('builds the older months first: cash and UPI only, and full shelves at the end', async () => {
    const outcome = await ensureDemoShop({
      databaseUrl: server.runtimeUrl,
      now: NOW,
      days: 2,
      earlierFrom: '2026-11-08',
      force: true,
    });
    if (outcome.action !== 'created') throw new Error('Expected a new shop');
    const shop = [outcome.result.businessId];
    expect(outcome.result).toMatchObject({ firstDay: '2026-11-08', lastDay: '2026-12-02' });
    const older = `business_id = $1 and business_date < '2026-11-30'`;
    expect(
      await one(`select min(business_date)::text as first from bills where ${older}`, shop),
    ).toEqual({ first: '2026-11-08' });
    expect(await rows(`select 1 from udhaar_entries where ${older}`, shop)).toEqual([]);
    // Bought twice: once on the way, once on the last evening.
    expect(
      await rows<{ date: string }>(
        `select distinct bill_date::text as date from purchases where business_id = $1 order by 1`,
        shop,
      ),
    ).toEqual([{ date: '2026-11-22' }, { date: '2026-11-29' }, { date: '2026-12-01' }]);
    const shelves = await rows<{ name: string; quantity: string }>(
      `select i.name, sum(m.quantity)::text as quantity from stock_movements m
       join items i on i.id = m.item_id where m.${older} group by i.name`,
      shop,
    );
    for (const item of ITEMS) {
      const full = supplyPlan(item, 2)[0];
      expect(Number(shelves.find((row) => row.name === item.name)?.quantity), item.name).toBe(full);
    }
    // And the stock is still what its movements add up to.
    expect(
      await rows(
        `select s.item_id from item_stock s where s.business_id = $1 and s.quantity <>
           (select sum(m.quantity) from stock_movements m
            where m.item_id = s.item_id and m.branch_id = s.branch_id)`,
        shop,
      ),
    ).toEqual([]);
  }, 300_000);

  describe('the reset', () => {
    it('keeps a young demo shop and builds nothing', async () => {
      const before = await one<{ count: string }>('select count(*) from businesses');
      // The shop's age comes from businesses.created_at, which the database sets from the real
      // clock, so the reset tests count from the real time, not from the fixed NOW.
      const soon = new Date(Date.now() + 24 * 60 * 60_000);
      const outcome = await ensureDemoShop({ databaseUrl: server.runtimeUrl, now: soon });
      expect(outcome.action).toBe('kept');
      expect(await one('select count(*) from businesses')).toEqual(before);
    });

    it('builds a new shop, archives the old ones and deletes nothing', async () => {
      const before = await one<{ businesses: string; bills: string; entries: string }>(
        `select (select count(*) from businesses)::text as businesses,
                (select count(*) from bills)::text as bills,
                (select count(*) from entry_log)::text as entries`,
      );
      const current = await findDemoBusiness(createDatabase(server.runtimeUrl, () => undefined));
      const later = new Date(Date.now() + 9 * 24 * 60 * 60_000);
      const outcome = await ensureDemoShop({ databaseUrl: server.runtimeUrl, now: later, days: 2 });
      if (outcome.action !== 'created') throw new Error('Expected a new shop');
      expect(outcome.archived).toBeGreaterThan(0);
      expect(outcome.result.businessId).not.toBe(current?.businessId);
      const after = await one<{ businesses: string; bills: string; entries: string }>(
        `select (select count(*) from businesses)::text as businesses,
                (select count(*) from bills)::text as bills,
                (select count(*) from entry_log)::text as entries`,
      );
      // One more business, more bills and entries; not one row fewer anywhere.
      expect(Number(after?.businesses)).toBe(Number(before?.businesses) + 1);
      expect(Number(after?.bills)).toBeGreaterThan(Number(before?.bills));
      expect(Number(after?.entries)).toBeGreaterThan(Number(before?.entries));
      const newest = await findDemoBusiness(createDatabase(server.runtimeUrl, () => undefined));
      expect(newest?.businessId).toBe(outcome.result.businessId);
    }, 300_000);
  });
});

describe('where the seed may run', () => {
  it('runs against a local database', () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]', 'db']) {
      expect(() => {
        assertSeedAllowed({ DATABASE_URL: `postgresql://u:p@${host}:5432/x` });
      }).not.toThrow();
    }
  });

  it('runs against a database marked as the demo', () => {
    expect(() => {
      assertSeedAllowed({
        DEMO_ENABLED: 'true',
        DATABASE_URL: 'postgresql://u:p@demo.example.internal:5432/x',
      });
    }).not.toThrow();
  });

  it('refuses any other database, without showing its address', () => {
    const attempt = () => {
      assertSeedAllowed({ DATABASE_URL: 'postgresql://user:secret@prod.example.com:5432/x' });
    };
    expect(attempt).toThrow('Refusing to seed');
    expect(attempt).not.toThrow(/secret|prod\.example/);
  });

  it('refuses when no database is named', () => {
    expect(() => {
      assertSeedAllowed({});
    }).toThrow('Refusing to seed');
  });
});
