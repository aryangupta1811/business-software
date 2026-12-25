import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { MAX_SALARY_PAISE } from './attendance.js';
import { fieldErrors } from './fields.js';
import {
  advanceWriteOffSchema,
  finalizeMonthSchema,
  recoveryPlanSchema,
  salaryAdjustmentSchema,
  salaryMoneySchema,
} from './salary-requests.js';

const requestKey = '0190f0f0-0000-7000-8000-000000000001';
const codes = (schema: z.ZodType, body: unknown) => {
  const result = schema.safeParse(body);
  return result.success ? {} : fieldErrors(result.error);
};

describe('the salary requests', () => {
  it('takes whole paise above zero, in cash or by UPI', () => {
    const money = { requestKey, amountPaise: 1, mode: 'upi' };
    expect(codes(salaryMoneySchema, money)).toEqual({});
    expect(codes(salaryMoneySchema, { ...money, amountPaise: 0 })).toEqual({
      amountPaise: 'too_small',
    });
    expect(codes(salaryMoneySchema, { ...money, amountPaise: 1.5, mode: 'card' })).toEqual({
      amountPaise: 'invalid',
      mode: 'invalid',
    });
    expect(codes(salaryMoneySchema, { ...money, amountPaise: MAX_SALARY_PAISE + 1 })).toEqual({
      amountPaise: 'too_big',
    });
  });

  it('needs a reason for every addition, deduction, fine and write-off (05 #4, #16)', () => {
    const adjustment = { requestKey, month: '2026-11', kind: 'fine', amountPaise: 100 };
    expect(codes(salaryAdjustmentSchema, { ...adjustment, reason: ' ' })).toEqual({
      reason: 'required',
    });
    expect(
      codes(salaryAdjustmentSchema, { ...adjustment, reason: 'Late', month: '2026-13' }),
    ).toEqual({ month: 'invalid' });
    expect(
      codes(advanceWriteOffSchema, { requestKey, amountPaise: 1, ownerPassword: 'x', reason: '' }),
    ).toEqual({ reason: 'required' });
  });

  it('takes "all at once", a pause and an amount per month, with a cap of 1 to 100%', () => {
    for (const perMonthPaise of [null, 0, 200_000]) {
      expect(codes(recoveryPlanSchema, { perMonthPaise, capPercent: 50 })).toEqual({});
    }
    expect(codes(recoveryPlanSchema, { perMonthPaise: -1, capPercent: 101 })).toEqual({
      perMonthPaise: 'too_small',
      capPercent: 'too_big',
    });
    expect(codes(recoveryPlanSchema, { perMonthPaise: null, capPercent: 0 })).toEqual({
      capPercent: 'too_small',
    });
  });

  it('finalizes a pay of zero too', () => {
    expect(codes(finalizeMonthSchema, { requestKey, payablePaise: 0 })).toEqual({});
  });
});
