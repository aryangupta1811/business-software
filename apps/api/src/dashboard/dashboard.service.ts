// The owner's dashboard (P2.9; Module 08). Every widget works its numbers out when asked, from the
// tables the pages behind it use: no summary tables (08 #13). Dates are the business date, in
// Indian time (#3); the rules for ranges and profit are `packages/shared/src/dashboard.ts`.
import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  asc,
  attendanceMarks,
  billLines,
  billPayments,
  bills,
  branches,
  customers,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  itemBranchLevels,
  items,
  itemStock,
  lte,
  sql,
  udhaarAccounts,
  udhaarEntries,
  users,
  type Database,
  type SQL,
  type Transaction,
} from '@business-software/db';
import {
  businessDate,
  dayStatus,
  grossProfit,
  isLow,
  resolveRange,
  sameTimeYesterday,
  unpaidEntries,
  type AttendanceStatus,
  type AttendanceWidget,
  type BuiltInUnit,
  type DashboardLayout,
  type DashboardQuery,
  type Debtor,
  type LedgerEntry,
  type PaymentsWidget,
  type Period,
  type Profit,
  type ProfitLine,
  type ProfitWidget,
  type RangeView,
  type ResolvedRange,
  type SalesWidget,
  type StockWidget,
  type TopItem,
  type TopItemsWidget,
  type UdhaarEntryKind,
  type UdhaarWidget,
} from '@business-software/shared';
import { CLOCK, type Clock } from '../auth/clock.js';
import { liveHolidays } from '../attendance/holidays.service.js';
import { branchScope } from '../branches/scope.js';
import { DATABASE } from '../database.module.js';
import type { Caller } from '../http/session.js';
import { inBusiness } from '../items/conflicts.js';

/** How many rows a ranked list shows (the widget links to the page for the rest). */
const LIST_SIZE = 5;
const LOW_STOCK_ROWS = 8;

/** One side of a comparison: which days, and for today's yesterday, up to what time. */
interface Span {
  from: string;
  to: string;
  /** Bills made after this instant don't count (only yesterday's side of "today"). */
  until?: Date;
}

const num = (expression: SQL) => expression.mapWith(Number);

@Injectable()
export class DashboardService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Net sales, with and without GST, for the range and the days it is compared with. */
  sales(caller: Caller, query: DashboardQuery): Promise<SalesWidget> {
    const { range, now, branch } = this.read(caller, query);
    return inBusiness(this.database, caller, async (tx) => {
      const [currentSpan, previousSpan] = spans(range, now);
      // One after another: a transaction's one connection runs one query at a time.
      const current = await this.salesIn(tx, currentSpan, branch);
      const previous = await this.salesIn(tx, previousSpan, branch);
      return {
        range: rangeView(range),
        inclusivePaise: pair(current.inclusive, previous.inclusive),
        exclusivePaise: pair(current.exclusive, previous.exclusive),
        bills: pair(current.bills, previous.bills),
      };
    });
  }

  /** Gross profit (08 #7, #8), owner only like the rest. */
  profit(caller: Caller, query: DashboardQuery): Promise<ProfitWidget> {
    const { range, now, branch } = this.read(caller, query);
    return inBusiness(this.database, caller, async (tx) => {
      const [currentSpan, previousSpan] = spans(range, now);
      const current = await this.profitIn(tx, currentSpan, branch);
      const previous = await this.profitIn(tx, previousSpan, branch);
      return { range: rangeView(range), profit: pair(current, previous) };
    });
  }

  /** What bills were paid with, and udhaar money taken, apart (08 #5). */
  payments(caller: Caller, query: DashboardQuery): Promise<PaymentsWidget> {
    const { range, now, branch } = this.read(caller, query);
    const [current] = spans(range, now);
    return inBusiness(this.database, caller, async (tx) => {
      const sales = await tx
        .select({
          mode: billPayments.mode,
          amountPaise: num(sql`sum(${billPayments.amountPaise})`),
        })
        .from(billPayments)
        .innerJoin(bills, eq(bills.id, billPayments.billId))
        .where(billsWhere(current, branch))
        .groupBy(billPayments.mode)
        .orderBy(asc(billPayments.mode));
      const collections = await tx
        .select({
          mode: sql<string>`coalesce(${udhaarEntries.mode}, 'cash')`,
          amountPaise: num(sql`sum(-${udhaarEntries.amountPaise})`),
        })
        .from(udhaarEntries)
        .where(
          and(
            ...collectionsWhere(current.from, current.to),
            branch === 'all' ? undefined : eq(udhaarEntries.branchId, branch),
          ),
        )
        .groupBy(sql`coalesce(${udhaarEntries.mode}, 'cash')`)
        .orderBy(asc(sql`coalesce(${udhaarEntries.mode}, 'cash')`));
      return { range: rangeView(range), sales, collections };
    });
  }

  /**
   * What customers owe now, and what of it is late (`03` #13). Not a range and not a branch:
   * a balance belongs to the business (ADR 0050). Late is worked out by `unpaidEntries`, the one
   * rule for "oldest bills first".
   */
  udhaar(caller: Caller): Promise<UdhaarWidget> {
    const today = businessDate(this.clock.now());
    const monday = mondayOf(today);
    return inBusiness(this.database, caller, async (tx) => {
      const owing = await tx
        .select({
          customerId: udhaarAccounts.customerId,
          name: customers.name,
          balancePaise: udhaarAccounts.balancePaise,
        })
        .from(udhaarAccounts)
        .innerJoin(customers, eq(customers.id, udhaarAccounts.customerId))
        .where(sql`${udhaarAccounts.balancePaise} > 0`)
        .orderBy(desc(udhaarAccounts.balancePaise), asc(customers.name), asc(customers.id));
      const ledgers =
        owing.length === 0
          ? []
          : await tx
              .select({
                id: udhaarEntries.id,
                customerId: udhaarEntries.customerId,
                kind: udhaarEntries.kind,
                amountPaise: udhaarEntries.amountPaise,
                dueDate: udhaarEntries.dueDate,
                reversesEntryId: udhaarEntries.reversesEntryId,
                billId: udhaarEntries.billId,
              })
              .from(udhaarEntries)
              .where(
                inArray(
                  udhaarEntries.customerId,
                  owing.map((row) => row.customerId),
                ),
              )
              .orderBy(asc(udhaarEntries.id));
      const debtors: Debtor[] = owing.map((row) => {
        const entries = ledgers
          .filter((entry) => entry.customerId === row.customerId)
          .map((entry): LedgerEntry => ({ ...entry, kind: entry.kind as UdhaarEntryKind }));
        const overduePaise = unpaidEntries(entries, row.balancePaise)
          .filter(({ entry }) => entry.dueDate !== null && entry.dueDate < today)
          .reduce((sum, { unpaidPaise }) => sum + unpaidPaise, 0);
        return { ...row, overduePaise };
      });
      const [collected] = await tx
        .select({ paise: num(sql`coalesce(sum(-${udhaarEntries.amountPaise}), 0)`) })
        .from(udhaarEntries)
        .where(and(...collectionsWhere(monday, today)));
      return {
        duePaise: debtors.reduce((sum, row) => sum + row.balancePaise, 0),
        customersOwing: debtors.length,
        overduePaise: debtors.reduce((sum, row) => sum + row.overduePaise, 0),
        customersOverdue: debtors.filter((row) => row.overduePaise > 0).length,
        collectedThisWeekPaise: collected?.paise ?? 0,
        topDebtors: debtors.slice(0, LIST_SIZE),
      };
    });
  }

  /** Items at or below their branch's low-stock level (`07` #4), the same rule the bell uses. */
  stock(caller: Caller, query: DashboardQuery): Promise<StockWidget> {
    const { branch } = this.read(caller, query);
    return inBusiness(this.database, caller, async (tx) => {
      const rows = await tx
        .select({
          itemId: items.id,
          name: items.name,
          hindiName: items.hindiName,
          stockUnit: items.stockUnit,
          branchId: branches.id,
          branchName: branches.name,
          quantity: sql<number>`coalesce(${itemStock.quantity}, 0)`.mapWith(Number),
          lowStockLevel: itemBranchLevels.lowStockLevel,
        })
        .from(itemBranchLevels)
        .innerJoin(items, eq(items.id, itemBranchLevels.itemId))
        .innerJoin(branches, eq(branches.id, itemBranchLevels.branchId))
        .leftJoin(
          itemStock,
          and(
            eq(itemStock.itemId, itemBranchLevels.itemId),
            eq(itemStock.branchId, itemBranchLevels.branchId),
          ),
        )
        .where(
          and(
            eq(items.kind, 'goods'),
            isNull(items.archivedAt),
            isNull(branches.archivedAt),
            branch === 'all' ? undefined : eq(itemBranchLevels.branchId, branch),
          ),
        );
      const low = rows
        .filter((row) => isLow(row.quantity, row.lowStockLevel))
        .sort(
          (a, b) =>
            Number(a.quantity > 0) - Number(b.quantity > 0) ||
            a.quantity / a.lowStockLevel - b.quantity / b.lowStockLevel ||
            a.name.localeCompare(b.name) ||
            a.branchName.localeCompare(b.branchName),
        );
      return {
        lowCount: low.length,
        outCount: low.filter((row) => row.quantity <= 0).length,
        rows: low.slice(0, LOW_STOCK_ROWS).map((row) => ({
          ...row,
          stockUnit: row.stockUnit as BuiltInUnit,
        })),
      };
    });
  }

  /** Who is in, absent, on leave or off today (`05` #29's default for anyone nobody marked). */
  attendance(caller: Caller, query: DashboardQuery): Promise<AttendanceWidget> {
    const { branch } = this.read(caller, query);
    const today = businessDate(this.clock.now());
    return inBusiness(this.database, caller, async (tx) => {
      const people = await tx
        .select({
          id: users.id,
          homeBranchId: users.homeBranchId,
          joiningDate: users.joiningDate,
          deactivatedAt: users.deactivatedAt,
          weeklyOffDay: users.weeklyOffDay,
        })
        .from(users)
        .where(
          and(
            eq(users.role, 'staff'),
            branch === 'all' ? undefined : eq(users.homeBranchId, branch),
          ),
        );
      const marks = await tx
        .select({
          userId: attendanceMarks.userId,
          status: attendanceMarks.status,
          late: attendanceMarks.late,
          overtimeMinutes: attendanceMarks.overtimeMinutes,
        })
        .from(attendanceMarks)
        .where(eq(attendanceMarks.date, today));
      const holidays = await liveHolidays(tx, today, today);
      const counts = { present: 0, absent: 0, onLeave: 0, off: 0, people: 0 };
      for (const person of people) {
        if (person.homeBranchId === null || person.joiningDate === null) continue;
        const mark = marks.find((candidate) => candidate.userId === person.id);
        const state = dayStatus(
          {
            joiningDate: person.joiningDate,
            deactivatedOn:
              person.deactivatedAt === null ? null : businessDate(person.deactivatedAt),
            weeklyOffDay: person.weeklyOffDay,
            homeBranchId: person.homeBranchId,
          },
          today,
          holidays,
          mark === undefined
            ? null
            : {
                status: mark.status as AttendanceStatus,
                late: mark.late,
                overtimeMinutes: mark.overtimeMinutes,
              },
        );
        if (state === null) continue;
        counts.people += 1;
        if (state.status === 'present' || state.status === 'half_day') counts.present += 1;
        else if (state.status === 'absent') counts.absent += 1;
        else if (state.status === 'paid_leave') counts.onLeave += 1;
        else counts.off += 1;
      }
      return { date: today, ...counts };
    });
  }

  /** The best sellers of the range, ranked by money (GST included) and by quantity. */
  topItems(caller: Caller, query: DashboardQuery): Promise<TopItemsWidget> {
    const { range, now, branch } = this.read(caller, query);
    const [current] = spans(range, now);
    return inBusiness(this.database, caller, async (tx) => {
      const salesPaise = num(sql`sum(${billLines.totalPaise})`);
      const quantity = num(sql`coalesce(sum(${billLines.stockQuantity}), 0)`);
      // A service has no stock quantity, so it can be a best seller by money but not by quantity.
      const ranked = (by: 'money' | 'quantity') =>
        tx
          .select({
            itemId: items.id,
            name: items.name,
            hindiName: items.hindiName,
            stockUnit: items.stockUnit,
            salesPaise,
            quantity,
          })
          .from(billLines)
          .innerJoin(bills, eq(bills.id, billLines.billId))
          .innerJoin(items, eq(items.id, billLines.itemId))
          .where(billsWhere(current, branch))
          .groupBy(items.id, items.name, items.hindiName, items.stockUnit)
          .having(by === 'money' ? sql`true` : sql`sum(${billLines.stockQuantity}) > 0`)
          .orderBy(
            by === 'money' ? desc(salesPaise) : desc(quantity),
            asc(items.name),
            asc(items.id),
          )
          .limit(LIST_SIZE);
      const byMoney: TopItem[] = await ranked('money');
      const byQuantity: TopItem[] = await ranked('quantity');
      return { range: rangeView(range), byMoney, byQuantity };
    });
  }

  /** The widgets this person hid (08 #12). */
  async layout(caller: Caller): Promise<DashboardLayout> {
    return inBusiness(this.database, caller, async (tx) => {
      const [row] = await tx
        .select({ hidden: users.dashboardHidden })
        .from(users)
        .where(eq(users.id, caller.userId));
      return { hidden: (row?.hidden ?? []) as DashboardLayout['hidden'] };
    });
  }

  async saveLayout(caller: Caller, layout: DashboardLayout): Promise<DashboardLayout> {
    return inBusiness(this.database, caller, async (tx) => {
      await tx
        .update(users)
        .set({ dashboardHidden: layout.hidden })
        .where(eq(users.id, caller.userId));
      return layout;
    });
  }

  // ---------------------------------------------------------------------------------------

  /** The range, the instant it was asked at, and the branch (the owner's switcher, else all). */
  private read(caller: Caller, query: DashboardQuery) {
    const now = this.clock.now();
    return {
      now,
      range: resolveRange(query, businessDate(now)),
      branch: branchScope(caller, query.branch, 'all'),
    };
  }

  private async salesIn(tx: Transaction, span: Span, branch: string) {
    const [row] = await tx
      .select({
        bills: num(sql`count(*)`),
        inclusive: num(sql`coalesce(sum(${bills.grandTotalPaise}), 0)`),
        exclusive: num(sql`coalesce(sum(${bills.taxablePaise}), 0)`),
      })
      .from(bills)
      .where(billsWhere(span, branch));
    return row ?? { bills: 0, inclusive: 0, exclusive: 0 };
  }

  private async profitIn(tx: Transaction, span: Span, branch: string): Promise<Profit> {
    const rows = await tx
      .select({
        // The bill's own GST scheme is what its document says (`00` #6), not `tax`, which is the kind of tax.
        document: bills.document,
        taxablePaise: billLines.taxablePaise,
        totalPaise: billLines.totalPaise,
        stockQuantity: billLines.stockQuantity,
        unitCost: billLines.unitCost,
      })
      .from(billLines)
      .innerJoin(bills, eq(bills.id, billLines.billId))
      .where(billsWhere(span, branch));
    return grossProfit(
      rows.map(({ document, ...line }): ProfitLine => ({
        ...line,
        scheme:
          document === 'tax_invoice'
            ? 'regular'
            : document === 'bill_of_supply'
              ? 'composition'
              : 'unregistered',
      })),
    );
  }
}

function pair<T>(current: T, previous: T): Period<T> {
  return { current, previous };
}

function rangeView(range: ResolvedRange): RangeView {
  return { ...range };
}

/** The range's days, and the days it is compared with, the latter cut at the time of day if asked. */
function spans(range: ResolvedRange, now: Date): [Span, Span] {
  return [
    { from: range.from, to: range.to },
    {
      from: range.compareFrom,
      to: range.compareTo,
      ...(range.untilSameTime && { until: sameTimeYesterday(now) }),
    },
  ];
}

/**
 * Bills in a span, at one branch or all. A cancelled one counts nowhere (08 #6, ADR 0051), not
 * even up to a time of day before it was cancelled: it is cancelled on its own day (`02` #35), so
 * yesterday's side of "today" shows what yesterday came to.
 */
function billsWhere(span: Span, branch: string): SQL | undefined {
  return and(
    gte(bills.businessDate, span.from),
    lte(bills.businessDate, span.to),
    span.until === undefined ? undefined : lte(bills.createdAt, span.until),
    branch === 'all' ? undefined : eq(bills.branchId, branch),
    sql`not exists (select 1 from bill_cancellations c where c.bill_id = ${bills.id})`,
  );
}

/**
 * Udhaar payments on the days, except those taken back: a payment with a reversal never
 * happened (`03` #21). `payment_reversal` rows themselves are not payments.
 */
function collectionsWhere(from: string, to: string): (SQL | undefined)[] {
  return [
    eq(udhaarEntries.kind, 'payment'),
    gte(udhaarEntries.businessDate, from),
    lte(udhaarEntries.businessDate, to),
    sql`not exists (select 1 from udhaar_entries r where r.reverses_entry_id = ${udhaarEntries.id})`,
  ];
}

/** The Monday on or before a business date (08 #1: the week starts on Monday). */
function mondayOf(date: string): string {
  return resolveRange({ range: 'week' }, date).from;
}
