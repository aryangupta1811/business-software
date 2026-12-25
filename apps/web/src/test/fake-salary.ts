import {
  addMonth,
  businessDate,
  DEFAULT_RECOVERY_CAP_PERCENT,
  finalizeBlock,
  isSettlement,
  monthPay,
  type AdjustmentKind,
  type SalaryAdjustmentView,
  type SalaryDay,
  type SalaryEntryView,
  type SalaryRow,
  type SalarySlip,
} from '@business-software/shared';
import type { FakeAnswer } from './fake-api';
import { OWNER_PASSWORD } from './fake-staff';

export const LAST_MONTH = addMonth(businessDate(new Date()).slice(0, 7), -1);
/** Rates are listed for the salary card under this id. */
const RATE_ID = '00000000-0000-4000-8000-0000000000d1';

export interface FakeSalaryPerson {
  userId: string;
  name: string;
  joiningDate?: string;
  leftOn?: string | null;
  /** Rupees a month; null when no salary was ever set. */
  monthly: number | null;
  /** How many of last month's days were absent. */
  absent?: number;
  advancePaise?: number;
  duePaise?: number;
  adjustments?: SalaryAdjustmentView[];
}

const daysOf = (person: FakeSalaryPerson): SalaryDay[] => {
  const [year = 0, month = 1] = LAST_MONTH.split('-').map(Number);
  const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Array.from({ length }, (_, index) => ({
    date: `${LAST_MONTH}-${String(index + 1).padStart(2, '0')}`,
    status: index < (person.absent ?? 0) ? ('absent' as const) : ('present' as const),
    late: false,
    overtimeMinutes: 0,
    marked: false,
    offDay: false,
  }));
};

/**
 * The salary routes of the API over people the test can read, worked out with the real shared
 * maths: last month is the month to pay, and money moves the same two balances as the server.
 */
export function salaryRoutes(people: FakeSalaryPerson[]) {
  const state = people.map((person) => ({
    ...person,
    joiningDate: person.joiningDate ?? '2026-01-01',
    leftOn: person.leftOn ?? null,
    advancePaise: person.advancePaise ?? 0,
    duePaise: person.duePaise ?? 0,
    adjustments: [...(person.adjustments ?? [])],
    plan: { perMonthPaise: null as number | null, capPercent: DEFAULT_RECOVERY_CAP_PERCENT },
    slips: [] as SalarySlip[],
    entries: [] as SalaryEntryView[],
  }));
  type State = (typeof state)[number];
  let serial = 0;
  const nextId = () => `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`;

  const slipOf = (person: State, month: string): SalarySlip => {
    const saved = person.slips.find((slip) => slip.month === month);
    if (saved !== undefined) return saved;
    const days = month === LAST_MONTH ? daysOf(person) : [];
    const rate =
      person.monthly === null
        ? null
        : { kind: 'monthly' as const, amountPaise: person.monthly * 100 };
    const settlement = isSettlement(month, person.leftOn);
    const absent = days.filter((day) => day.status === 'absent').length;
    const pay = monthPay({
      month,
      rate: rate ?? { kind: 'monthly', amountPaise: 0 },
      overtimeRatePaise: null,
      paidLeavesPerMonth: 0,
      days,
      adjustments: person.adjustments,
      advancePaise: person.advancePaise,
      plan: person.plan,
      settlement,
    });
    return {
      ...pay,
      id: null,
      month,
      rate,
      overtimeRatePaise: null,
      paidLeavesPerMonth: 0,
      counts: {
        present: days.length - absent,
        halfDay: 0,
        absent,
        paidLeave: 0,
        weeklyOff: 0,
        holiday: 0,
        late: 0,
        overtimeMinutes: 0,
        holidaysTaken: 0,
      },
      settlement,
      adjustments: person.adjustments,
      advanceAfterPaise: person.advancePaise - pay.recoveryPaise,
      unpaidPaise: 0,
    };
  };

  const standing = (person: State) => ({
    userId: person.userId,
    name: person.name,
    homeBranchId: '00000000-0000-4000-8000-000000000003',
    joiningDate: person.joiningDate,
    leftOn: person.leftOn,
    advancePaise: person.advancePaise,
    duePaise: person.duePaise,
    plan: person.plan,
  });

  const rowOf = (person: State, month: string): SalaryRow => {
    const slip = slipOf(person, month);
    return {
      ...standing(person),
      slip,
      block: finalizeBlock({
        month,
        today: businessDate(new Date()),
        leftOn: person.leftOn,
        finalized: slip.id !== null,
        hasRate: slip.rate !== null,
        hasAdjustments: slip.adjustments.length > 0,
        daysOnRegister: slip.daysOnRegister,
        overDeductedPaise: slip.overDeductedPaise,
      }),
    };
  };

  /** Writes a ledger line and moves both balances, as `moveSalary` does. */
  const move = (
    person: State,
    entry: Pick<SalaryEntryView, 'kind' | 'advancePaise' | 'duePaise'> & Partial<SalaryEntryView>,
  ): SalaryEntryView => {
    person.advancePaise += entry.advancePaise;
    person.duePaise += entry.duePaise;
    const line: SalaryEntryView = {
      id: nextId(),
      month: null,
      mode: null,
      reason: null,
      reversesEntryId: null,
      businessDate: businessDate(new Date()),
      ...entry,
      advanceAfterPaise: person.advancePaise,
      dueAfterPaise: person.duePaise,
    };
    person.entries.unshift(line);
    return line;
  };

  const routes: Record<string, FakeAnswer | ((body: unknown, url: string) => FakeAnswer)> = {};
  const thisMonth = businessDate(new Date()).slice(0, 7);
  for (const month of [addMonth(thisMonth, -2), LAST_MONTH, thisMonth, addMonth(thisMonth, 1)]) {
    routes[`GET /api/salary/months/${month}`] = () => ({
      body: { month, people: state.map((person) => rowOf(person, month)) },
    });
  }
  for (const person of state) {
    const base = `/api/salary/people/${person.userId}`;
    routes[`GET /api/staff/${person.userId}/salary-rates`] = () => ({
      body:
        person.monthly === null
          ? []
          : [
              {
                id: RATE_ID,
                fromMonth: `${person.joiningDate.slice(0, 7)}-01`,
                kind: 'monthly',
                amountPaise: person.monthly * 100,
                createdAt: '2026-01-01T10:00:00.000Z',
              },
            ],
    });
    routes[`GET ${base}`] = () => ({
      body: { ...standing(person), slips: person.slips, entries: person.entries },
    });
    routes[`POST ${base}/adjustments`] = (body) => {
      const input = body as { kind: AdjustmentKind; amountPaise: number; reason: string };
      const { kind, amountPaise, reason } = input;
      const added: SalaryAdjustmentView = { id: nextId(), kind, amountPaise, reason };
      person.adjustments.push(added);
      routes[`POST /api/salary/adjustments/${added.id}/remove`] = () => {
        person.adjustments = person.adjustments.filter((one) => one.id !== added.id);
        return { status: 204 };
      };
      return { status: 201, body: added };
    };
    routes[`POST ${base}/months/${LAST_MONTH}/finalize`] = (body) => {
      const draft = slipOf(person, LAST_MONTH);
      if ((body as { payablePaise: number }).payablePaise !== draft.payablePaise) {
        return { status: 409, body: { code: 'changed' } };
      }
      move(person, {
        kind: 'salary_earned',
        advancePaise: 0,
        duePaise: draft.payablePaise,
        month: LAST_MONTH,
      });
      if (draft.recoveryPaise > 0) {
        move(person, {
          kind: 'advance_recovered',
          advancePaise: -draft.recoveryPaise,
          duePaise: 0,
          month: LAST_MONTH,
        });
      }
      const slip = { ...draft, id: nextId(), unpaidPaise: draft.payablePaise };
      person.slips.unshift(slip);
      return { status: 201, body: slip };
    };
    routes[`POST ${base}/payments`] = (body) => {
      const input = body as { amountPaise: number; mode: 'cash' | 'upi' };
      if (input.amountPaise > person.duePaise) {
        return { status: 422, body: { code: 'more_than_due', availablePaise: person.duePaise } };
      }
      person.slips = person.slips.map((slip) => ({
        ...slip,
        unpaidPaise: slip.unpaidPaise - input.amountPaise,
      }));
      return {
        status: 201,
        body: move(person, {
          kind: 'salary_paid',
          advancePaise: 0,
          duePaise: -input.amountPaise,
          mode: input.mode,
        }),
      };
    };
    routes[`POST ${base}/advances`] = (body) => {
      const input = body as { amountPaise: number; mode: 'cash' | 'upi' };
      const line = move(person, {
        kind: 'advance_given',
        advancePaise: input.amountPaise,
        duePaise: 0,
        mode: input.mode,
      });
      routes[`POST /api/salary/entries/${line.id}/reverse`] = (reversal) => {
        const { ownerPassword, reason } = reversal as { ownerPassword: string; reason: string };
        if (ownerPassword !== OWNER_PASSWORD) {
          return { status: 401, body: { code: 'wrong_password' } };
        }
        return {
          status: 201,
          body: move(person, {
            kind: 'reversal',
            advancePaise: -line.advancePaise,
            duePaise: 0,
            reason,
            reversesEntryId: line.id,
          }),
        };
      };
      return { status: 201, body: line };
    };
    routes[`POST ${base}/repayments`] = (body) => {
      const input = body as { amountPaise: number; mode: 'cash' | 'upi' };
      return {
        status: 201,
        body: move(person, {
          kind: 'advance_repaid',
          advancePaise: -input.amountPaise,
          duePaise: 0,
          mode: input.mode,
        }),
      };
    };
    routes[`PUT ${base}/recovery`] = (body) => {
      person.plan = body as State['plan'];
      return { body: person.plan };
    };
    routes[`POST ${base}/write-off`] = (body) => {
      const input = body as { amountPaise: number; reason: string; ownerPassword: string };
      if (input.ownerPassword !== OWNER_PASSWORD) {
        return { status: 401, body: { code: 'wrong_password' } };
      }
      return {
        status: 201,
        body: move(person, {
          kind: 'advance_written_off',
          advancePaise: -input.amountPaise,
          duePaise: 0,
          reason: input.reason,
        }),
      };
    };
  }
  return { state, routes };
}
