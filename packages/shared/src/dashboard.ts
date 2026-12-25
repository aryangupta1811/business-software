// The dashboard (P2.9, P2.10; Module 08 `docs/requirements/08-dashboard.md`). The date ranges and
// what they are compared with (#1, #2), the change between two figures, and gross profit (#7, #8)
// live here as plain functions, so one set of tests pins the rules and the API only does the
// adding up. Dates are IST calendar days as `YYYY-MM-DD`; money is whole paise (ADR 0008).
// Error messages are codes the web app translates (ADR 0036).
import { z } from 'zod';
import { daysInMonth, isCalendarDate, weekdayOf } from './attendance.js';
import { branchScope } from './fields.js';
import type { Permission } from './business.js';
import type { SalaryTotals } from './salary-requests.js';
import type { BuiltInUnit } from './units.js';
import { movementValue } from './stock.js';
import { addDays } from './udhaar.js';

export const DASHBOARD_RANGES = [
  'today',
  'yesterday',
  'week',
  'month',
  'last_month',
  'custom',
] as const;
export type DashboardRange = (typeof DASHBOARD_RANGES)[number];

/** A custom range is at most a year long (366 days: a leap year). */
export const MAX_CUSTOM_DAYS = 366;

/** The widgets an owner may hide (08 #12). The order on the page is fixed. */
export const DASHBOARD_WIDGETS = [
  'sales',
  'profit',
  'branches',
  'payments',
  'udhaar',
  'stock',
  'attendance',
  'salary',
  'top_items',
] as const;
export type DashboardWidget = (typeof DASHBOARD_WIDGETS)[number];

/**
 * What a login needs, all of it, to see a widget (08 #10, #11): the owner's switch for the number
 * and the permission of the page behind it. The routes and the page both read this list, so the
 * page never asks for what the server refuses. The owner holds every permission.
 */
export const WIDGET_PERMISSIONS = {
  sales: ['dashboard.sales'],
  profit: ['dashboard.profit'],
  // Only the owner sees more than one branch.
  branches: ['settings.manage'],
  payments: ['dashboard.sales'],
  udhaar: ['dashboard.udhaar'],
  stock: ['stock.view', 'items.view'],
  attendance: ['attendance.view_all'],
  salary: ['salary.view'],
  top_items: ['dashboard.sales', 'items.view'],
} as const satisfies Record<DashboardWidget, readonly [Permission, ...Permission[]]>;

export function maySeeWidget(widget: DashboardWidget, permissions: readonly Permission[]): boolean {
  return WIDGET_PERMISSIONS[widget].every((permission) => permissions.includes(permission));
}

/** How many days from `from` to `to`, both counted. */
function daysBetween(from: string, to: string): number {
  return (
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
  );
}

export const dashboardQuerySchema = z
  .strictObject({
    range: z.enum(DASHBOARD_RANGES, { error: 'invalid' }).default('today'),
    from: z.string({ error: 'invalid' }).refine(isCalendarDate, { error: 'invalid' }).optional(),
    to: z.string({ error: 'invalid' }).refine(isCalendarDate, { error: 'invalid' }).optional(),
    /** The owner's switcher: one branch, or `all` (the default) for every branch added up. */
    branch: branchScope().optional(),
  })
  .superRefine((query, context) => {
    if (query.range !== 'custom') {
      for (const field of ['from', 'to'] as const) {
        if (query[field] !== undefined) {
          context.addIssue({ code: 'custom', path: [field], message: 'not_for_range' });
        }
      }
      return;
    }
    for (const field of ['from', 'to'] as const) {
      if (query[field] === undefined) {
        context.addIssue({ code: 'custom', path: [field], message: 'required' });
      }
    }
    if (query.from !== undefined && query.to !== undefined) {
      if (query.to < query.from) {
        context.addIssue({ code: 'custom', path: ['to'], message: 'before_from' });
      } else if (daysBetween(query.from, query.to) > MAX_CUSTOM_DAYS) {
        context.addIssue({ code: 'custom', path: ['to'], message: 'too_long' });
      }
    }
  });
export type DashboardQuery = z.infer<typeof dashboardQuerySchema>;

export interface ResolvedRange {
  from: string;
  to: string;
  compareFrom: string;
  compareTo: string;
  /** Only today: yesterday counts up to this time of day, not the whole day (08 #2). */
  untilSameTime: boolean;
}

/** The `YYYY-MM` before a month. */
function previousMonth(month: string): string {
  const [year = 0, number = 0] = month.split('-').map(Number);
  return number === 1
    ? `${String(year - 1)}-12`
    : `${String(year)}-${String(number - 1).padStart(2, '0')}`;
}

/** `day` of `month`, or its last day if the month is shorter. */
function dayOfMonth(month: string, day: number): string {
  return `${month}-${String(Math.min(day, daysInMonth(month))).padStart(2, '0')}`;
}

/**
 * The days a range covers and the days it is compared with (08 #1, #2). `today` is the business
 * date, in Indian time (#3): the caller never passes a UTC date. Today is compared with
 * yesterday up to the same time; a week with the same days of the week before; a month with the
 * same days of the month before, cut at its last day if it is shorter; a custom range with the
 * same number of days just before it.
 */
export function resolveRange(
  query: Pick<DashboardQuery, 'range' | 'from' | 'to'>,
  today: string,
): ResolvedRange {
  switch (query.range) {
    case 'today':
      return {
        from: today,
        to: today,
        compareFrom: addDays(today, -1),
        compareTo: addDays(today, -1),
        untilSameTime: true,
      };
    case 'yesterday': {
      const day = addDays(today, -1);
      const before = addDays(today, -2);
      return { from: day, to: day, compareFrom: before, compareTo: before, untilSameTime: false };
    }
    case 'week': {
      // Monday is the first day; Sunday (0) is the last day of the week before.
      const sinceMonday = (weekdayOf(today) + 6) % 7;
      const monday = addDays(today, -sinceMonday);
      return {
        from: monday,
        to: today,
        compareFrom: addDays(monday, -7),
        compareTo: addDays(today, -7),
        untilSameTime: false,
      };
    }
    case 'month': {
      const month = today.slice(0, 7);
      const before = previousMonth(month);
      return {
        from: `${month}-01`,
        to: today,
        compareFrom: `${before}-01`,
        compareTo: dayOfMonth(before, Number(today.slice(8))),
        untilSameTime: false,
      };
    }
    case 'last_month': {
      const month = previousMonth(today.slice(0, 7));
      const before = previousMonth(month);
      return {
        from: `${month}-01`,
        to: `${month}-${String(daysInMonth(month))}`,
        compareFrom: `${before}-01`,
        compareTo: dayOfMonth(before, daysInMonth(month)),
        untilSameTime: false,
      };
    }
    case 'custom': {
      if (query.from === undefined || query.to === undefined) {
        throw new RangeError('A custom range needs both dates');
      }
      const length = daysBetween(query.from, query.to);
      return {
        from: query.from,
        to: query.to,
        compareFrom: addDays(query.from, -length),
        compareTo: addDays(query.from, -1),
        untilSameTime: false,
      };
    }
  }
}

/** One day before `now`, to the millisecond: India has no daylight saving, so a day is 24 hours. */
export function sameTimeYesterday(now: Date): Date {
  return new Date(now.getTime() - 86_400_000);
}

/**
 * How much `current` is up or down on `previous`, in basis points of `previous` (2,500 is +25%),
 * rounded half away from zero. Null when `previous` is nothing: there is no "up by" from zero.
 */
export function changeBasisPoints(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  const difference = BigInt(current - previous) * 10_000n;
  const divisor = BigInt(previous);
  const half = divisor / 2n;
  const quotient = (difference < 0n ? difference - half : difference + half) / divisor;
  return Number(quotient);
}

// ---- Gross profit (08 #7, #8) ----

export interface ProfitLine {
  /** The bill's GST scheme: its own, saved on the bill. */
  scheme: 'regular' | 'composition' | 'unregistered';
  taxablePaise: number;
  totalPaise: number;
  /** Thousandths of the stock unit that left the shelf; null for a service. */
  stockQuantity: number | null;
  /** Paise per stock unit at the sale; null when the item's cost wasn't known. */
  unitCost: number | null;
}

export interface Profit {
  /** What was sold, counted without GST (with it, for composition and unregistered). */
  salesPaise: number;
  costPaise: number;
  profitPaise: number;
  /** Sales left out of the profit because their cost isn't known: "₹3,200 of sales not counted". */
  uncostedSalesPaise: number;
}

/**
 * Sales without GST minus the cost of what was sold, at each line's own saved cost (#7). A
 * composition or unregistered business charges no GST on the bill, so its sale is the full price,
 * and its cost already includes the GST it paid. Lines with no known cost (and services, which
 * have none) are left out and added up apart (#8). Other expenses aren't included.
 */
export function grossProfit(lines: readonly ProfitLine[]): Profit {
  const result: Profit = { salesPaise: 0, costPaise: 0, profitPaise: 0, uncostedSalesPaise: 0 };
  for (const line of lines) {
    const sale = line.scheme === 'regular' ? line.taxablePaise : line.totalPaise;
    if (line.stockQuantity === null || line.unitCost === null) {
      result.uncostedSalesPaise += sale;
      continue;
    }
    result.salesPaise += sale;
    result.costPaise += movementValue(line.stockQuantity, line.unitCost);
  }
  result.profitPaise = result.salesPaise - result.costPaise;
  return result;
}

// ---- What the endpoints answer ----

/** What each period of a comparison adds up to. */
export interface Period<T> {
  current: T;
  previous: T;
}

export interface RangeView {
  from: string;
  to: string;
  compareFrom: string;
  compareTo: string;
  untilSameTime: boolean;
}

/** `GET /api/dashboard/sales`: net sales, shown with and without GST (08 #6). */
export interface SalesWidget {
  range: RangeView;
  /** Grand totals, GST included, rounded as the bills were. */
  inclusivePaise: Period<number>;
  /** The same bills without GST. */
  exclusivePaise: Period<number>;
  bills: Period<number>;
  /** Credit notes made in the range, GST included, already taken off `inclusivePaise.current`. */
  returnedPaise: number;
}

export interface MyBill {
  id: string;
  number: string;
  createdAt: string;
  /** GST included. */
  totalPaise: number;
}

/**
 * `GET /api/dashboard/my-sales` (08 #10): the bills the caller saved today at the branch they are
 * logged in at, less the credit notes made today against bills they saved. GST included.
 */
export interface MySalesWidget {
  date: string;
  bills: number;
  billedPaise: number;
  returnedPaise: number;
  netPaise: number;
  /** The latest few, newest first. */
  recent: MyBill[];
}

export interface BranchFigures {
  branchId: string;
  name: string;
  /** An archived branch is listed only if it sold something in the range. */
  archived: boolean;
  /** Net sales, GST included. */
  inclusivePaise: Period<number>;
  bills: number;
  profitPaise: number;
}

/** `GET /api/dashboard/branches`: the branches next to each other, best seller first. */
export interface BranchesWidget {
  range: RangeView;
  rows: BranchFigures[];
}

/** `GET /api/dashboard/profit`. */
export interface ProfitWidget {
  range: RangeView;
  profit: Period<Profit>;
}

export const SALE_PAYMENT_MODES = ['cash', 'upi', 'card', 'cheque', 'udhaar', 'advance'] as const;

/** `GET /api/dashboard/payments`: what bills were paid with, and udhaar money taken, apart. */
export interface PaymentsWidget {
  range: RangeView;
  /** Bills' payments by mode; `udhaar` is what went on the account, `advance` an advance used. */
  sales: { mode: string; amountPaise: number }[];
  /**
   * Money taken against udhaar, by mode, after any payment that was reversed. Null for a login
   * that may see sales but not udhaar totals.
   */
  collections: { mode: string; amountPaise: number }[] | null;
  /** Given back on credit notes made in the range, by `RefundMode`; not taken off `sales`. */
  refunds: { mode: string; amountPaise: number }[];
}

export interface Debtor {
  customerId: string;
  name: string;
  balancePaise: number;
  /** Of the balance, what is past its due date. */
  overduePaise: number;
}

/** `GET /api/dashboard/udhaar`: now, not a range (08 #1). */
export interface UdhaarWidget {
  /** Everything customers owe. */
  duePaise: number;
  customersOwing: number;
  /** Of it, past its due date. */
  overduePaise: number;
  customersOverdue: number;
  /** Money taken in the last seven days, today included, reversals taken off (`03` #12). */
  collectedThisWeekPaise: number;
  /** Who owes the most, largest first. */
  topDebtors: Debtor[];
}

export interface LowStockRow {
  itemId: string;
  /** Each branch has its own level, so an item can appear once for each branch that is low. */
  branchId: string;
  branchName: string;
  name: string;
  hindiName: string | null;
  stockUnit: BuiltInUnit;
  /** Thousandths of the stock unit, in the branches asked for. */
  quantity: number;
  lowStockLevel: number;
}

/** `GET /api/dashboard/stock`. */
export interface StockWidget {
  /** Items at or below their level at any branch asked for (out of stock included), each once. */
  lowCount: number;
  outCount: number;
  /** The few that matter most: out of stock first, then the lowest against its level. */
  rows: LowStockRow[];
}

/** `GET /api/dashboard/attendance`: today. */
export interface AttendanceWidget {
  date: string;
  present: number;
  absent: number;
  onLeave: number;
  /** Weekly off or a shop holiday. */
  off: number;
  people: number;
}

/** `GET /api/dashboard/salary` (08 #9): now, not a range. As the Salary page shows it. */
export interface SalaryWidget extends SalaryTotals {
  /** The last finished month, `YYYY-MM`: the one `toFinalize` is about. */
  month: string;
  /** Who is owed the most, largest first. */
  topDue: { userId: string; name: string; duePaise: number }[];
}

export interface TopItem {
  itemId: string;
  name: string;
  hindiName: string | null;
  stockUnit: string;
  /** What it sold for, GST included. */
  salesPaise: number;
  /** Thousandths of the stock unit. */
  quantity: number;
}

/** `GET /api/dashboard/top-items`: the same five-or-so items ranked two ways. */
export interface TopItemsWidget {
  range: RangeView;
  byMoney: TopItem[];
  byQuantity: TopItem[];
}

/** `GET` and `PUT /api/dashboard/layout` (08 #12): the widgets this person hid. */
export const dashboardLayoutSchema = z.strictObject({
  hidden: z
    .array(z.enum(DASHBOARD_WIDGETS, { error: 'invalid' }), { error: 'invalid' })
    .max(DASHBOARD_WIDGETS.length, { error: 'invalid' })
    .transform((hidden) => DASHBOARD_WIDGETS.filter((widget) => hidden.includes(widget))),
});
export type DashboardLayout = z.infer<typeof dashboardLayoutSchema>;
