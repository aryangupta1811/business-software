import {
  formatPaise,
  type FinalizeBlock,
  type Paise,
  type RecoveryPlan,
  type SalaryEntryView,
  type SalaryRow,
} from '@business-software/shared';
import type { TFunction } from 'i18next';
import { ApiError } from '../api/client';
import type { DateWords } from '../lib/dates';
import { rupeesText } from '../staff/record-form';

/** "−₹322.58" for money that comes off; a real minus sign, which lines up with the digits. */
export const signedPaise = (paise: Paise): string =>
  `${paise < 0 ? '−' : ''}${formatPaise(Math.abs(paise))}`;

/** What a person's month is waiting for, as the list's badge. */
export function statusOf(row: SalaryRow): {
  key: 'finalized' | 'ready' | Exclude<FinalizeBlock, 'already_finalized'>;
  tone: 'success' | 'info' | 'neutral' | 'warning';
} {
  if (row.block === null) return { key: 'ready', tone: 'info' };
  if (row.block === 'already_finalized') return { key: 'finalized', tone: 'success' };
  const waiting = row.block === 'month_running' || row.block === 'not_on_register';
  return { key: row.block, tone: waiting ? 'neutral' : 'warning' };
}

/** How the advance comes back, in words (`05` #21). */
export function planText(t: TFunction, plan: RecoveryPlan): string {
  if (plan.perMonthPaise === 0) return t('salary.plan.paused');
  if (plan.perMonthPaise === null) {
    return t('salary.plan.allAtOnce', { percent: plan.capPercent });
  }
  return t('salary.plan.perMonth', {
    amount: rupeesText(plan.perMonthPaise),
    percent: plan.capPercent,
  });
}

/** What a ledger line is, in words. */
export function entryTitle(t: TFunction, words: DateWords, entry: SalaryEntryView): string {
  return t(`salary.entry.${entry.kind}`, {
    mode: entry.mode === null ? '' : t(`billing.payment.modes.${entry.mode}`),
    month: entry.month === null ? '' : words.shortMonth(entry.month),
  });
}

const PLAIN_CODES = [
  'changed',
  'already_finalized',
  'month_finalized',
  'already_reversed',
  'already_used',
  'own_salary',
  'other_branch',
  'network',
] as const;

/** The words for a refused change. */
export function failureText(t: TFunction, error: unknown): string {
  if (!(error instanceof ApiError)) return t('salary.errors.failed');
  if (error.code === 'forbidden') return t('errors.forbidden');
  if (error.code === 'more_than_due' || error.code === 'more_than_advance') {
    return t(`salary.errors.${error.code}`, {
      amount: rupeesText(Number(error.detail.availablePaise)),
    });
  }
  const known = PLAIN_CODES.find((code) => code === error.code);
  return t(`salary.errors.${known ?? 'failed'}`);
}
