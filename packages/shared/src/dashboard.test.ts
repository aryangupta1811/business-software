import { describe, expect, it } from 'vitest';
import {
  changeBasisPoints,
  DASHBOARD_WIDGETS,
  dashboardQuerySchema,
  grossProfit,
  maySeeWidget,
  resolveRange,
  sameTimeYesterday,
} from './dashboard.js';
import { PERMISSIONS, type Permission } from './business.js';
import { effectivePermissions, STAFF_SWITCHES } from './staff.js';

// 2026-11-18 is a Wednesday; 2026-11-28 is a Saturday.
describe('the date ranges (08 #1, #2, #3)', () => {
  it('today is compared with yesterday, up to the same time', () => {
    expect(resolveRange({ range: 'today' }, '2026-11-18')).toEqual({
      from: '2026-11-18',
      to: '2026-11-18',
      compareFrom: '2026-11-17',
      compareTo: '2026-11-17',
      untilSameTime: true,
    });
  });

  it('yesterday is compared with the day before, whole', () => {
    expect(resolveRange({ range: 'yesterday' }, '2026-11-18')).toEqual({
      from: '2026-11-17',
      to: '2026-11-17',
      compareFrom: '2026-11-16',
      compareTo: '2026-11-16',
      untilSameTime: false,
    });
  });

  it('this week starts on Monday and is compared with the same days of the week before', () => {
    // Wednesday: Monday to Wednesday against the Monday to Wednesday before.
    expect(resolveRange({ range: 'week' }, '2026-11-18')).toMatchObject({
      from: '2026-11-16',
      to: '2026-11-18',
      compareFrom: '2026-11-09',
      compareTo: '2026-11-11',
    });
    // On a Monday it is one day against one day.
    expect(resolveRange({ range: 'week' }, '2026-11-16')).toMatchObject({
      from: '2026-11-16',
      to: '2026-11-16',
      compareFrom: '2026-11-09',
      compareTo: '2026-11-09',
    });
    // On a Sunday the week began six days ago, not the next day.
    expect(resolveRange({ range: 'week' }, '2026-11-22')).toMatchObject({
      from: '2026-11-16',
      to: '2026-11-22',
      compareFrom: '2026-11-09',
      compareTo: '2026-11-15',
    });
  });

  it('this month runs from the 1st; 1 to 20 November is compared with 1 to 20 October', () => {
    expect(resolveRange({ range: 'month' }, '2026-11-20')).toMatchObject({
      from: '2026-11-01',
      to: '2026-11-20',
      compareFrom: '2026-10-01',
      compareTo: '2026-10-20',
    });
  });

  it("is compared only up to the earlier month's last day when that month is shorter", () => {
    // 31 March against February's 28 days.
    expect(resolveRange({ range: 'month' }, '2026-03-31')).toMatchObject({
      from: '2026-03-01',
      to: '2026-03-31',
      compareFrom: '2026-02-01',
      compareTo: '2026-02-28',
    });
    // And in a leap year, 29.
    expect(resolveRange({ range: 'month' }, '2028-03-31')).toMatchObject({
      compareFrom: '2028-02-01',
      compareTo: '2028-02-29',
    });
  });

  it('crosses the year: January is compared with December', () => {
    expect(resolveRange({ range: 'month' }, '2027-01-10')).toMatchObject({
      from: '2027-01-01',
      to: '2027-01-10',
      compareFrom: '2026-12-01',
      compareTo: '2026-12-10',
    });
  });

  it('last month is whole, compared with the month before it', () => {
    expect(resolveRange({ range: 'last_month' }, '2026-11-18')).toMatchObject({
      from: '2026-10-01',
      to: '2026-10-31',
      compareFrom: '2026-09-01',
      compareTo: '2026-09-30',
      untilSameTime: false,
    });
    expect(resolveRange({ range: 'last_month' }, '2027-01-05')).toMatchObject({
      from: '2026-12-01',
      to: '2026-12-31',
      compareFrom: '2026-11-01',
      compareTo: '2026-11-30',
    });
  });

  it('a custom range is compared with the same number of days just before it', () => {
    expect(
      resolveRange({ range: 'custom', from: '2026-11-10', to: '2026-11-14' }, '2026-11-18'),
    ).toMatchObject({
      from: '2026-11-10',
      to: '2026-11-14',
      compareFrom: '2026-11-05',
      compareTo: '2026-11-09',
    });
  });

  it('works out the days in Indian time: the caller passes the business date, not a UTC one', () => {
    // 22:00 UTC on 17 November is already 18 November in India.
    expect(resolveRange({ range: 'today' }, '2026-11-18').from).toBe('2026-11-18');
  });
});

describe('yesterday up to the same time', () => {
  it('is exactly one day before, which has no daylight saving in India', () => {
    const now = new Date('2026-11-18T07:30:00Z');
    expect(sameTimeYesterday(now).toISOString()).toBe('2026-11-17T07:30:00.000Z');
  });
});

describe('the query', () => {
  it('defaults to today and every branch', () => {
    expect(dashboardQuerySchema.parse({})).toEqual({ range: 'today' });
  });

  it('wants both dates for a custom range, in order, and not more than a year', () => {
    const parse = (value: unknown) => dashboardQuerySchema.safeParse(value);
    expect(parse({ range: 'custom' }).success).toBe(false);
    expect(parse({ range: 'custom', from: '2026-11-10' }).success).toBe(false);
    expect(parse({ range: 'custom', from: '2026-11-10', to: '2026-11-09' }).success).toBe(false);
    expect(parse({ range: 'custom', from: '2025-01-01', to: '2026-11-09' }).success).toBe(false);
    expect(parse({ range: 'custom', from: '2026-11-10', to: '2026-11-10' }).success).toBe(true);
    expect(parse({ range: 'custom', from: '2026-02-30', to: '2026-03-02' }).success).toBe(false);
  });

  it('refuses dates for a range that has its own', () => {
    expect(dashboardQuerySchema.safeParse({ range: 'today', from: '2026-11-10' }).success).toBe(
      false,
    );
  });
});

describe('the change against the earlier period', () => {
  it('is in basis points of the earlier figure, so no float touches money', () => {
    expect(changeBasisPoints(12_500, 10_000)).toBe(2_500);
    expect(changeBasisPoints(7_500, 10_000)).toBe(-2_500);
    expect(changeBasisPoints(10_000, 10_000)).toBe(0);
    // Half-up on a third.
    expect(changeBasisPoints(4_000, 3_000)).toBe(3_333);
  });

  it('is nothing to compare when the earlier period had no sales', () => {
    expect(changeBasisPoints(5_000, 0)).toBeNull();
    expect(changeBasisPoints(0, 0)).toBeNull();
  });

  it('is minus 100% when sales stopped', () => {
    expect(changeBasisPoints(0, 5_000)).toBe(-10_000);
  });
});

describe('gross profit (08 #7, #8)', () => {
  const line = (over: Partial<Parameters<typeof grossProfit>[0][number]> = {}) => ({
    scheme: 'regular' as const,
    taxablePaise: 10_000,
    totalPaise: 11_800,
    stockQuantity: 1_000,
    unitCost: 7_000,
    ...over,
  });

  it("is sales without GST minus the cost of what was sold, at the bill's own saved cost", () => {
    // ₹100 without GST (₹118 with), cost ₹70: profit ₹30.
    expect(grossProfit([line()])).toEqual({
      salesPaise: 10_000,
      costPaise: 7_000,
      profitPaise: 3_000,
      uncostedSalesPaise: 0,
    });
  });

  it('costs a part of a unit by its quantity: 250 g at ₹80 a kg costs ₹20', () => {
    expect(
      grossProfit([line({ taxablePaise: 3_000, stockQuantity: 250, unitCost: 8_000 })]),
    ).toMatchObject({ costPaise: 2_000, profitPaise: 1_000 });
  });

  it('uses the full price, GST included, for a composition or unregistered business', () => {
    // No GST is charged on the bill, so the whole price is the sale; its cost already has GST.
    const composition = grossProfit([
      line({ scheme: 'composition', taxablePaise: 10_000, totalPaise: 10_000, unitCost: 8_000 }),
    ]);
    expect(composition).toMatchObject({ salesPaise: 10_000, profitPaise: 2_000 });
    const unregistered = grossProfit([
      line({ scheme: 'unregistered', taxablePaise: 9_500, totalPaise: 10_000, unitCost: 8_000 }),
    ]);
    expect(unregistered).toMatchObject({ salesPaise: 10_000, profitPaise: 2_000 });
  });

  it('leaves out lines with no known cost and says how much sale that was', () => {
    const result = grossProfit([line(), line({ unitCost: null, taxablePaise: 3_200 })]);
    expect(result).toEqual({
      salesPaise: 10_000,
      costPaise: 7_000,
      profitPaise: 3_000,
      uncostedSalesPaise: 3_200,
    });
  });

  it('leaves out a service, which has no stock to cost', () => {
    const result = grossProfit([
      line({ stockQuantity: null, unitCost: null, taxablePaise: 2_000 }),
    ]);
    expect(result).toMatchObject({ salesPaise: 0, profitPaise: 0, uncostedSalesPaise: 2_000 });
  });

  it('can be a loss', () => {
    expect(grossProfit([line({ unitCost: 12_000 })]).profitPaise).toBe(-2_000);
  });

  it('is zero for no lines', () => {
    expect(grossProfit([])).toEqual({
      salesPaise: 0,
      costPaise: 0,
      profitPaise: 0,
      uncostedSalesPaise: 0,
    });
  });
});

describe('who may see which widget (08 #10, #11)', () => {
  const seen = (permissions: readonly Permission[]) =>
    DASHBOARD_WIDGETS.filter((widget) => maySeeWidget(widget, permissions));
  const staff = (added: Permission[], removed: Permission[] = []) =>
    seen(effectivePermissions({ added, removed }));

  it('shows the owner every one', () => {
    expect(seen(PERMISSIONS)).toEqual([...DASHBOARD_WIDGETS]);
  });

  it('shows a new staff login low stock only', () => {
    expect(staff([])).toEqual(['stock']);
  });

  it('adds what each switch names, and never more than the pages behind it', () => {
    expect(staff(['dashboard.sales'])).toEqual(['sales', 'payments', 'stock', 'top_items']);
    expect(staff(['dashboard.sales'], ['items.view'])).toEqual(['sales', 'payments']);
    expect(staff(['dashboard.udhaar'])).toEqual(['udhaar', 'stock']);
    expect(staff(['attendance.view_all'])).toEqual(['stock', 'attendance']);
    expect(staff(['salary.view'])).toEqual(['stock', 'salary']);
    expect(staff(['salary.pay'])).toEqual(['stock']);
    // Profit says more than sales, so it can't be on alone; nor sales without the Bills page.
    expect(staff(['dashboard.profit'])).toEqual(['stock']);
    expect(staff(['dashboard.sales', 'dashboard.profit'], ['billing.sell'])).toEqual(['stock']);
  });

  it('keeps the branches next to each other for the owner, whatever is switched on', () => {
    expect(staff(STAFF_SWITCHES.map((entry) => entry.permission))).not.toContain('branches');
  });
});
