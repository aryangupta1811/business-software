// The salary routes (P2.4 design section 6; Module 05 #16–#27), as queries and writes.
import type {
  AdvanceWriteOffInput,
  FinalizeMonthInput,
  RecoveryPlan,
  SalaryAdjustmentInput,
  SalaryAdjustmentView,
  SalaryEntryView,
  SalaryMoneyInput,
  SalaryMonthView,
  SalaryPersonView,
  SalaryReversalInput,
  SalarySlip,
} from '@business-software/shared';
import { useQuery } from '@tanstack/react-query';
import { apiRequest } from '../api/client';

/** Everything salary caches lives under this key, so one call refreshes it all after a change. */
export const SALARY_KEY = ['salary'] as const;

/** Everyone's slip for a month. The owner may name a branch; others always get their own. */
export const useSalaryMonth = (month: string | null, branch: string | undefined, enabled = true) =>
  useQuery({
    queryKey: [...SALARY_KEY, 'month', month, branch ?? null],
    queryFn: () =>
      apiRequest<SalaryMonthView>(
        'GET',
        `/api/salary/months/${month ?? ''}${branch === undefined ? '' : `?branch=${branch}`}`,
      ),
    enabled: enabled && month !== null,
    // A 403 won't fix itself in a second; the page shows Try again instead.
    retry: false,
  });

/** One person's balances, finalized months and ledger. */
export const useSalaryPerson = (id: string) =>
  useQuery({
    queryKey: [...SALARY_KEY, 'person', id],
    queryFn: () => apiRequest<SalaryPersonView>('GET', `/api/salary/people/${id}`),
    retry: false,
  });

export const addAdjustment = (id: string, input: SalaryAdjustmentInput) =>
  apiRequest<SalaryAdjustmentView>('POST', `/api/salary/people/${id}/adjustments`, input);

export const removeAdjustment = (adjustmentId: string) =>
  apiRequest<null>('POST', `/api/salary/adjustments/${adjustmentId}/remove`);

export const finalizeMonth = (id: string, month: string, input: FinalizeMonthInput) =>
  apiRequest<SalarySlip>('POST', `/api/salary/people/${id}/months/${month}/finalize`, input);

/** Money that changes hands: a salary paid, an advance given, or part of one paid back. */
export type MoneyKind = 'payments' | 'advances' | 'repayments';

export const saveMoney = (id: string, kind: MoneyKind, input: SalaryMoneyInput) =>
  apiRequest<SalaryEntryView>('POST', `/api/salary/people/${id}/${kind}`, input);

export const setRecovery = (id: string, input: RecoveryPlan) =>
  apiRequest<RecoveryPlan>('PUT', `/api/salary/people/${id}/recovery`, input);

export const writeOffAdvance = (id: string, input: AdvanceWriteOffInput) =>
  apiRequest<SalaryEntryView>('POST', `/api/salary/people/${id}/write-off`, input);

export const reverseEntry = (entryId: string, input: SalaryReversalInput) =>
  apiRequest<SalaryEntryView>('POST', `/api/salary/entries/${entryId}/reverse`, input);
