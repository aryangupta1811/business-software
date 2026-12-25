// The dashboard on the demo shop (P2.9 against P1.20): every figure the widgets answer is checked
// against a plain SQL sum over the same tables, on about a week of seeded history, so a widget
// that adds the wrong rows can't hide behind a hand-made fixture.
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { createDatabase, type Database } from '@business-software/db';
import { startTestDatabase, type TestDatabase } from '@business-software/db/testing';
import {
  DEMO_PASSWORD,
  type PaymentsWidget,
  type SalesWidget,
  type StockWidget,
  type TopItemsWidget,
  type UdhaarWidget,
} from '@business-software/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { ensureDemoShop } from '../demo/reset.js';
import { Browser, FakeClock } from '../testing/browser.js';

/** The seed ends on the 27th; this is the morning of the 28th, in India. */
const NOW = new Date('2026-11-28T04:30:00Z');

describe('the dashboard on the seeded demo shop', () => {
  let server: TestDatabase;
  let admin: Database;
  let app: INestApplication;
  let owner: Browser;
  let businessId: string;
  const clock = new FakeClock();

  const get = async <T>(path: string) => {
    const answer = await owner.call('GET', `/dashboard/${path}`);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    return answer.body as unknown as T;
  };
  const sum = async (text: string, values: unknown[] = []) =>
    Number(
      (await admin.pool.query<{ n: string | null }>(text, [businessId, ...values])).rows[0]?.n ?? 0,
    );

  /**
   * Net sales by hand: the bills of the days that were not cancelled, less the goods taken back on
   * those days (08 #6). The seeded week has one of each.
   */
  const LIVE = 'not exists (select 1 from bill_cancellations c where c.bill_id = b.id)';
  const netSales = async (bill: string, note: string, days: string[]) => {
    const sold = await sum(
      `select sum(b.${bill}) n from bills b
        where b.business_id = $1 and b.business_date between $2 and $3 and ${LIVE}`,
      days,
    );
    const back = await sum(
      `select sum(${note}) n from credit_notes
        where business_id = $1 and business_date between $2 and $3`,
      days,
    );
    return sold - back;
  };

  beforeAll(async () => {
    server = await startTestDatabase();
    admin = createDatabase(server.adminUrl, () => undefined);
    const made = await ensureDemoShop({
      databaseUrl: server.runtimeUrl,
      now: NOW,
      days: 8,
    });
    if (made.action !== 'created') throw new Error('Expected a new shop');
    businessId = made.result.businessId;
    clock.time = NOW.getTime();
    app = await createApp(
      { databaseUrl: server.runtimeUrl, host: '127.0.0.1', port: 0, jsonLogs: false },
      { clock },
    );
    app.useLogger(false);
    await app.listen(0, '127.0.0.1');
    const { port } = (app.getHttpServer() as Server).address() as AddressInfo;
    owner = new Browser(`http://127.0.0.1:${String(port)}/api`, '198.51.100.9');
    const login = await owner.call('POST', '/login', {
      email: made.result.ownerEmail,
      password: DEMO_PASSWORD,
    });
    expect(login.status, JSON.stringify(login.body)).toBe(200);
  }, 300_000);

  afterAll(async () => {
    await app.close();
    await admin.close();
    await server.stop();
  });

  it("shows today's bills the seed made up to the real time, with yesterday to compare", async () => {
    // The seed runs today from 08:00 India time up to `now` (10:00 here), so today is not empty.
    const today = '2026-11-28';
    const where = 'business_id = $1 and business_date = $2';
    const madeToday = await sum(`select count(*) n from bills where ${where}`, [today]);
    expect(madeToday).toBeGreaterThan(0);
    const sales = await get<SalesWidget>('sales');
    expect(sales.bills.current).toBe(madeToday);
    expect(sales.inclusivePaise.current).toBe(
      await sum(`select sum(grand_total_paise) n from bills where ${where}`, [today]),
    );
    // Yesterday up to the same time (10:00): the morning's bills, fewer than the whole day's.
    expect(sales.inclusivePaise.previous).toBeGreaterThan(0);
    const yesterday = await get<SalesWidget>('sales?range=yesterday');
    expect(sales.bills.previous).toBeLessThan(yesterday.bills.current);
    expect(yesterday.bills.current).toBeGreaterThan(5);
  });

  it('adds the same bills as a plain sum, with and without GST', async () => {
    const week = await get<SalesWidget>('sales?range=week');
    const days = [week.range.from, week.range.to];
    expect(
      await sum('select count(*) n from bill_cancellations where business_id = $1'),
    ).toBeGreaterThan(0);
    expect(await sum('select count(*) n from credit_notes where business_id = $1')).toBeGreaterThan(
      0,
    );
    expect(week.inclusivePaise.current).toBe(
      await netSales('grand_total_paise', 'refund_paise', days),
    );
    expect(week.exclusivePaise.current).toBe(
      await netSales('taxable_paise', 'taxable_paise', days),
    );
    expect(week.bills.current).toBe(
      await sum(
        `select count(*) n from bills b
          where b.business_id = $1 and b.business_date between $2 and $3 and ${LIVE}`,
        days,
      ),
    );
    expect(week.exclusivePaise.current).toBeLessThan(week.inclusivePaise.current);
    const before = [week.range.compareFrom, week.range.compareTo];
    expect(week.inclusivePaise.previous).toBe(
      await netSales('grand_total_paise', 'refund_paise', before),
    );
  });

  it('adds the payments up to the sales, once the goods taken back are added again', async () => {
    const back = await sum(
      `select sum(refund_paise) n from credit_notes
        where business_id = $1 and business_date between $2 and $3`,
      ['2026-11-20', '2026-11-27'],
    );
    const [sales, payments] = await Promise.all([
      get<SalesWidget>('sales?range=custom&from=2026-11-20&to=2026-11-27'),
      get<PaymentsWidget>('payments?range=custom&from=2026-11-20&to=2026-11-27'),
    ]);
    expect(payments.sales.reduce((total, row) => total + row.amountPaise, 0)).toBe(
      sales.inclusivePaise.current + back,
    );
    expect(payments.sales.map((row) => row.mode)).toEqual(expect.arrayContaining(['cash', 'upi']));
  });

  it("matches the ledger: what customers owe is the accounts' sum, and the debtors are ranked", async () => {
    const udhaar = await get<UdhaarWidget>('udhaar');
    expect(udhaar.duePaise).toBe(
      await sum(
        'select sum(balance_paise) n from udhaar_accounts where business_id = $1 and balance_paise > 0',
      ),
    );
    expect(udhaar.duePaise).toBeGreaterThan(0);
    expect(udhaar.overduePaise).toBeLessThanOrEqual(udhaar.duePaise);
    const balances = udhaar.topDebtors.map((row) => row.balancePaise);
    expect(balances).toEqual([...balances].sort((a, b) => b - a));
  });

  it("matches the stock page's own rule for low stock", async () => {
    const stock = await get<StockWidget>('stock');
    const expected = await sum(
      `select count(*) n from item_branch_levels l
         join item_stock s on s.item_id = l.item_id and s.branch_id = l.branch_id
         join items i on i.id = l.item_id
        where l.business_id = $1 and i.archived_at is null and l.low_stock_level > 0
          and s.quantity <= l.low_stock_level`,
    );
    expect(stock.lowCount).toBe(expected);
  });

  it('ranks the best sellers from the same lines', async () => {
    const top = await get<TopItemsWidget>('top-items?range=week');
    const first = top.byMoney[0];
    expect(first).toBeDefined();
    const values = [first?.itemId, top.range.from, top.range.to];
    const sold = await sum(
      `select sum(l.total_paise) n from bill_lines l join bills b on b.id = l.bill_id
        where l.business_id = $1 and l.item_id = $2 and b.business_date between $3 and $4
          and ${LIVE}`,
      values,
    );
    const back = await sum(
      `select sum(r.total_paise) n from credit_note_lines r
         join credit_notes n on n.id = r.credit_note_id join bill_lines l on l.id = r.bill_line_id
        where r.business_id = $1 and l.item_id = $2 and n.business_date between $3 and $4`,
      values,
    );
    expect(first?.salesPaise).toBe(sold - back);
    expect(top.byMoney.length).toBeGreaterThan(2);
  });

  it('answers every widget quickly on a week of the demo shop', async () => {
    const started = performance.now();
    await Promise.all(
      ['sales', 'profit', 'payments', 'udhaar', 'stock', 'attendance', 'salary', 'top-items'].map(
        (name) => get(`${name}?range=month`),
      ),
    );
    // The target is 0.5 s for the whole dashboard (08 #13); this is a loose guard on a busy
    // computer running a database in a container, not the measurement.
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
