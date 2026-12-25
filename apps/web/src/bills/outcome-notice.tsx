import {
  formatPaise,
  type BillCancellationView,
  type CreditNoteView,
  type MoneyPaymentMode,
  type RefundMode,
} from '@business-software/shared';
import { useId, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { useHandBackWords } from './cancellation';

/**
 * What the cashier does now that a bill is cancelled or its goods are back: the money to hand
 * back, large. It gets the focus when the box closes, so a screen reader reads it out.
 */
function OutcomeNotice({
  ref,
  title,
  handBack,
  udhaarPaise,
  advance,
  children,
}: {
  ref: Ref<HTMLDivElement>;
  title: string;
  handBack: { mode: MoneyPaymentMode; amountPaise: number }[];
  udhaarPaise: number;
  /** What happened to the customer's advance, if anything did. */
  advance: string | null;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const handBackWords = useHandBackWords();
  return (
    <div
      ref={ref}
      role="status"
      tabIndex={-1}
      aria-labelledby={titleId}
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg bg-success-soft px-5 py-4 text-success tabular-nums"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <p id={titleId}>{title}</p>
        <p className="text-title font-semibold text-foreground">
          {handBack.length === 0
            ? t('bills.cancel.done.nothing')
            : t('bills.cancel.done.handBack', { amounts: handBackWords(handBack) })}
        </p>
        {udhaarPaise > 0 && (
          <p>{t('bills.cancel.done.udhaar', { amount: formatPaise(udhaarPaise) })}</p>
        )}
        {advance !== null && <p>{advance}</p>}
      </div>
      {children}
    </div>
  );
}

export function CancelledNotice({
  ref,
  number,
  cancellation: { handBack, udhaarPaise, advancePaise },
}: {
  ref: Ref<HTMLDivElement>;
  number: string;
  cancellation: BillCancellationView;
}) {
  const { t } = useTranslation();
  return (
    <OutcomeNotice
      ref={ref}
      title={t('bills.cancel.done.title', { number })}
      handBack={handBack}
      udhaarPaise={udhaarPaise}
      advance={
        advancePaise > 0
          ? t('bills.cancel.done.advance', { amount: formatPaise(advancePaise) })
          : null
      }
    />
  );
}

/** Only the answer's `refunds` count here: the balance may have moved since the box opened. */
export function ReturnedNotice({
  ref,
  note,
  children,
}: {
  ref: Ref<HTMLDivElement>;
  note: CreditNoteView;
  /** The Print buttons. */
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const given = (mode: RefundMode) =>
    note.refunds.reduce((sum, row) => sum + (row.mode === mode ? row.amountPaise : 0), 0);
  const advancePaise = given('advance');
  return (
    <OutcomeNotice
      ref={ref}
      title={t('bills.return.done.title', { bill: note.billNumber, number: note.number })}
      handBack={(['cash', 'upi', 'card'] as const)
        .map((mode) => ({ mode, amountPaise: given(mode) }))
        .filter((row) => row.amountPaise > 0)}
      udhaarPaise={given('udhaar')}
      advance={
        advancePaise > 0
          ? t('bills.return.done.advance', { amount: formatPaise(advancePaise) })
          : null
      }
    >
      {children}
    </OutcomeNotice>
  );
}
