import {
  cancelBillSchema,
  formatPaise,
  type BillCancellationView,
  type BillDetailView,
} from '@business-software/shared';
import { Banknote, HandCoins, NotebookPen, PackageCheck, TriangleAlert } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { Field } from '../components/ui/field';
import { Input } from '../components/ui/input';
import { useFieldError } from '../lib/field-error';
import { cancelBill, cancelEffects, useHandBackWords } from './cancellation';

/** The bill the box was opened for. It stays this one even if the list behind it changes. */
export interface BillToCancel {
  bill: BillDetailView;
  customerName: string | null;
}

/** Answers that another try can't change: the box then offers only Close. */
const FINAL = [
  'already_cancelled',
  'has_credit_notes',
  'not_today',
  'other_branch',
  'forbidden',
  'not_found',
] as const;
type Failure = (typeof FINAL)[number] | 'key_reused' | 'network' | 'failed';

function failureOf(error: unknown): Failure {
  if (!(error instanceof ApiError)) return 'failed';
  if (error.code === 'key_reused' || error.code === 'network') return error.code;
  return FINAL.find((code) => code === error.code) ?? 'failed';
}

/**
 * Asks before a bill is cancelled (design section 8): what will happen, then a reason, then the
 * red button. Nothing here can be undone, so Enter in the reason box does nothing: a barcode
 * scanner types a code and Enter, and would otherwise cancel the bill.
 */
export function CancelBillDialog({
  asked,
  onDone,
  onFailed,
  onClose,
}: {
  /** The box is open while this is set. */
  asked: BillToCancel | null;
  onDone: (view: BillCancellationView) => void;
  /** `unknown` when no answer came: the bill may be cancelled or not. */
  onFailed: (outcome: 'refused' | 'unknown') => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={asked !== null}
      title={t('bills.cancel.title', { number: asked?.bill.number ?? '' })}
      onClose={onClose}
    >
      {asked !== null && (
        <CancelForm asked={asked} onDone={onDone} onFailed={onFailed} onClose={onClose} />
      )}
    </Dialog>
  );
}

function CancelForm({
  asked: { bill, customerName },
  onDone,
  onFailed,
  onClose,
}: {
  asked: BillToCancel;
  onDone: (view: BillCancellationView) => void;
  onFailed: (outcome: 'refused' | 'unknown') => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const fieldError = useFieldError();
  const handBackWords = useHandBackWords();
  const effectsId = useId();
  const reasonBox = useRef<HTMLInputElement>(null);
  const sending = useRef(false);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string>();
  // One key for this opening of the box, so a try after a lost answer can't cancel twice.
  const [requestKey, setRequestKey] = useState(() => crypto.randomUUID());
  const [failure, setFailure] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
  const effects = cancelEffects(bill.payments);
  const final = FINAL.some((code) => code === failure);

  const refuseReason = (code: string) => {
    setReasonError(code);
    reasonBox.current?.focus();
  };

  async function send() {
    if (sending.current) return;
    const checked = cancelBillSchema.shape.reason.safeParse(reason);
    if (!checked.success) {
      refuseReason(checked.error.issues[0]?.message ?? 'invalid');
      return;
    }
    sending.current = true;
    setBusy(true);
    setFailure(null);
    try {
      onDone(await cancelBill(bill.id, { requestKey, reason: checked.data }));
    } catch (error) {
      if (error instanceof ApiError && error.fields.reason !== undefined) {
        refuseReason(error.fields.reason);
        return;
      }
      const found = failureOf(error);
      if (found === 'key_reused') setRequestKey(crypto.randomUUID());
      setFailure(found);
      onFailed(found === 'network' ? 'unknown' : 'refused');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <div className="flex flex-col gap-4">
        <p className="flex flex-wrap justify-between gap-x-4 text-muted">
          <span className="min-w-0 wrap-anywhere">{customerName ?? t('bills.walkIn')}</span>
          <span className="font-medium text-foreground tabular-nums">
            {t('billing.save.total', { amount: formatPaise(bill.grandTotalPaise) })}
          </span>
        </p>

        <div id={effectsId} className="flex flex-col gap-3">
          <div className="rounded-lg bg-surface-muted px-4 py-3">
            <h3 className="mb-2 text-label font-medium text-muted">{t('bills.cancel.effects')}</h3>
            <ul className="flex flex-col gap-2 tabular-nums">
              <Effect icon={<Banknote />} strong>
                {effects.handBack.length === 0
                  ? t('bills.cancel.nothingToHandBack')
                  : t('bills.cancel.handBack', { amounts: handBackWords(effects.handBack) })}
              </Effect>
              {effects.udhaarPaise > 0 && (
                <Effect icon={<NotebookPen />}>
                  {t('bills.cancel.udhaar', { amount: formatPaise(effects.udhaarPaise) })}
                </Effect>
              )}
              {effects.advancePaise > 0 && (
                <Effect icon={<HandCoins />}>
                  {t('bills.cancel.advance', { amount: formatPaise(effects.advancePaise) })}
                </Effect>
              )}
              <Effect icon={<PackageCheck />}>{t('bills.cancel.stock')}</Effect>
            </ul>
          </div>
          <p className="flex gap-2.5 rounded-lg bg-warning-soft px-4 py-3 text-warning">
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {t('bills.cancel.final')}
          </p>
        </div>

        <Field
          label={t('bills.cancel.reason')}
          hint={t('bills.cancel.reasonHint')}
          error={fieldError('reason', reasonError)}
        >
          {(props) => (
            <Input
              {...props}
              // The first thing a screen reader reads here includes what will happen.
              aria-describedby={[effectsId, props['aria-describedby']].filter(Boolean).join(' ')}
              // The box's first field, so `showModal()` puts the focus here.
              ref={reasonBox}
              autoComplete="off"
              maxLength={200}
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
                setReasonError(undefined);
              }}
            />
          )}
        </Field>

        {failure !== null && (
          <p role="alert" className="rounded-lg bg-danger-soft px-4 py-3 text-danger">
            {t(`bills.cancel.errors.${failure}`)}
          </p>
        )}
      </div>

      <div className="mt-6 flex flex-wrap justify-end gap-3">
        {final ? (
          // eslint-disable-next-line jsx-a11y/no-autofocus -- it replaces the button that had the focus
          <Button key="close" variant="secondary" autoFocus onClick={onClose}>
            {t('bills.cancel.close')}
          </Button>
        ) : (
          <>
            <Button key="keep" variant="secondary" disabled={busy} onClick={onClose}>
              {t('bills.cancel.keep')}
            </Button>
            {/* Not `disabled` while it sends: that would drop the focus, and Enter must retry. */}
            <Button
              key="confirm"
              variant="danger"
              aria-disabled={busy || undefined}
              className="aria-disabled:opacity-50"
              onClick={() => void send()}
            >
              {t(busy ? 'bills.cancel.busy' : 'bills.cancel.confirm')}
            </Button>
          </>
        )}
      </div>
    </form>
  );
}

function Effect({
  icon,
  strong = false,
  children,
}: {
  icon: ReactNode;
  strong?: boolean;
  children: ReactNode;
}) {
  return (
    <li className="flex gap-2.5">
      <span aria-hidden="true" className="mt-0.5 shrink-0 text-muted [&_svg]:size-4">
        {icon}
      </span>
      <span className={strong ? 'font-semibold' : undefined}>{children}</span>
    </li>
  );
}
