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
  staffBreaks,
  users,
  type Transaction,
} from '@business-software/db';
import {
  businessDate,
  type AttendanceStatus,
  type MarkedDay,
  type RegisterPerson,
  type SalaryDay,
} from '@business-software/shared';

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
