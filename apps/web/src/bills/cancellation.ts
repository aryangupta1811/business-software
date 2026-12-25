// Cancelling a bill (P1.16; `02` #13, #35, #36; ADR 0051): the request, what it will do in
// numbers, the words for the money, and which pages must read again afterwards.
import {
  formatPaise,
  MONEY_PAYMENT_MODES,
  type BillCancellationView,
  type BillPaymentView,
  type CancelBillInput,
} from '@business-software/shared';
import type { QueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ALERTS_KEY } from '../alerts/api';
import { apiRequest } from '../api/client';
import { itemKeys } from '../items/api';
import { UDHAAR_KEY } from '../udhaar/api';
import { billKeys } from './use-bills';

export const cancelBill = (id: string, body: CancelBillInput) =>
  apiRequest<BillCancellationView>('POST', `/api/bills/${encodeURIComponent(id)}/cancel`, body);

export type CancelEffects = Pick<BillCancellationView, 'handBack' | 'udhaarPaise' | 'advancePaise'>;

/** What cancelling will do, from how the bill was paid. Afterwards the server's answer counts. */
export function cancelEffects(payments: readonly BillPaymentView[]): CancelEffects {
  const paidBy = (mode: BillPaymentView['mode']) =>
    payments.reduce((sum, row) => sum + (row.mode === mode ? row.amountPaise : 0), 0);
  return {
    handBack: MONEY_PAYMENT_MODES.map((mode) => ({ mode, amountPaise: paidBy(mode) })).filter(
      (row) => row.amountPaise > 0,
    ),
    udhaarPaise: paidBy('udhaar'),
    advancePaise: paidBy('advance'),
  };
}

/** "₹200.00 in cash and ₹100.00 by UPI", in the reader's language. */
export function useHandBackWords(): (rows: CancelEffects['handBack']) => string {
  const { t, i18n } = useTranslation();
  return (rows) =>
    new Intl.ListFormat(i18n.language === 'hi' ? 'hi-IN' : 'en-IN').format(
      rows.map(({ mode, amountPaise }) =>
        t(`bills.cancel.amounts.${mode}`, { amount: formatPaise(amountPaise) }),
      ),
    );
}

/**
 * After a cancellation or a return: bills, udhaar, customers, items with their stock, the
 * dashboard and the alerts read again.
 */
export function refreshAfterCorrection(queryClient: QueryClient): void {
  for (const queryKey of [
    billKeys.all,
    UDHAAR_KEY,
    ['customers'],
    itemKeys.all,
    ['dashboard'],
    ALERTS_KEY,
  ]) {
    void queryClient.invalidateQueries({ queryKey });
  }
}
