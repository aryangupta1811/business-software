import {
  formatPaise,
  type BillCancellationView,
  type BillDetailView,
} from '@business-software/shared';
import type { UseQueryResult } from '@tanstack/react-query';
import { Ban } from 'lucide-react';
import { useId, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/ui/button';
import { Kbd } from '../components/ui/kbd';
import { useDateWords } from '../lib/dates';
import { useShortcut } from '../shortcuts/use-shortcut';
import { useHandBackWords } from './cancellation';

// Alt+C is Customers, and Chrome keeps Alt+D, Alt+E and Alt+F for its address bar and menu.
const CANCEL_KEYS = 'Alt+G';

/**
 * The last row of the picked bill's actions: Cancel bill, and beside it why it's off, or who
 * cancelled the bill. Without `billing.cancel` there is no button and no shortcut.
 */
export function CancelAction({
  detail,
  mayCancel,
  busy,
  onAsk,
}: {
  detail: UseQueryResult<BillDetailView>;
  mayCancel: boolean;
  /** Something else is going on with this bill (it's printing). */
  busy: boolean;
  onAsk: (bill: BillDetailView) => void;
}) {
  const { t } = useTranslation();
  const dates = useDateWords();
  const whyId = useId();
  const bill = detail.data;
  const cancellation = bill?.cancellation ?? null;
  if (!mayCancel && cancellation === null) return null;

  const why =
    bill?.cancelBlock === 'not_today'
      ? t('bills.cancel.blocked.not_today', { date: dates.day(bill.businessDate) })
      : bill?.cancelBlock === 'other_branch'
        ? t('bills.cancel.blocked.other_branch')
        : null;

  return (
    <div className="flex basis-full items-center gap-4 border-t border-border pt-3">
      {mayCancel && (
        <CancelButton
          describedBy={whyId}
          onClick={
            bill?.cancelBlock === null && !busy
              ? () => {
                  onAsk(bill);
                }
              : null
          }
        />
      )}
      <div id={whyId} className="min-w-0 flex-1 text-label wrap-anywhere text-muted">
        {cancellation !== null ? (
          <CancellationRecord cancellation={cancellation} />
        ) : bill === undefined && detail.isError ? (
          t('bills.cancel.blocked.unknown')
        ) : (
          why
        )}
      </div>
      {bill === undefined && detail.isError && (
        <Button variant="ghost" size="sm" onClick={() => void detail.refetch()}>
          {t('staff.retry')}
        </Button>
      )}
    </div>
  );
}

function CancelButton({
  describedBy,
  onClick,
}: {
  describedBy: string;
  /** Null while the bill can't be cancelled: the button and its key are off. */
  onClick: (() => void) | null;
}) {
  const { t } = useTranslation();
  useShortcut({
    keys: CANCEL_KEYS,
    description: 'shortcuts.billCancel',
    group: 'general',
    action: () => onClick?.(),
  });
  return (
    <Button
      variant="secondary"
      className="text-danger"
      disabled={onClick === null}
      aria-describedby={describedBy}
      aria-keyshortcuts={CANCEL_KEYS}
      onClick={() => onClick?.()}
    >
      <Ban aria-hidden="true" />
      {t('bills.cancel.button')}
      <Kbd aria-hidden="true">{CANCEL_KEYS}</Kbd>
    </Button>
  );
}

/** Who cancelled it, when and why, and the money it meant: also for whoever looks later. */
function CancellationRecord({ cancellation }: { cancellation: BillCancellationView }) {
  const { t } = useTranslation();
  const dates = useDateWords();
  const handBackWords = useHandBackWords();
  const { cancelledBy: name, reason, handBack } = cancellation;
  const date = dates.day(cancellation.businessDate);
  return (
    <>
      <p>
        {name === null
          ? t('bills.cancel.record.plain', { date, reason })
          : t('bills.cancel.record.by', { date, name, reason })}
      </p>
      {handBack.length > 0 && (
        <p className="tabular-nums">
          {t('bills.cancel.record.refund', { amounts: handBackWords(handBack) })}
        </p>
      )}
    </>
  );
}

/**
 * What the cashier does now that the bill is cancelled: the money to hand back, large. It gets
 * the focus when the box closes, so a screen reader reads it out.
 */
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
  const titleId = useId();
  const handBackWords = useHandBackWords();
  return (
    <div
      ref={ref}
      role="status"
      tabIndex={-1}
      aria-labelledby={titleId}
      className="flex flex-col gap-1 rounded-lg bg-success-soft px-5 py-4 text-success tabular-nums"
    >
      <p id={titleId}>{t('bills.cancel.done.title', { number })}</p>
      <p className="text-title font-semibold text-foreground">
        {handBack.length === 0
          ? t('bills.cancel.done.nothing')
          : t('bills.cancel.done.handBack', { amounts: handBackWords(handBack) })}
      </p>
      {udhaarPaise > 0 && (
        <p>{t('bills.cancel.done.udhaar', { amount: formatPaise(udhaarPaise) })}</p>
      )}
      {advancePaise > 0 && (
        <p>{t('bills.cancel.done.advance', { amount: formatPaise(advancePaise) })}</p>
      )}
    </div>
  );
}
