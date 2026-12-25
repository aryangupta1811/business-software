// A staff member as the register, a person's month and the salary read them: the columns, the days
// they were away, and a finalized month's own days (P2.3 and P2.4 designs; ADRs 0048, 0054).
import { NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  attendanceMarks,
  eq,
  inArray,
  salaryMonths,
  sql,
  staffBreaks,
  users,
  type Transaction,
} from '@business-software/db';
import {
  addDays,
  businessDate,
  dayStatus,
  type AttendanceStatus,
  type DayState,
  type MarkedDay,
  type MonthDay,
  type RegisterPerson,
  type SalaryDay,
} from '@business-software/shared';
import { liveHolidays } from './holidays.service.js';

export const PERSON = {
  id: users.id,
  name: users.name,
  homeBranchId: users.homeBranchId,
  joiningDate: users.joiningDate,
  deactivatedAt: users.deactivatedAt,
  weeklyOffDay: users.weeklyOffDay,
  paidLeavesPerMonth: users.paidLeavesPerMonth,
  overtimeRatePaise: users.overtimeRatePaise,
};

export interface PersonRow {
  id: string;
  name: string | null;
  homeBranchId: string | null;
  joiningDate: string | null;
  deactivatedAt: Date | null;
  weeklyOffDay: number | null;
  paidLeavesPerMonth: number;
  overtimeRatePaise: number | null;
}

export const MARK = {
  id: attendanceMarks.id,
  userId: attendanceMarks.userId,
  date: attendanceMarks.date,
  status: attendanceMarks.status,
  late: attendanceMarks.late,
  overtimeMinutes: attendanceMarks.overtimeMinutes,
  version: attendanceMarks.version,
};

export interface MarkRow {
  id: string;
  userId: string;
  date: string;
  status: string;
  late: boolean;
  overtimeMinutes: number;
  version: number;
}

type Break = RegisterPerson['breaks'][number];

/** The person as `dayStatus` reads them. */
export function registerPerson(row: PersonRow, breaks: readonly Break[]): RegisterPerson {
  if (row.homeBranchId === null || row.joiningDate === null) {
    throw new Error('Staff row has no home branch or joining date');
  }
  return {
    joiningDate: row.joiningDate,
    deactivatedOn: row.deactivatedAt === null ? null : businessDate(row.deactivatedAt),
    weeklyOffDay: row.weeklyOffDay,
    homeBranchId: row.homeBranchId,
    breaks,
  };
}

export function markedDay(row: MarkRow | undefined): MarkedDay | null {
  if (row === undefined) return null;
  return {
    status: row.status as AttendanceStatus,
    late: row.late,
    overtimeMinutes: row.overtimeMinutes,
  };
}

/**
 * A staff member of this business (never the owner's row); else 404. Locked, they are locked
 * against everything their pay is worked out from. `FOR UPDATE` would deadlock two people
 * recording something about each other, on the foreign keys of `created_by` (ADR 0054).
 */
export async function staffPerson(tx: Transaction, id: string, lock = false): Promise<PersonRow> {
  const query = tx
    .select(PERSON)
    .from(users)
    .where(and(eq(users.id, id), eq(users.role, 'staff')));
  const [row] = await (lock ? query.for('no key update') : query);
  if (row === undefined) throw new NotFoundException({ code: 'not_found' });
  return row;
}

/** The days each person was away between leaving and coming back. */
export async function breaksOf(tx: Transaction, ids: string[]): Promise<Map<string, Break[]>> {
  const found = new Map<string, Break[]>(ids.map((id) => [id, []]));
  if (ids.length === 0) return found;
  const rows = await tx
    .select({ userId: staffBreaks.userId, from: staffBreaks.fromDate, to: staffBreaks.toDate })
    .from(staffBreaks)
    .where(inArray(staffBreaks.userId, ids))
    .orderBy(asc(staffBreaks.fromDate));
  for (const { userId, ...days } of rows) found.get(userId)?.push(days);
  return found;
}

export interface FinalizedDays {
  days: SalaryDay[];
  paidLeavesPerMonth: number;
}

/** The days of `month` (`YYYY-MM`) as they were paid, for whoever's is finalized (`05` #19). */
export async function finalizedDays(
  tx: Transaction,
  ids: string[],
  month: string,
): Promise<Map<string, FinalizedDays>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({
      userId: salaryMonths.userId,
      days: salaryMonths.days,
      paidLeavesPerMonth: salaryMonths.paidLeavesPerMonth,
    })
    .from(salaryMonths)
    .where(and(eq(salaryMonths.month, `${month}-01`), inArray(salaryMonths.userId, ids)));
  return new Map(rows.map(({ userId, ...saved }) => [userId, saved]));
}

/** A day of a finalized month as it was paid; null when it wasn't on the register. */
export function paidDay(finalized: Pick<FinalizedDays, 'days'>, date: string): DayState | null {
  const day = finalized.days.find((candidate) => candidate.date === date);
  if (day === undefined) return null;
  return {
    status: day.status,
    late: day.late,
    overtimeMinutes: day.overtimeMinutes,
    marked: day.marked,
  };
}

/**
 * Each person's days from `from` to `to`: as they were paid where the month is finalized, else as
 * the register has them. It covers today and the days before it (`05` #32); a later day is null.
 */
export async function attendanceDays(
  tx: Transaction,
  people: readonly PersonRow[],
  from: string,
  to: string,
  today: string,
): Promise<Map<string, MonthDay[]>> {
  if (people.length === 0) return new Map();
  const ids = people.map((person) => person.id);
  const breaks = await breaksOf(tx, ids);
  const holidays = await liveHolidays(tx, from, to);
  const marks = await tx
    .select(MARK)
    .from(attendanceMarks)
    .where(
      and(
        inArray(attendanceMarks.userId, ids),
        sql`${attendanceMarks.date} between ${from} and ${to}`,
      ),
    );
  const paid = await tx
    .select({ userId: salaryMonths.userId, month: salaryMonths.month, days: salaryMonths.days })
    .from(salaryMonths)
    .where(
      and(
        inArray(salaryMonths.userId, ids),
        sql`${salaryMonths.month} between ${`${from.slice(0, 7)}-01`} and ${to}`,
      ),
    );
  const markOf = new Map(marks.map((mark) => [`${mark.userId} ${mark.date}`, mark]));
  const paidOf = new Map(paid.map((row) => [`${row.userId} ${row.month.slice(0, 7)}`, row]));
  const dates: string[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date);
  return new Map(
    people.map((person) => {
      const onRegister = registerPerson(person, breaks.get(person.id) ?? []);
      const days = dates.map((date): MonthDay => {
        const finalized = paidOf.get(`${person.id} ${date.slice(0, 7)}`);
        if (finalized !== undefined) return { date, state: paidDay(finalized, date) };
        if (date > today) return { date, state: null };
        const mark = markedDay(markOf.get(`${person.id} ${date}`));
        return { date, state: dayStatus(onRegister, date, holidays, mark) };
      });
      return [person.id, days];
    }),
  );
}
