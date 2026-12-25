// `09` #4: leave, absence, lateness and overtime, counted as the register counts them. Your own is
// always yours; anyone else's needs `attendance.view_all` (`05` #25).
import { asc, inArray, users, type Database } from '@business-software/db';
import {
  businessDate,
  monthCounts,
  type MonthCounts,
  type MonthDay,
} from '@business-software/shared';
import { z } from 'zod';
import type { AttendanceService } from '../../attendance/attendance.service.js';
import { attendanceDays, PERSON } from '../../attendance/people.js';
import type { Caller } from '../../http/session.js';
import {
  at,
  branchInput,
  inReadOnly,
  isMe,
  may,
  nameInput,
  NOT_STARTED,
  OWNER_IS_NOT_STAFF,
  periodInput,
  pick,
  pickBranch,
  readSelf,
  REFUSED,
  say,
  top,
  untilToday,
  type Picked,
  type Place,
} from './common.js';
import type { Lookup } from './lookup.js';

const input = z.strictObject({
  period: periodInput('The days to count'),
  person: nameInput(
    'One staff member\'s name, or "me" for the person asking. Leave out for all staff.',
  ).optional(),
  by: z
    .enum(['leave', 'late', 'overtime'])
    .optional()
    .describe('For all staff, who comes first: most days off (default), late days or overtime'),
  branch: branchInput.optional(),
});

const UNMARKED = 'A day nobody marked counts as present.';

export function attendanceLookup(
  database: Database,
  attendance: AttendanceService,
): Lookup<z.infer<typeof input>> {
  return {
    name: 'attendance',
    description:
      'Attendance of staff in a period: days off taken (absent, on paid leave, half days), late days and overtime, for one person with the dates, or for all staff. For pay and advances use salaries.',
    input,
    async run(caller, { period, person, by = 'leave', branch }, now) {
      const place = await inReadOnly(database, caller, (tx) => pickBranch(tx, caller, branch));
      if ('answer' in place) return place.answer;
      const who = await visible(database, attendance, caller, person, place.one);
      if ('answer' in who) return who.answer;
      const { ids, one } = who.one;
      return inReadOnly(database, caller, async (tx) => {
        const where = one === null ? { ...at(place.one), by } : { name: one };
        const today = businessDate(now);
        const dates = untilToday(period, today);
        if (dates === null) return say({ ...period, ...where }, NOT_STARTED);
        const rows =
          ids.length === 0
            ? []
            : await tx
                .select(PERSON)
                .from(users)
                .where(inArray(users.id, ids))
                .orderBy(asc(users.name), asc(users.id));
        const days = await attendanceDays(tx, rows, dates.from, dates.to, today);
        const counted = rows
          .map((row) => ({
            name: row.name ?? '',
            paidLeavesPerMonth: row.paidLeavesPerMonth,
            days: (days.get(row.id) ?? []).filter((day) => day.state !== null),
          }))
          .filter((row) => row.days.length > 0)
          .map((row) => ({ ...row, counts: monthCounts(row.days.map((day) => day.state)) }));
        const scope = { ...dates, ...where };
        if (one !== null) {
          const [own] = counted;
          if (own === undefined) {
            return say(scope, { person: one, notes: ['Not on the register on these days.'] });
          }
          return say(scope, {
            person: own.name,
            ...figures(own.counts),
            paidLeavesAllowedPerMonth: own.paidLeavesPerMonth,
            ...datesOff(own.days),
            notes: [UNMARKED],
          });
        }
        const rank = {
          leave: (counts: MonthCounts) => counts.holidaysTaken,
          late: (counts: MonthCounts) => counts.late,
          overtime: (counts: MonthCounts) => counts.overtimeMinutes,
        }[by];
        counted.sort((a, b) => rank(b.counts) - rank(a.counts) || a.name.localeCompare(b.name));
        return say(scope, {
          people: counted.length,
          ...top(counted, (row) => ({ person: row.name, ...figures(row.counts) })),
          notes: [UNMARKED],
        });
      });
    },
  };
}

const figures = (counts: MonthCounts) => ({
  // `05` #28: absent and leave days, a half day as half.
  daysOffTaken: counts.holidaysTaken,
  absent: counts.absent,
  paidLeave: counts.paidLeave,
  halfDays: counts.halfDay,
  lateDays: counts.late,
  overtime: `${String(counts.overtimeMinutes / 60)} hours`,
  present: counts.present,
  weeklyOffs: counts.weeklyOff,
  shopHolidays: counts.holiday,
});

/** The dates behind the counts, for one person. */
function datesOff(days: readonly MonthDay[]) {
  const written = days.flatMap(({ date, state }) => {
    if (state === null) return [];
    if (state.late) return [{ date, what: 'late' }];
    const off = { absent: 'absent', paid_leave: 'paid leave', half_day: 'half day' };
    return state.status in off ? [{ date, what: off[state.status as keyof typeof off] }] : [];
  });
  const { rows, ...more } = top(written, (day) => day);
  return { daysOffAndLate: rows, ...more };
}

interface Visible {
  ids: string[];
  /** The one person asked about; null for everyone. */
  one: string | null;
}

/** Whose days these are. Without the switch, any name but one's own is refused, known or not. */
async function visible(
  database: Database,
  attendance: AttendanceService,
  caller: Caller,
  asked: string | undefined,
  place: Place,
): Promise<Picked<Visible>> {
  const seesOthers = may(caller, 'attendance.view_all');
  const own = asked === undefined ? null : await readSelf(database, caller, asked, seesOthers);
  if (own !== null) return { one: { ids: [own.id], one: own.name } };
  if (!seesOthers) return { answer: REFUSED };
  if (asked !== undefined && isMe(asked)) return { answer: OWNER_IS_NOT_STAFF };
  const everyone = (await attendance.people(caller))
    // Staff get their branch's people from the service, and themselves wherever they work.
    .filter((row) => caller.role !== 'owner' || place.id === 'all' || row.homeBranchId === place.id)
    .map((row) => ({ ...row, archived: !row.active }));
  if (asked === undefined) return { one: { ids: everyone.map((row) => row.id), one: null } };
  const found = pick(everyone, asked);
  if ('answer' in found) return found;
  return { one: { ids: [found.one.id], one: found.one.name } };
}
