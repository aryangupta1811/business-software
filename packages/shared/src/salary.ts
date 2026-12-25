// A month's pay, its advance recovery and what is still unpaid (P2.4, design
// `docs/plans/2026-12-25-p2.4-salary-design.md`; Module 05 #10–#23; ADR 0054). The draft on the
// screen and the server's finalizing both call `monthPay`. Money is whole paise (ADR 0008).
import {
  dayStatus,
  daysInMonth,
  monthDates,
  type AttendanceStatus,
  type DayState,
  type MarkedDay,
  type RegisterPerson,
  type SalaryRate,
  type ShopHoliday,
} from './attendance.js';
import type { Paise } from './money.js';

/** `05` #21: a month's recovery takes at most this share of the month's pay, unless changed. */
export const DEFAULT_RECOVERY_CAP_PERCENT = 50;
/** Code on Wages, 2019, s. 18(3) and s. 19(4); the app warns and never blocks (`05` #18). */
const LEGAL_DEDUCTION_PERCENT = 50;
const LEGAL_FINE_PERCENT = 3;

// ---- The month's days ----

/** One day of a month as it is paid, and as a finalized month keeps it. */
export interface SalaryDay extends DayState {
  date: string;
  /** A weekly off or a shop holiday by default: work on it pays extra (`05` #13). */
  offDay: boolean;
}

/** The days a person is on the register in a month, up to `until`, each as `dayStatus` has it. */
export function salaryDays(
  person: RegisterPerson,
  month: string,
  holidays: readonly ShopHoliday[],
  marks: ReadonlyMap<string, MarkedDay>,
  until: string,
): SalaryDay[] {
  return monthDates(month).flatMap((date) => {
    const byDefault = dayStatus(person, date, holidays, null);
    const day = dayStatus(person, date, holidays, marks.get(date) ?? null);
    if (date > until || byDefault === null || day === null) return [];
    return [{ date, ...day, offDay: isOff(byDefault.status) }];
  });
}

const isOff = (status: AttendanceStatus) => status === 'weekly_off' || status === 'holiday';

// ---- The pay ----

/** A one-off change to a month's pay (`05` #16). A fine is told apart for the legal warning. */
export const ADJUSTMENT_KINDS = ['addition', 'deduction', 'fine'] as const;
export type AdjustmentKind = (typeof ADJUSTMENT_KINDS)[number];

export interface PayAdjustment {
  kind: AdjustmentKind;
  amountPaise: Paise;
}

/** How an advance comes back (`05` #21). */
export interface RecoveryPlan {
  /** Null: all at once, as far as the cap allows. 0 pauses it. */
  perMonthPaise: Paise | null;
  /** 1 to 100: the most of a month's pay a recovery may take. */
  capPercent: number;
}

export interface MonthPayInput {
  month: string;
  days: readonly SalaryDay[];
  rate: Pick<SalaryRate, 'kind' | 'amountPaise'>;
  /** Paise per hour; null while overtime is off (`05` #15). */
  overtimeRatePaise: Paise | null;
  paidLeavesPerMonth: number;
  adjustments: readonly PayAdjustment[];
  /** What the person still has to return before this month. */
  advancePaise: Paise;
  plan: RecoveryPlan;
  /** The person has left: the whole advance comes off, whatever the plan (`05` #4). */
  settlement: boolean;
}

/** What a month's days come to, whatever the salary. */
export interface DayTotals {
  daysOnRegister: number;
  /** Half days taken off a monthly salary: absent, half-days and leave beyond the quota. */
  absentHalfDays: number;
  /** Half days worked on weekly offs and holidays. */
  extraHalfDays: number;
  leaveBeyondQuota: number;
  overtimeMinutes: number;
}

export type PayWarning = 'deductions_over_half' | 'fines_over_limit' | 'overtime_off';

/** Every amount is 0 or more except the round-off; `absentPaise` and what follows additions come off. */
export interface MonthPay extends DayTotals {
  daysInMonth: number;
  basicPaise: Paise;
  absentPaise: Paise;
  offDayWorkPaise: Paise;
  overtimePaise: Paise;
  additionsPaise: Paise;
  deductionsPaise: Paise;
  finesPaise: Paise;
  recoveryPaise: Paise;
  roundOffPaise: Paise;
  payablePaise: Paise;
  /** Above 0: more is taken off than there is to pay, so the month can't be finalized. */
  overDeductedPaise: Paise;
  warnings: PayWarning[];
}

/** `top ÷ bottom` to the nearest whole number, halves up. Both are whole, and `top` is 0 or more. */
const roundedShare = (top: number, bottom: number) => Math.floor((2 * top + bottom) / (2 * bottom));

const wholeRupees = (paise: Paise) => paise - (paise % 100);

/** Counts the days, in half days; `paidHalfDays` is what a daily wage pays on normal days. */
export function dayTotals(
  days: readonly SalaryDay[],
  paidLeavesPerMonth: number,
): DayTotals & { paidHalfDays: number } {
  let absentHalfDays = 0;
  let extraHalfDays = 0;
  let workedHalfDays = 0;
  let leaves = 0;
  let overtimeMinutes = 0;
  for (const day of days) {
    const worked = day.status === 'present' ? 2 : day.status === 'half_day' ? 1 : 0;
    overtimeMinutes += day.overtimeMinutes;
    if (day.status === 'paid_leave') leaves += 1;
    else if (worked > 0 && day.offDay) extraHalfDays += worked;
    else if (!isOff(day.status)) {
      workedHalfDays += worked;
      absentHalfDays += 2 - worked;
    }
  }
  const leaveBeyondQuota = Math.max(0, leaves - paidLeavesPerMonth);
  return {
    daysOnRegister: days.length,
    absentHalfDays: absentHalfDays + 2 * leaveBeyondQuota,
    extraHalfDays,
    leaveBeyondQuota,
    overtimeMinutes,
    paidHalfDays: workedHalfDays + 2 * (leaves - leaveBeyondQuota),
  };
}

/**
 * One month's pay (design section 2). A day's pay is never rounded: the lines are whole numbers
 * over one denominator, the running total after each is rounded to the paisa, and a line is the
 * difference between two running totals. So the lines add up, to the exact pay rounded once.
 * The largest number here is about 10^11, far inside what a JavaScript number holds exactly.
 */
export function monthPay(input: MonthPayInput): MonthPay {
  const { days, rate } = input;
  const length = daysInMonth(input.month);
  const { paidHalfDays, ...totals } = dayTotals(days, input.paidLeavesPerMonth);
  const { absentHalfDays, extraHalfDays, overtimeMinutes } = totals;

  const monthly = rate.kind === 'monthly';
  // A monthly salary is shared over the month's half days; a daily wage over the two in a day.
  const bottom = monthly ? 2 * length : 2;
  const basic = rate.amountPaise * (monthly ? 2 * days.length : paidHalfDays);
  const absent = monthly ? rate.amountPaise * absentHalfDays : 0;
  const offDayWork = rate.amountPaise * extraHalfDays;
  // Overtime is marked in half hours, so its half-hours over 2 fit the same denominator.
  const overtime = (input.overtimeRatePaise ?? 0) * (overtimeMinutes / 30) * (bottom / 2);
  const afterBasic = roundedShare(basic, bottom);
  const afterAbsent = roundedShare(basic - absent, bottom);
  const afterOffDays = roundedShare(basic - absent + offDayWork, bottom);
  const earned = roundedShare(basic - absent + offDayWork + overtime, bottom);

  const sum = (kind: AdjustmentKind) =>
    input.adjustments
      .filter((adjustment) => adjustment.kind === kind)
      .reduce((total, adjustment) => total + adjustment.amountPaise, 0);
  const additionsPaise = sum('addition');
  const deductionsPaise = sum('deduction');
  const finesPaise = sum('fine');
  const pay = earned + additionsPaise;
  const left = pay - deductionsPaise - finesPaise;
  const recoveryPaise = recovery(input, pay, Math.max(0, left));
  const net = Math.max(0, left) - recoveryPaise;
  const payablePaise = roundedShare(net, 100) * 100;

  const lines = {
    daysInMonth: length,
    ...totals,
    basicPaise: afterBasic,
    absentPaise: afterBasic - afterAbsent,
    offDayWorkPaise: afterOffDays - afterAbsent,
    overtimePaise: earned - afterOffDays,
    additionsPaise,
    deductionsPaise,
    finesPaise,
    recoveryPaise,
    roundOffPaise: payablePaise - net,
    payablePaise,
    overDeductedPaise: Math.max(0, -left),
  };
  return { ...lines, warnings: payWarnings(lines, input.overtimeRatePaise) };
}

/** What the owner should know before paying (`05` #18); a warning never blocks. */
export function payWarnings(
  pay: Omit<MonthPay, 'warnings'>,
  overtimeRatePaise: Paise | null,
): PayWarning[] {
  const paid =
    pay.basicPaise - pay.absentPaise + pay.offDayWorkPaise + pay.overtimePaise + pay.additionsPaise;
  const takenOff = pay.deductionsPaise + pay.finesPaise + pay.recoveryPaise;
  const warnings: PayWarning[] = [];
  if (takenOff * 100 > paid * LEGAL_DEDUCTION_PERCENT) warnings.push('deductions_over_half');
  if (pay.finesPaise * 100 > paid * LEGAL_FINE_PERCENT) warnings.push('fines_over_limit');
  if (pay.overtimeMinutes > 0 && overtimeRatePaise === null) warnings.push('overtime_off');
  return warnings;
}

/** `05` #21, #4: what of the advance comes off this month; the rest waits for the next. */
function recovery(input: MonthPayInput, pay: Paise, left: Paise): Paise {
  const { advancePaise, plan, settlement } = input;
  // A limit cuts at a whole rupee, so an advance given in rupees stays in rupees.
  if (settlement) return Math.min(advancePaise, wholeRupees(left));
  const cap = Math.floor((pay * plan.capPercent) / 100);
  return Math.min(
    advancePaise,
    plan.perMonthPaise ?? advancePaise,
    wholeRupees(Math.min(cap, left)),
  );
}

// ---- When a month can be finalized ----

/** `YYYY-MM` plus whole months. */
export function addMonth(month: string, months: number): string {
  const [year = 0, number = 0] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number - 1 + months, 1)).toISOString().slice(0, 7);
}

/** `05` #4: the month someone left in, and any after it, settles their account. */
export const isSettlement = (month: string, leftOn: string | null) =>
  leftOn !== null && leftOn.slice(0, 7) <= month;

export type FinalizeBlock =
  | 'already_finalized'
  | 'not_on_register'
  | 'month_running'
  | 'salary_not_set'
  | 'deductions_too_big';

/**
 * Why a month can't be finalized yet, or null. It must be over (`05` #10), or the person has left
 * (`05` #4). Someone who left can have one month more than today's, for a correction only.
 */
export function finalizeBlock(state: {
  month: string;
  today: string;
  /** The day they left; null while they work here. */
  leftOn: string | null;
  finalized: boolean;
  hasRate: boolean;
  hasAdjustments: boolean;
  daysOnRegister: number;
  overDeductedPaise: Paise;
}): FinalizeBlock | null {
  const { month, today, leftOn } = state;
  const thisMonth = today.slice(0, 7);
  if (state.finalized) return 'already_finalized';
  if (state.daysOnRegister === 0 && !state.hasAdjustments) return 'not_on_register';
  const settling =
    leftOn !== null &&
    leftOn <= today &&
    isSettlement(month, leftOn) &&
    month <= addMonth(thisMonth, 1);
  if (month >= thisMonth && !settling) return 'month_running';
  if (!state.hasRate) return 'salary_not_set';
  return state.overDeductedPaise > 0 ? 'deductions_too_big' : null;
}

// ---- What is still unpaid ----

/**
 * What each finalized month still has unpaid, for a person owed `duePaise` in all (`05` #23).
 * Payments clear the oldest month first, so the newest months that add up to the balance are the
 * unpaid ones. `months` are oldest first. Worked out when read, never stored (as `unpaidEntries`).
 */
export function unpaidMonths(
  months: readonly { id: string; amountPaise: Paise }[],
  duePaise: Paise,
): Map<string, Paise> {
  const unpaid = new Map<string, Paise>();
  let left = duePaise;
  for (const month of months.toReversed()) {
    const owed = Math.min(month.amountPaise, left);
    unpaid.set(month.id, owed);
    left -= owed;
  }
  return unpaid;
}
