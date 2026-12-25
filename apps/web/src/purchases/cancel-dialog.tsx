import {
  cancelPurchaseSchema,
  fieldErrors,
  formatPaise,
  type PurchaseView,
} from '@business-software/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type KeyboardEvent, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { Field } from '../components/ui/field';
import { Input } from '../components/ui/input';
import { ScanBuffer } from '../items/scan';
import { sendStockChange } from '../items/stock-form';
import { useFieldError } from '../lib/field-error';
import { cancelPurchase, purchaseKeys } from './api';

const PROBLEMS = [
  'already_cancelled',
  'other_branch',
  'key_reused',
  'busy',
  'network',
  'forbidden',
  'not_found',
] as const;
type Problem = (typeof PROBLEMS)[number] | 'failed';
const isProblem = (code: string): code is (typeof PROBLEMS)[number] =>
  (PROBLEMS as readonly string[]).includes(code);

/**
 * Cancels a purchase (`04` #11): says what will happen, and needs a reason. A scan while it is
 * open types nothing and presses nothing: an item scanned by habit must not cancel a bill.
 */
export function CancelDialog({
  open,
  purchase,
  requestKey,
  onCancelled,
  onClose,
}: {
  open: boolean;
  purchase: PurchaseView;
  /** Kept by the page, so trying again after a lost answer is the same request. */
  requestKey: string;
  onCancelled: (purchase: PurchaseView) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} wide title={t('purchases.cancel.title')} onClose={onClose}>
      <CancelForm
        purchase={purchase}
        requestKey={requestKey}
        onCancelled={onCancelled}
        onClose={onClose}
      />
    </Dialog>
  );
}

function CancelForm({
  purchase,
  requestKey,
  onCancelled,
  onClose,
}: Omit<Parameters<typeof CancelDialog>[0], 'open'>) {
  const { t } = useTranslation();
  const errorText = useFieldError();
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string>();
  const [problem, setProblem] = useState<Problem | { belowZero: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [scan] = useState(() => new ScanBuffer());
  /** The reason before the keys that may turn out to be a scan. */
  const before = useRef('');

  const guard = (event: KeyboardEvent<HTMLElement>) => {
    if (!scan.inBurst(event.timeStamp)) before.current = reason;
    if (scan.key(event.key, event.timeStamp) === null) return;
    event.preventDefault();
    setReason(before.current);
  };

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const parsed = cancelPurchaseSchema.safeParse({ requestKey, reason });
    if (!parsed.success) {
      setError(fieldErrors(parsed.error).reason ?? 'invalid');
      input.current?.focus();
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      onCancelled(await sendStockChange(() => cancelPurchase(purchase.id, parsed.data)));
    } catch (caught) {
      const failure = caught instanceof ApiError ? caught : null;
      if (failure?.code === 'below_zero') {
        const line = purchase.lines.find((row) => row.itemId === failure.detail.itemId);
        setProblem({ belowZero: line?.itemName ?? t('purchases.cancel.anItem') });
      } else {
        setProblem(failure !== null && isProblem(failure.code) ? failure.code : 'failed');
        // Someone else got there first: the page behind shows it as it is now.
        if (failure?.code === 'already_cancelled') {
          void queryClient.invalidateQueries({ queryKey: purchaseKeys.all });
        }
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form noValidate onSubmit={(event) => void submit(event)}>
      <p className="font-medium">
        {t('purchases.cancel.which', {
          supplier: purchase.supplierName,
          number: purchase.billNumber,
          amount: formatPaise(purchase.billTotalPaise),
        })}
      </p>
      <ul className="mt-3 mb-5 flex list-disc flex-col gap-1.5 pl-5 text-muted">
        <li>{t('purchases.cancel.stock')}</li>
        <li>{t('purchases.cancel.cost')}</li>
        <li>{t('purchases.cancel.profit')}</li>
        <li>{t('purchases.cancel.kept')}</li>
      </ul>
      <Field
        label={t('purchases.cancel.reason')}
        hint={t('purchases.cancel.reasonHint')}
        error={errorText('reason', error)}
      >
        {(props) => (
          <Input
            {...props}
            ref={input}
            autoComplete="off"
            maxLength={200}
            value={reason}
            onKeyDown={guard}
            onChange={(event) => {
              setReason(event.target.value);
              setError(undefined);
            }}
          />
        )}
      </Field>
      {problem !== null && (
        <p role="alert" className="mt-4 rounded-lg bg-danger-soft px-4 py-3 text-danger">
          {typeof problem === 'object'
            ? t('purchases.cancel.problems.below_zero', { name: problem.belowZero })
            : t(`purchases.cancel.problems.${problem}`)}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-3">
        <Button variant="secondary" onClick={onClose}>
          {t('purchases.cancel.keep')}
        </Button>
        <Button type="submit" variant="danger" disabled={busy} onKeyDown={guard}>
          {t('purchases.cancel.confirm')}
        </Button>
      </div>
    </form>
  );
}
