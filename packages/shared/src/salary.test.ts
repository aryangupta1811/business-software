import { describe, expect, it } from 'vitest';
import {
  dayStatus,
  daysInMonth,
  monthDates,
  type MarkedDay,
  type RegisterPerson,
  type SalaryRate,
  type ShopHoliday,
} from './attendance.js';
import {
  addMonth,
  finalizeBlock,
  monthPay,
  salaryDays,
  unpaidMonths,
  type MonthPayInput,
  type PayAdjustment,
} from './salary.js';

const BRANCH = '0190f0f0-0000-7000-8000-000000000001';
const NOVEMBER = '2026-11';
const AFTER = '2099-12-31';

const person = (extra: Partial<RegisterPerson> = {}): RegisterPerson => ({
  joiningDate: '2020-01-01',
  deactivatedOn: null,
  weeklyOffDay: null,
  homeBranchId: BRANCH,
  breaks: [],
  ...extra,
});
const monthly = (rupees: number): SalaryRate => ({
  fromMonth: '2020-01-01',
  kind: 'monthly',
  amountPaise: rupees * 100,
});
const daily = (rupees: number): SalaryRate => ({ ...monthly(rupees), kind: 'daily' });
const mark = (status: MarkedDay['status'], extra: Partial<MarkedDay> = {}): MarkedDay => ({
  status,
  late: false,
  overtimeMinutes: 0,
  ...extra,
});

type Marks = Record<string, MarkedDay>;

/** One person's month as the server works it out: `marks` by day number. */
function pay(
  options: Partial<Omit<MonthPayInput, 'days'>> & {
    marks?: Marks;
    who?: RegisterPerson;
    holidays?: ShopHoliday[];
  } = {},
) {
  const { marks = {}, who = person(), holidays = [], month = NOVEMBER, ...rest } = options;
  const saved = new Map(
    Object.entries(marks).map(([day, value]) => [`${month}-${day.padStart(2, '0')}`, value]),
  );
  return monthPay({
    month,
    days: salaryDays(who, month, holidays, saved, AFTER),
    rate: monthly(12_000),
    overtimeRatePaise: null,
    paidLeavesPerMonth: 0,
    adjustments: [],
    advancePaise: 0,
    plan: { perMonthPaise: null, capPercent: 50 },
    settlement: false,
    ...rest,
  });
}
const rupees = (paise: number) => paise / 100;
const adjust = (kind: PayAdjustment['kind'], amount: number): PayAdjustment => ({
  kind,
  amountPaise: amount * 100,
});

describe('salaryDays', () => {
  it('lists the days on the register, each with whether it is an off day by default', () => {
    // 1 November 2026 is a Sunday.
    const days = salaryDays(
      person({ weeklyOffDay: 0, joiningDate: '2026-11-07' }),
      NOVEMBER,
      [{ date: '2026-11-10', branchId: null }],
      new Map([['2026-11-08', mark('present')]]),
      '2026-11-10',
    );
    expect(days.map(({ date, status, offDay }) => [date, status, offDay])).toEqual([
      ['2026-11-07', 'present', false],
      ['2026-11-08', 'present', true],
      ['2026-11-09', 'present', false],
      ['2026-11-10', 'holiday', true],
    ]);
  });

  it('leaves out the days between leaving and coming back', () => {
    const who = person({ breaks: [{ from: '2026-11-03', to: '2026-11-28' }] });
    expect(salaryDays(who, NOVEMBER, [], new Map(), AFTER).map((day) => day.date)).toEqual([
      '2026-11-01',
      '2026-11-02',
      '2026-11-29',
      '2026-11-30',
    ]);
    expect(dayStatus(who, '2026-11-28', [], mark('present'))).toBeNull();
  });
});

describe('monthPay: monthly salary (05 #10, #11, #13)', () => {
  it.each(['2026-02', '2028-02', '2026-11', '2026-12'])(
    'pays a full month of %s exactly, whatever its length',
    (month) => {
      expect(pay({ month }).payablePaise).toBe(1_200_000);
    },
  );

  it('pays only the days between joining and leaving', () => {
    expect(rupees(pay({ who: person({ joiningDate: '2026-11-16' }) }).payablePaise)).toBe(6_000);
    expect(rupees(pay({ who: person({ deactivatedOn: '2026-11-10' }) }).payablePaise)).toBe(4_000);
    const both = person({ joiningDate: '2026-11-05', deactivatedOn: '2026-11-07' });
    expect(pay({ who: both })).toMatchObject({ daysOnRegister: 3, basicPaise: 120_000 });
  });

  it('pays weekly offs and shop holidays', () => {
    const result = pay({
      who: person({ weeklyOffDay: 0 }),
      holidays: [{ date: '2026-11-09', branchId: null }],
    });
    expect(result).toMatchObject({ absentHalfDays: 0, extraHalfDays: 0, payablePaise: 1_200_000 });
  });

  it('takes off a day for absent and half for a half-day, by the days in that month', () => {
    const marks = { 5: mark('absent') };
    expect(pay({ month: '2026-10', rate: monthly(10_000), marks })).toMatchObject({
      basicPaise: 1_000_000,
      absentPaise: 32_258,
      roundOffPaise: -42,
      payablePaise: 967_700,
    });
    const february = pay({
      month: '2026-02',
      rate: monthly(14_000),
      marks: { 3: mark('absent'), 4: mark('half_day') },
    });
    expect(february).toMatchObject({ absentHalfDays: 3, absentPaise: 75_000 });
    expect(rupees(february.payablePaise)).toBe(13_250);
  });

  it('counts leave beyond the quota as absent', () => {
    const marks = { 3: mark('paid_leave'), 4: mark('paid_leave'), 5: mark('paid_leave') };
    const at = (paidLeavesPerMonth: number) =>
      pay({ rate: monthly(15_000), marks, paidLeavesPerMonth });
    expect(at(1)).toMatchObject({ leaveBeyondQuota: 2, absentHalfDays: 4 });
    expect(rupees(at(1).payablePaise)).toBe(14_000);
    expect(rupees(at(0).payablePaise)).toBe(13_500);
    expect(rupees(at(3).payablePaise)).toBe(15_000);
    expect(at(5).leaveBeyondQuota).toBe(0);
  });

  it('pays one extra day for working on a weekly off or a holiday, half for half', () => {
    const base = {
      rate: monthly(15_000),
      who: person({ weeklyOffDay: 0 }),
      holidays: [{ date: '2026-11-09', branchId: BRANCH }],
    };
    expect(pay({ ...base, marks: { 1: mark('present') } })).toMatchObject({
      extraHalfDays: 2,
      offDayWorkPaise: 50_000,
      payablePaise: 1_550_000,
    });
    // A half-day on an off day adds half a day; it takes nothing off.
    expect(pay({ ...base, marks: { 8: mark('half_day'), 9: mark('present') } })).toMatchObject({
      absentHalfDays: 0,
      extraHalfDays: 3,
      offDayWorkPaise: 75_000,
    });
  });

  it('takes no pay for being late, and counts it (05 #14)', () => {
    const late = mark('present', { late: true });
    expect(pay({ marks: { 2: late, 3: late } }).payablePaise).toBe(1_200_000);
  });

  it('pays nothing for a month of absence', () => {
    const marks = Object.fromEntries(
      monthDates(NOVEMBER).map((_, index) => [index + 1, mark('absent')]),
    );
    expect(pay({ marks })).toMatchObject({ absentPaise: 1_200_000, payablePaise: 0 });
  });
});

describe('monthPay: daily wage (05 #12, #13)', () => {
  const sundays = person({ weeklyOffDay: 0 }); // 5 Sundays in November 2026

  it('pays each present day, half for a half-day, nothing for off days or absence', () => {
    const result = pay({
      rate: daily(500),
      who: sundays,
      marks: { 2: mark('half_day'), 3: mark('absent') },
      holidays: [{ date: '2026-11-09', branchId: null }],
    });
    // 30 days − 5 Sundays − 1 holiday − 1 absent − half.
    expect(result).toMatchObject({ basicPaise: 1_125_000, absentPaise: 0, offDayWorkPaise: 0 });
  });

  it("pays the normal day's wage for work on an off day", () => {
    const result = pay({
      rate: daily(500),
      who: sundays,
      marks: { 1: mark('present'), 8: mark('half_day') },
    });
    expect(result).toMatchObject({ basicPaise: 1_250_000, offDayWorkPaise: 75_000 });
  });

  it('pays leave within the quota the owner gave, and none beyond it', () => {
    const marks = { 3: mark('paid_leave'), 4: mark('paid_leave') };
    const at = (paidLeavesPerMonth: number) =>
      pay({ rate: daily(500), marks, paidLeavesPerMonth }).basicPaise;
    expect(at(0)).toBe(1_400_000);
    expect(at(1)).toBe(1_450_000);
  });

  it('pays half of an odd number of paise without losing any', () => {
    const rate: SalaryRate = { fromMonth: '2020-01-01', kind: 'daily', amountPaise: 33_333 };
    const who = person({ joiningDate: '2026-11-29' });
    const one = pay({ rate, who, marks: { 29: mark('half_day') } });
    expect(one.basicPaise).toBe(50_000); // 49,999.5
    const two = pay({ rate, who, marks: { 29: mark('half_day'), 30: mark('half_day') } });
    expect(two.basicPaise).toBe(33_333);
  });
});

describe('monthPay: overtime, additions, deductions (05 #14–#18)', () => {
  const overtime = mark('present', { overtimeMinutes: 210 });

  it('pays overtime by the hour, for monthly and daily alike', () => {
    for (const rate of [monthly(12_000), daily(500)]) {
      const result = pay({ rate, marks: { 2: overtime }, overtimeRatePaise: 6_000 });
      expect(result).toMatchObject({ overtimeMinutes: 210, overtimePaise: 21_000 });
    }
  });

  it('pays no overtime while it is switched off, and says so', () => {
    const result = pay({ marks: { 2: overtime } });
    expect(result).toMatchObject({ overtimeMinutes: 210, overtimePaise: 0 });
    expect(result.warnings).toEqual(['overtime_off']);
  });

  it('adds additions and takes deductions and fines off', () => {
    const adjustments = [adjust('addition', 1_000), adjust('fine', 200), adjust('deduction', 300)];
    expect(pay({ adjustments })).toMatchObject({
      additionsPaise: 100_000,
      deductionsPaise: 30_000,
      finesPaise: 20_000,
      payablePaise: 1_250_000,
    });
  });

  it('says how much more was taken off than there is to pay', () => {
    const adjustments = [adjust('deduction', 12_500)];
    expect(pay({ adjustments })).toMatchObject({ overDeductedPaise: 50_000, payablePaise: 0 });
    expect(pay({ adjustments: [adjust('deduction', 12_000)] })).toMatchObject({
      overDeductedPaise: 0,
      payablePaise: 0,
    });
  });

  it('warns above half the pay, and for fines above 3%, never at the limit', () => {
    const warned = (...adjustments: PayAdjustment[]) => pay({ adjustments }).warnings;
    expect(warned(adjust('deduction', 6_000))).toEqual([]);
    expect(warned(adjust('deduction', 6_001))).toEqual(['deductions_over_half']);
    expect(warned(adjust('fine', 360))).toEqual([]);
    expect(warned(adjust('fine', 361))).toEqual(['fines_over_limit']);
    // Recovery counts too, but the default cap alone never warns.
    expect(pay({ advancePaise: 3_000_000 }).warnings).toEqual([]);
    expect(pay({ advancePaise: 3_000_000, adjustments: [adjust('fine', 100)] }).warnings).toEqual([
      'deductions_over_half',
    ]);
  });
});

describe('monthPay: advances (05 #4, #20, #21)', () => {
  const plan = (perMonth: number | null, capPercent = 50) => ({
    perMonthPaise: perMonth === null ? null : perMonth * 100,
    capPercent,
  });

  /** The recoveries month after month until the advance is gone. */
  function recoveries(advance: number, options: Parameters<typeof pay>[0]) {
    let left = advance * 100;
    const taken: number[] = [];
    while (left > 0 && taken.length < 24) {
      const { recoveryPaise } = pay({ ...options, advancePaise: left });
      taken.push(rupees(recoveryPaise));
      left -= recoveryPaise;
    }
    return taken;
  }

  it('carries what does not fit to the next months by itself', () => {
    expect(recoveries(30_000, {})).toEqual([6_000, 6_000, 6_000, 6_000, 6_000]);
    expect(recoveries(5_000, { plan: plan(2_000) })).toEqual([2_000, 2_000, 1_000]);
    expect(recoveries(20_000, { plan: plan(9_000) })).toEqual([6_000, 6_000, 6_000, 2_000]);
    expect(recoveries(20_000, { plan: plan(null, 100) })).toEqual([12_000, 8_000]);
  });

  it('takes nothing while the amount per month is 0', () => {
    expect(pay({ advancePaise: 500_000, plan: plan(0) }).recoveryPaise).toBe(0);
  });

  it('caps by the pay before deductions, and never takes the pay below zero', () => {
    const month = { rate: monthly(4_000), advancePaise: 500_000 };
    expect(pay(month)).toMatchObject({ recoveryPaise: 200_000, payablePaise: 200_000 });
    expect(pay({ ...month, adjustments: [adjust('fine', 3_000)] })).toMatchObject({
      recoveryPaise: 100_000,
      payablePaise: 0,
    });
    expect(pay({ ...month, adjustments: [adjust('addition', 1_000)] })).toMatchObject({
      recoveryPaise: 250_000,
    });
  });

  it('keeps an advance in whole rupees when a limit cuts the recovery', () => {
    const rate: SalaryRate = { fromMonth: '2020-01-01', kind: 'monthly', amountPaise: 933_333 };
    expect(pay({ rate, advancePaise: 5_000_000 })).toMatchObject({
      recoveryPaise: 466_600,
      roundOffPaise: -33,
      payablePaise: 466_700,
    });
    // The last of an advance comes off to the paisa.
    expect(pay({ advancePaise: 12_345 }).recoveryPaise).toBe(12_345);
  });

  it('takes the whole advance in a final settlement, down to a pay of zero', () => {
    const left = { who: person({ deactivatedOn: '2026-11-10' }), settlement: true };
    expect(pay({ ...left, advancePaise: 300_000, plan: plan(500) })).toMatchObject({
      recoveryPaise: 300_000,
      payablePaise: 100_000,
    });
    expect(pay({ ...left, advancePaise: 900_000 })).toMatchObject({
      recoveryPaise: 400_000,
      payablePaise: 0,
      warnings: ['deductions_over_half'],
    });
  });
});

describe('monthPay on random months (05 #17)', () => {
  // mulberry32: the same "random" months on every run.
  let state = 20_261_225;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  const upTo = (max: number) => Math.floor(random() * (max + 1));
  const STATUSES = [
    'present',
    'half_day',
    'absent',
    'paid_leave',
    'weekly_off',
    'holiday',
  ] as const;

  it('gives lines that add up, and the exact pay rounded once', () => {
    for (let round = 0; round < 3_000; round += 1) {
      const month = `${String(2024 + upTo(4))}-${String(1 + upTo(11)).padStart(2, '0')}`;
      const length = daysInMonth(month);
      const who = person({ weeklyOffDay: upTo(1) === 0 ? null : upTo(6) });
      const marks: Marks = {};
      for (let day = 1; day <= length; day += 1) {
        if (random() < 0.6) continue;
        const status = STATUSES[upTo(5)] ?? 'present';
        marks[day] = mark(status, {
          overtimeMinutes: status === 'present' ? 30 * upTo(24) : 0,
        });
      }
      const kind = upTo(1) === 0 ? 'monthly' : 'daily';
      const amountPaise = 1 + upTo(kind === 'monthly' ? 5_000_000 : 200_000);
      const overtimeRatePaise = 1 + upTo(20_000);
      const quota = upTo(4);
      const result = pay({
        month,
        who,
        marks,
        rate: { kind, amountPaise },
        overtimeRatePaise,
        paidLeavesPerMonth: quota,
        adjustments: [adjust('addition', upTo(500))],
        advancePaise: upTo(3_000_000),
      });

      // Worked out again in another way: exact twice-the-days fractions, in BigInt.
      let halves = 0;
      let leaves = 0;
      let minutes = 0;
      for (const day of salaryDays(
        who,
        month,
        [],
        new Map(
          Object.entries(marks).map(([day, value]) => [`${month}-${day.padStart(2, '0')}`, value]),
        ),
        AFTER,
      )) {
        minutes += day.overtimeMinutes;
        const worked = day.status === 'present' ? 2 : day.status === 'half_day' ? 1 : 0;
        if (day.offDay && worked > 0) halves += worked + (kind === 'monthly' ? 2 : 0);
        else if (day.status === 'paid_leave') {
          leaves += 1;
          if (leaves <= quota) halves += 2;
        } else if (day.status === 'weekly_off' || day.status === 'holiday') {
          halves += kind === 'monthly' ? 2 : 0;
        } else halves += worked;
      }
      const under = BigInt(kind === 'monthly' ? length : 1);
      const top =
        BigInt(amountPaise) * BigInt(halves) * 60n +
        BigInt(overtimeRatePaise) * BigInt(minutes) * 2n * under;
      const bottom = 120n * under;
      const exact = Number((2n * top + bottom) / (2n * bottom));

      const earned =
        result.basicPaise - result.absentPaise + result.offDayWorkPaise + result.overtimePaise;
      expect(earned).toBe(exact);
      for (const line of [
        result.basicPaise,
        result.absentPaise,
        result.offDayWorkPaise,
        result.overtimePaise,
        result.recoveryPaise,
        result.payablePaise,
      ]) {
        expect(Number.isSafeInteger(line) && line >= 0).toBe(true);
      }
      expect(result.recoveryPaise * 2).toBeLessThanOrEqual(earned + result.additionsPaise);
      expect(result.payablePaise).toBe(
        earned + result.additionsPaise - result.recoveryPaise + result.roundOffPaise,
      );
      expect(result.payablePaise % 100).toBe(0);
      expect(result.roundOffPaise).toBeGreaterThan(-50);
      expect(result.roundOffPaise).toBeLessThanOrEqual(50);
    }
  });
});

describe('unpaidMonths (05 #23)', () => {
  const months = [
    { id: 'oct', amountPaise: 1_000 },
    { id: 'nov', amountPaise: 2_000 },
    { id: 'dec', amountPaise: 1_500 },
  ];
  const unpaid = (due: number) => Object.fromEntries(unpaidMonths(months, due));

  it('clears the oldest month first', () => {
    expect(unpaid(4_500)).toEqual({ oct: 1_000, nov: 2_000, dec: 1_500 });
    expect(unpaid(3_000)).toEqual({ oct: 0, nov: 1_500, dec: 1_500 });
    expect(unpaid(400)).toEqual({ oct: 0, nov: 0, dec: 400 });
    expect(unpaid(0)).toEqual({ oct: 0, nov: 0, dec: 0 });
  });
});

describe('finalizeBlock (05 #10, #19, #33)', () => {
  const ready: Parameters<typeof finalizeBlock>[0] = {
    month: NOVEMBER,
    today: '2026-12-01',
    leftOn: null,
    finalized: false,
    hasRate: true,
    hasAdjustments: false,
    daysOnRegister: 30,
    overDeductedPaise: 0,
  };

  it('waits for the month to end', () => {
    expect(finalizeBlock(ready)).toBeNull();
    expect(finalizeBlock({ ...ready, today: '2026-11-30' })).toBe('month_running');
  });

  it('settles someone who left at once, but not a month they had still to work', () => {
    const left = { ...ready, leftOn: '2026-11-10', today: '2026-11-10' };
    expect(finalizeBlock(left)).toBeNull();
    expect(finalizeBlock({ ...left, leftOn: '2026-12-02', today: '2026-11-20' })).toBe(
      'month_running',
    );
  });

  it('gives someone who left one more month, only for a correction', () => {
    const next = { ...ready, month: '2026-12', leftOn: '2026-11-10', daysOnRegister: 0 };
    const today = '2026-11-12';
    expect(finalizeBlock({ ...next, today })).toBe('not_on_register');
    expect(finalizeBlock({ ...next, today, hasAdjustments: true })).toBeNull();
    expect(finalizeBlock({ ...next, today, month: '2027-01', hasAdjustments: true })).toBe(
      'month_running',
    );
  });

  it('needs a salary, days and a pay that covers the deductions', () => {
    expect(finalizeBlock({ ...ready, hasRate: false })).toBe('salary_not_set');
    expect(finalizeBlock({ ...ready, daysOnRegister: 0 })).toBe('not_on_register');
    expect(finalizeBlock({ ...ready, overDeductedPaise: 1 })).toBe('deductions_too_big');
    expect(finalizeBlock({ ...ready, finalized: true })).toBe('already_finalized');
  });
});

describe('addMonth', () => {
  it('crosses a year both ways', () => {
    expect(addMonth('2026-12', 1)).toBe('2027-01');
    expect(addMonth('2026-01', -1)).toBe('2025-12');
  });
});
