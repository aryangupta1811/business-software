// The dashboard (P2.9, P2.10; Module 08). Every widget works its numbers out when asked, from the
// tables the pages behind it use: no summary tables (08 #13). Dates are the business date, in
// Indian time (#3); the rules for ranges and profit are `packages/shared/src/dashboard.ts`.
import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  asc,
  attendanceMarks,
  billLines,
  bills,
  branches,
  creditNoteLines,
  creditNotes,
  customers,
  desc,
  eq,
  inArray,
  items,
  sql,
  udhaarAccounts,
  udhaarEntries,
  users,
  type Database,
} from '@business-software/db';
import {
  addMonth,
  businessDate,
  collectedFrom,
  dayStatus,
  grossProfit,
  resolveRange,
  salaryTotals,
  sameTimeYesterday,
  unpaidEntries,
  type AttendanceStatus,
  type AttendanceWidget,
  type BranchesWidget,
  type DashboardLayout,
  type DashboardQuery,
  type Debtor,
  type LedgerEntry,
  type MySalesWidget,
  type PaymentsWidget,
  type Period,
  type ProfitWidget,
  type RangeView,
  type ResolvedRange,
  type SalaryWidget,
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
import { SalaryService } from '../salary/salary.service.js';
import {
  billsWhere,
  collectedByMode,
  collectionsWhere,
  creditNotesWhere,
  lowStock,
  NO_SALES,
  num,
  profitIn,
  refundsByMode,
  salesByBranch,
  salesByMode,
  salesIn,
  soldLines,
  type Span,
} from './figures.js';

/** How many rows a ranked list shows (the widget links to the page for the rest). */
const LIST_SIZE = 5;
const LOW_STOCK_ROWS = 8;

@Injectable()
export class DashboardService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(SalaryService) private readonly salaries: SalaryService,
  ) {}

  /** Net sales, with and without GST, for the range and the days it is compared with. */
  sales(caller: Caller, query: DashboardQuery): Promise<SalesWidget> {
    const { range, now, branch } = this.read(caller, query);
    return inBusiness(this.database, caller, async (tx) => {
      const [currentSpan, previousSpan] = spans(range, now);
      // One after another: a transaction's one connection runs one query at a time.
      const current = await salesIn(tx, currentSpan, branch);
      const previous = await salesIn(tx, previousSpan, branch);
      return {
        range: rangeView(range),
        inclusivePaise: pair(current.inclusive, previous.inclusive),
        exclusivePaise: pair(current.exclusive, previous.exclusive),
        bills: pair(current.bills, previous.bills),
        returnedPaise: current.returned,
      };
    });
  }

  /**
   * The caller's own sales today, at the branch they are logged in at (08 #10). A return comes off
   * the sales of whoever saved the bill, whoever took the goods back, so everyone's own sales add
   * up to the branch's.
   */
  mySales(caller: Caller): Promise<MySalesWidget> {
    const today = businessDate(this.clock.now());
    const span = { from: today, to: today };
    const own = eq(bills.createdBy, caller.userId);
    return inBusiness(this.database, caller, async (tx) => {
      const mine = and(billsWhere(span, caller.branchId), own);
      const [billed] = await tx
        .select({
          count: num(sql`count(*)`),
          paise: num(sql`coalesce(sum(${bills.grandTotalPaise}), 0)`),
        })
        .from(bills)
        .where(mine);
      const [returned] = await tx
        .select({ paise: num(sql`coalesce(sum(${creditNotes.refundPaise}), 0)`) })
        .from(creditNotes)
        .innerJoin(bills, eq(bills.id, creditNotes.billId))
        .where(and(creditNotesWhere(span, caller.branchId), own));
      const recent = await tx
        .select({
          id: bills.id,
          number: bills.number,
          createdAt: bills.createdAt,
          totalPaise: bills.grandTotalPaise,
        })
        .from(bills)
        .where(mine)
        .orderBy(desc(bills.id))
        .limit(LIST_SIZE);
      const billedPaise = billed?.paise ?? 0;
      const returnedPaise = returned?.paise ?? 0;
      return {
        date: today,
        bills: billed?.count ?? 0,
        billedPaise,
        returnedPaise,
        netPaise: billedPaise - returnedPaise,
        recent: recent.map((bill) => ({ ...bill, createdAt: bill.createdAt.toISOString() })),
      };
    });
  }

  /** The branches next to each other (08 #4), best seller first: the owner's combined view. */
  branches(caller: Caller, query: DashboardQuery): Promise<BranchesWidget> {
    const { range, now } = this.read(caller, query);
    return inBusiness(this.database, caller, async (tx) => {
      const [currentSpan, previousSpan] = spans(range, now);
      const current = await salesByBranch(tx, currentSpan, 'all');
      const previous = await salesByBranch(tx, previousSpan, 'all');
      const lines = await soldLines(tx, currentSpan, 'all');
      const all = await tx
        .select({ id: branches.id, name: branches.name, archivedAt: branches.archivedAt })
        .from(branches);
      return {
        range: rangeView(range),
        rows: all
          .filter(
            ({ id, archivedAt }) => archivedAt === null || current.has(id) || previous.has(id),
          )
          .map(({ id, name, archivedAt }) => {
            const sales = current.get(id) ?? NO_SALES;
            return {
              branchId: id,
              name,
              archived: archivedAt !== null,
              inclusivePaise: pair(sales.inclusive, previous.get(id)?.inclusive ?? 0),
              bills: sales.bills,
              profitPaise: grossProfit(lines.filter((line) => line.branchId === id)).profitPaise,
            };
          })
          .sort(
            (a, b) =>
              b.inclusivePaise.current - a.inclusivePaise.current || a.name.localeCompare(b.name),
          ),
      };
    });
  }

  /** Gross profit (08 #7, #8): the owner's, and staff's only with the owner's switch (#10). */
  profit(caller: Caller, query: DashboardQuery): Promise<ProfitWidget> {
    const { range, now, branch } = this.read(caller, query);
    return inBusiness(this.database, caller, async (tx) => {
      const [currentSpan, previousSpan] = spans(range, now);
      const current = await profitIn(tx, currentSpan, branch);
      const previous = await profitIn(tx, previousSpan, branch);
      return { range: rangeView(range), profit: pair(current, previous) };
    });
  }

  /**
   * What bills were paid with, udhaar money taken and refunds given, all apart (08 #5). Udhaar
   * money taken is an udhaar total, so it needs that switch too (#10).
   */
  payments(caller: Caller, query: DashboardQuery): Promise<PaymentsWidget> {
    const seesUdhaar = caller.permissions.includes('dashboard.udhaar');
    const { range, now, branch } = this.read(caller, query);
    const [current] = spans(range, now);
    return inBusiness(this.database, caller, async (tx) => {
      const sales = await salesByMode(tx, current, branch);
      const collections = !seesUdhaar
        ? null
        : (await collectedByMode(tx, current, branch)).map(({ mode, amountPaise }) => ({
            mode,
            amountPaise,
          }));
      const refunds = await refundsByMode(tx, current, branch);
      return { range: rangeView(range), sales, collections, refunds };
    });
  }

  /**
   * What customers owe now, and what of it is late (`03` #13). Not a range and not a branch:
   * a balance belongs to the business (ADR 0050). Late is worked out by `unpaidEntries`, the one
   * rule for "oldest bills first".
   */
  udhaar(caller: Caller): Promise<UdhaarWidget> {
    const today = businessDate(this.clock.now());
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
        // The Customers page's own window: the last seven days (`03` #12).
        .where(and(...collectionsWhere(collectedFrom(today), today)));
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
      const low = await lowStock(tx, branch);
      // An item low at two branches is one item, as on the Items page.
      const itemsIn = (some: typeof low) => new Set(some.map((row) => row.itemId)).size;
      return {
        lowCount: itemsIn(low),
        outCount: itemsIn(low.filter((row) => row.quantity <= 0)),
        rows: low.slice(0, LOW_STOCK_ROWS),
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
            // A break ends before the day someone comes back, so today is never in one.
            breaks: [],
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

  /**
   * Salaries still to pay and advances still to come back (08 #9), from the Salary page's own list
   * for the last finished month, so the card and the page can't differ.
   */
  async salary(caller: Caller, query: DashboardQuery): Promise<SalaryWidget> {
    const month = addMonth(businessDate(this.clock.now()).slice(0, 7), -1);
    const { people } = await this.salaries.month(caller, month, { branch: query.branch });
    return {
      month,
      ...salaryTotals(people),
      topDue: people
        .filter((row) => row.duePaise > 0)
        .sort((a, b) => b.duePaise - a.duePaise)
        .slice(0, LIST_SIZE)
        .map(({ userId, name, duePaise }) => ({ userId, name, duePaise })),
    };
  }

  /**
   * The best sellers of the range, ranked by money (GST included) and by quantity, less what came
   * back in it. An item that only came back, or came back whole, isn't one.
   */
  topItems(caller: Caller, query: DashboardQuery): Promise<TopItemsWidget> {
    const { range, now, branch } = this.read(caller, query);
    const [current] = spans(range, now);
    return inBusiness(this.database, caller, async (tx) => {
      const moved = tx
        .select({
          itemId: billLines.itemId,
          totalPaise: sql`${billLines.totalPaise}`.as('total_paise'),
          stockQuantity: sql`${billLines.stockQuantity}`.as('stock_quantity'),
        })
        .from(billLines)
        .innerJoin(bills, eq(bills.id, billLines.billId))
        .where(billsWhere(current, branch))
        .unionAll(
          tx
            .select({
              itemId: billLines.itemId,
              totalPaise: sql`-${creditNoteLines.totalPaise}`.as('total_paise'),
              stockQuantity: sql`-${creditNoteLines.stockQuantity}`.as('stock_quantity'),
            })
            .from(creditNoteLines)
            .innerJoin(creditNotes, eq(creditNotes.id, creditNoteLines.creditNoteId))
            .innerJoin(billLines, eq(billLines.id, creditNoteLines.billLineId))
            .where(creditNotesWhere(current, branch)),
        )
        .as('moved');
      const salesPaise = num(sql`sum(${moved.totalPaise})`);
      const quantity = num(sql`coalesce(sum(${moved.stockQuantity}), 0)`);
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
          .from(moved)
          .innerJoin(items, eq(items.id, moved.itemId))
          .groupBy(items.id, items.name, items.hindiName, items.stockUnit)
          .having(sql`${by === 'money' ? salesPaise : quantity} > 0`)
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
