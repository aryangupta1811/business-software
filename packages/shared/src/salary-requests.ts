// What the salary routes take and answer (P2.4, design
// `docs/plans/2026-12-25-p2.4-salary-design.md`; Module 05 #16–#27). Error messages are codes the
// web app translates (ADR 0036). The numbers are worked out in `salary.ts`.
import { z } from 'zod';
import { isoMonth, MAX_SALARY_PAISE, type MonthCounts, type SalaryRate } from './attendance.js';
import { ownerPasswordSchema } from './auth.js';
import { branchScope, text, uuid } from './fields.js';
import type { Paise } from './money.js';
import {
  ADJUSTMENT_KINDS,
  type AdjustmentKind,
  type FinalizeBlock,
  type MonthPay,
  type RecoveryPlan,
} from './salary.js';

/** `05` #23: salaries and advances are paid in cash or by UPI. */
export const SALARY_PAYMENT_MODES = ['cash', 'upi'] as const;
export type SalaryPaymentMode = (typeof SALARY_PAYMENT_MODES)[number];

/** The ledger's entries: each changes the advance, or the salary still due (design section 4). */
export const SALARY_ENTRY_KINDS = [
  'advance_given',
  'advance_repaid',
  'advance_recovered',
  'advance_written_off',
  'salary_earned',
  'salary_paid',
  'reversal',
] as const;
export type SalaryEntryKind = (typeof SALARY_ENTRY_KINDS)[number];

/** What the owner can take back; the others belong to a finalized month (`05` #19). */
export const REVERSIBLE_SALARY_KINDS: readonly SalaryEntryKind[] = [
  'advance_given',
  'advance_repaid',
  'advance_written_off',
  'salary_paid',
];

const amount = () =>
  z
    .int({ error: 'invalid' })
    .min(1, { error: 'too_small' })
    .max(MAX_SALARY_PAISE, { error: 'too_big' });

/** `GET /api/salary/months/:month`: the owner may add `branch`, as the branch picker does. */
export const salaryMonthQuerySchema = z.strictObject({
  branch: branchScope().optional(),
});
export type SalaryMonthQuery = z.infer<typeof salaryMonthQuerySchema>;

/** `POST /api/salary/people/:id/adjustments` (`05` #16): a reason is always needed. */
export const salaryAdjustmentSchema = z.strictObject({
  requestKey: uuid(),
  month: isoMonth(),
  kind: z.enum(ADJUSTMENT_KINDS, { error: 'invalid' }),
  amountPaise: amount(),
  reason: text(200),
});
export type SalaryAdjustmentInput = z.infer<typeof salaryAdjustmentSchema>;

/**
 * `POST /api/salary/people/:id/months/:month/finalize`. `payablePaise` is what the screen showed:
 * if the server works out anything else, nothing is saved (`409 changed`).
 */
export const finalizeMonthSchema = z.strictObject({
  requestKey: uuid(),
  payablePaise: z.int({ error: 'invalid' }).min(0, { error: 'invalid' }),
});
export type FinalizeMonthInput = z.infer<typeof finalizeMonthSchema>;

/** `POST …/payments`, `…/advances` and `…/repayments`: money that changed hands. */
export const salaryMoneySchema = z.strictObject({
  requestKey: uuid(),
  amountPaise: amount(),
  mode: z.enum(SALARY_PAYMENT_MODES, { error: 'invalid' }),
});
export type SalaryMoneyInput = z.infer<typeof salaryMoneySchema>;

/** `POST …/write-off` (owner only, `05` #4). */
export const advanceWriteOffSchema = ownerPasswordSchema.extend({
  requestKey: uuid(),
  amountPaise: amount(),
  reason: text(200),
});
export type AdvanceWriteOffInput = z.infer<typeof advanceWriteOffSchema>;

/** `POST /api/salary/entries/:id/reverse` (owner only): a payment or an advance typed by mistake. */
export const salaryReversalSchema = ownerPasswordSchema.extend({
  requestKey: uuid(),
  reason: text(200),
});
export type SalaryReversalInput = z.infer<typeof salaryReversalSchema>;

/** `PUT …/recovery` (owner only, `05` #21). */
export const recoveryPlanSchema = z.strictObject({
  perMonthPaise: z
    .int({ error: 'invalid' })
    .min(0, { error: 'too_small' })
    .max(MAX_SALARY_PAISE, { error: 'too_big' })
    .nullable(),
  capPercent: z
    .int({ error: 'invalid' })
    .min(1, { error: 'too_small' })
    .max(100, { error: 'too_big' }),
}) satisfies z.ZodType<RecoveryPlan>;

// ---- What the API answers ----

export interface SalaryAdjustmentView {
  id: string;
  kind: AdjustmentKind;
  amountPaise: Paise;
  reason: string;
}

/** One person's month: worked out now, or exactly as it was finalized. */
export interface SalarySlip extends MonthPay {
  /** Null while it is a draft. */
  id: string | null;
  month: string;
  /** Null: no salary set for this month, so every amount from it is 0. */
  rate: Pick<SalaryRate, 'kind' | 'amountPaise'> | null;
  overtimeRatePaise: Paise | null;
  paidLeavesPerMonth: number;
  counts: MonthCounts;
  /** The person left in this month or before it (`05` #4). */
  settlement: boolean;
  adjustments: SalaryAdjustmentView[];
  /** What is still left to return after this month's recovery (`05` #22). */
  advanceAfterPaise: Paise;
  /** Of a finalized month: what hasn't been paid yet. 0 for a draft. */
  unpaidPaise: Paise;
}

/** A person's two balances and how their advance comes back. */
export interface SalaryStanding {
  userId: string;
  name: string;
  homeBranchId: string;
  joiningDate: string;
  /** The day they left; null while they work here. */
  leftOn: string | null;
  /** What they still have to return. */
  advancePaise: Paise;
  /** What the shop still has to pay them. */
  duePaise: Paise;
  plan: RecoveryPlan;
}

export interface SalaryRow extends SalaryStanding {
  slip: SalarySlip;
  /** Why the month can't be finalized; null when it can. */
  block: FinalizeBlock | null;
}

/** `GET /api/salary/months/:month`: people on the register that month, or with a balance left. */
export interface SalaryMonthView {
  month: string;
  people: SalaryRow[];
}

/** A month's list added up, for the Salary page and the dashboard card that opens it (08 #5, #9). */
export interface SalaryTotals {
  duePaise: Paise;
  peopleDue: number;
  advancePaise: Paise;
  peopleWithAdvance: number;
  /** People with days in the month whose pay isn't finalized yet. */
  toFinalize: number;
}

export function salaryTotals(people: readonly SalaryRow[]): SalaryTotals {
  const owed = people.filter((row) => row.duePaise > 0);
  const owing = people.filter((row) => row.advancePaise > 0);
  return {
    duePaise: owed.reduce((sum, row) => sum + row.duePaise, 0),
    peopleDue: owed.length,
    advancePaise: owing.reduce((sum, row) => sum + row.advancePaise, 0),
    peopleWithAdvance: owing.length,
    toFinalize: people.filter((row) => row.slip.id === null && row.slip.daysOnRegister > 0).length,
  };
}

export interface SalaryEntryView {
  id: string;
  kind: SalaryEntryKind;
  /** Signed changes to the two balances; one of them is always 0. */
  advancePaise: Paise;
  duePaise: Paise;
  advanceAfterPaise: Paise;
  dueAfterPaise: Paise;
  /** Of a `salary_earned` and an `advance_recovered`: the month, `YYYY-MM`. */
  month: string | null;
  mode: SalaryPaymentMode | null;
  reason: string | null;
  reversesEntryId: string | null;
  businessDate: string;
}

/** `GET /api/salary/people/:id`: finalized months and the ledger, both newest first. */
export interface SalaryPersonView extends SalaryStanding {
  slips: SalarySlip[];
  entries: SalaryEntryView[];
}
