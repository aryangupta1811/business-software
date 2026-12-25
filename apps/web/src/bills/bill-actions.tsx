import {
  creditNoteDeadline,
  type BillCancellationView,
  type BillDetailView,
  type BillListItem,
  type CreditNoteBlock,
} from '@business-software/shared';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ParseKeys } from 'i18next';
import { Ban, Undo2 } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/ui/button';
import { Kbd } from '../components/ui/kbd';
import { useDateWords } from '../lib/dates';
import { useShortcut } from '../shortcuts/use-shortcut';
import { useHandBackWords } from './cancellation';

// Alt+C is Customers, and Chrome keeps Alt+D, Alt+E and Alt+F for its address bar and menu.
const CANCEL_KEYS = 'Alt+G';
const RETURN_KEYS = 'Alt+R';

/**
 * The last row of the picked bill's actions: Return items and Cancel bill, and with them why one
 * is off, or who cancelled the bill. A button and its key are there only for a login that may.
 */
export function BillActions({
  row,
  detail,
  returnBlock,
  mayReturn,
  mayCancel,
  busy,
  saving,
  onReturn,
  onCancel,
}: {
  row: BillListItem;
  detail: UseQueryResult<BillDetailView>;
  returnBlock: CreditNoteBlock | null;
  mayReturn: boolean;
  mayCancel: boolean;
  /** Something else is going on with this bill (it's printing). */
  busy: boolean;
  /** A return is still on its way to the server, though its box was closed. */
  saving: boolean;
  onReturn: () => void;
  onCancel: (bill: BillDetailView) => void;
}) {
  const { t } = useTranslation();
  const dates = useDateWords();
  const whyId = useId();
  const bill = detail.data;
  const cancellation = bill?.cancellation ?? null;
  const unknown = mayCancel && bill === undefined && detail.isError;

  const why: string[] = [];
  if (mayReturn && saving) why.push(t('bills.return.blocked.saving'));
  if (mayReturn && returnBlock !== null && returnBlock !== 'cancelled') {
    why.push(
      t(`bills.return.blocked.${returnBlock}`, {
        date: dates.day(creditNoteDeadline(row.businessDate)),
      }),
    );
  }
  // One sentence is enough where both are off for the same reason.
  const saidAlready =
    mayReturn && (returnBlock === 'other_branch' || returnBlock === 'all_returned');
  const cancelBlock = mayCancel && !saidAlready ? (bill?.cancelBlock ?? null) : null;
  if (cancelBlock !== null && cancelBlock !== 'already_cancelled') {
    why.push(t(`bills.cancel.blocked.${cancelBlock}`, { date: dates.day(row.businessDate) }));
    if (mayReturn && returnBlock === null && cancelBlock !== 'other_branch') {
      why.push(t('bills.cancel.blocked.useReturn'));
    }
  }

  if (!mayReturn && !mayCancel && cancellation === null) return null;
  const describedBy =
    cancellation !== null || unknown || why.length > 0 ? { describedBy: whyId } : {};

  return (
    <div className="flex basis-full flex-wrap items-center gap-x-4 gap-y-3 border-t border-border pt-3">
      {(mayReturn || mayCancel) && (
        <div className="flex flex-wrap gap-2">
          {mayReturn && (
            <ActionButton
              keys={RETURN_KEYS}
              shortcut="shortcuts.billReturn"
              {...describedBy}
              onClick={returnBlock === null && !busy && !saving ? onReturn : null}
            >
              <Undo2 aria-hidden="true" />
              {t('bills.return.button')}
            </ActionButton>
          )}
          {mayCancel && (
            <ActionButton
              keys={CANCEL_KEYS}
              shortcut="shortcuts.billCancel"
              className="text-danger"
              {...describedBy}
              onClick={
                bill?.cancelBlock === null && !busy && !saving
                  ? () => {
                      onCancel(bill);
                    }
                  : null
              }
            >
              <Ban aria-hidden="true" />
              {t('bills.cancel.button')}
            </ActionButton>
          )}
        </div>
      )}
      {(cancellation !== null || unknown || why.length > 0) && (
        // Beside the buttons where there is room for a readable line, under them where not.
        <div className="flex min-w-0 grow basis-80 items-center gap-4">
          <div id={whyId} className="min-w-0 text-label wrap-anywhere text-muted">
            {cancellation !== null && <CancellationRecord cancellation={cancellation} />}
            {unknown && <p>{t('bills.cancel.blocked.unknown')}</p>}
            {why.map((sentence) => (
              <p key={sentence}>{sentence}</p>
            ))}
          </div>
          {unknown && (
            <Button variant="ghost" size="sm" onClick={() => void detail.refetch()}>
              {t('staff.retry')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function ActionButton({
  keys,
  shortcut,
  describedBy,
  className,
  onClick,
  children,
}: {
  keys: string;
  shortcut: ParseKeys;
  describedBy?: string;
  className?: string;
  /** Null while it can't be done: the button and its key are off. */
  onClick: (() => void) | null;
  children: ReactNode;
}) {
  useShortcut({ keys, description: shortcut, group: 'general', action: () => onClick?.() });
  return (
    <Button
      variant="secondary"
      className={className}
      disabled={onClick === null}
      aria-describedby={describedBy}
      aria-keyshortcuts={keys}
      onClick={() => onClick?.()}
    >
      {children}
      <Kbd aria-hidden="true">{keys}</Kbd>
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
