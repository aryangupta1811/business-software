// The salary page's forms (P2.4 design section 8): money that changes hands, a bonus or deduction,
// finalizing, how an advance comes back, and the owner's two corrections. Enter saves in all of them
// but finalizing: that can't be undone, so its box opens on Cancel.
import {
  ADJUSTMENT_KINDS,
  MAX_SALARY_PAISE,
  parseRupees,
  SALARY_PAYMENT_MODES,
  type AdjustmentKind,
  type Paise,
  type RecoveryPlan,
  type SalaryPaymentMode,
  type SalarySlip,
} from '@business-software/shared';
import { useState, type ReactNode, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { OwnerPasswordDialog } from '../components/owner-password-dialog';
import { Button } from '../components/ui/button';
import { Dialog, DialogActions } from '../components/ui/dialog';
import { Field } from '../components/ui/field';
import { Input } from '../components/ui/input';
import { Select } from '../components/ui/select';
import { useFieldError } from '../lib/field-error';
import { formText } from '../lib/form-data';
import { rupeesText as rupeeBox } from '../lib/rupees';
import { rupeesText } from '../staff/record-form';
import {
  addAdjustment,
  finalizeMonth,
  reverseEntry,
  saveMoney,
  setRecovery,
  writeOffAdvance,
  type MoneyKind,
} from './api';
import { failureText } from './labels';
import { useRequestKey } from './request-key';

type AmountError = 'invalid' | 'too_small' | 'too_big';

function amountProblem(paise: Paise | null): AmountError | null {
  if (paise === null) return 'invalid';
  if (paise === 0) return 'too_small';
  return paise > MAX_SALARY_PAISE ? 'too_big' : null;
}

/** Sends one change at a time and keeps what went wrong in words. */
function useSend() {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const send = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await work();
    } catch (error) {
      setFailure(failureText(t, error));
    } finally {
      setBusy(false);
    }
  };
  return { busy, failure, send };
}

function Failure({ text }: { text: string | null }) {
  if (text === null) return null;
  return (
    <p role="alert" className="rounded-lg bg-danger-soft px-4 py-3 text-danger">
      {text}
    </p>
  );
}

function AmountField({
  value,
  problem,
  full,
  onChange,
}: {
  value: string;
  problem: AmountError | null;
  /** What the "Full amount" button fills in; none without it. */
  full?: Paise | undefined;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <Field
      label={t('salary.money.amount')}
      error={problem === null ? undefined : t(`salary.errors.amount.${problem}`)}
    >
      {(props) => (
        <div className="flex gap-2">
          <Input
            {...props}
            inputMode="decimal"
            autoComplete="off"
            value={value}
            className="text-right text-figure tabular-nums"
            onFocus={(event) => {
              event.currentTarget.select();
            }}
            onChange={(event) => {
              onChange(event.target.value);
            }}
          />
          {full !== undefined && (
            <Button
              variant="secondary"
              className="shrink-0"
              onClick={() => {
                onChange(rupeeBox(full));
              }}
            >
              {t('salary.money.all')}
            </Button>
          )}
        </div>
      )}
    </Field>
  );
}

interface Person {
  userId: string;
  name: string;
  advancePaise: Paise;
  duePaise: Paise;
}

/** Pay salary, give an advance, or record money paid back (`05` #20, #23): cash or UPI. */
export function MoneyDialog({
  kind,
  person,
  onSaved,
  onClose,
}: {
  /** Open while this is set. */
  kind: MoneyKind | null;
  person: Person;
  onSaved: (message: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={kind !== null}
      title={t(`salary.money.${kind ?? 'payments'}.title`, { name: person.name })}
      onClose={onClose}
    >
      {kind !== null && (
        <MoneyForm kind={kind} person={person} onSaved={onSaved} onClose={onClose} />
      )}
    </Dialog>
  );
}

function MoneyForm({
  kind,
  person,
  onSaved,
  onClose,
}: {
  kind: MoneyKind;
  person: Person;
  onSaved: (message: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { busy, failure, send } = useSend();
  const { keyFor } = useRequestKey();
  const full = kind === 'payments' ? person.duePaise : person.advancePaise;
  // Paying everything that is due is the usual case, so it is filled in.
  const [amount, setAmount] = useState(kind === 'payments' ? rupeeBox(full) : '');
  const [mode, setMode] = useState<SalaryPaymentMode>('cash');
  const [attempted, setAttempted] = useState(false);
  const amountPaise = parseRupees(amount);
  const problem = amountProblem(amountPaise);

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAttempted(true);
    if (amountPaise === null || problem !== null) return;
    void send(async () => {
      const details = { amountPaise, mode };
      await saveMoney(person.userId, kind, { ...details, requestKey: keyFor(details) });
      onSaved(t(`salary.money.${kind}.saved`, { amount: rupeesText(amountPaise) }));
    });
  };

  return (
    <form noValidate onSubmit={submit}>
      <div className="flex flex-col gap-4">
        <p className="text-muted">
          {kind === 'advances' && full === 0
            ? t('salary.money.advances.leadNone')
            : t(`salary.money.${kind}.lead`, { amount: rupeesText(full) })}
        </p>
        <AmountField
          value={amount}
          problem={attempted ? problem : null}
          full={kind === 'advances' ? undefined : full}
          onChange={setAmount}
        />
        <div role="group" aria-label={t('salary.money.mode')} className="flex flex-col gap-1.5">
          <span className="text-label font-medium">{t('salary.money.mode')}</span>
          <div className="grid grid-cols-2 gap-2">
            {SALARY_PAYMENT_MODES.map((one) => (
              <Button
                key={one}
                variant={mode === one ? 'primary' : 'secondary'}
                aria-pressed={mode === one}
                onClick={() => {
                  setMode(one);
                }}
              >
                {t(`billing.payment.modes.${one}`)}
              </Button>
            ))}
          </div>
        </div>
        <Failure text={failure} />
      </div>
      <DialogActions
        onClose={onClose}
        confirm={t(busy ? 'salary.money.saving' : `salary.money.${kind}.save`)}
        busy={busy}
      />
    </form>
  );
}

function ReasonField({ hint, error }: { hint: string; error: string | undefined }) {
  const { t } = useTranslation();
  return (
    <Field label={t('salary.adjust.reason')} hint={hint} error={error}>
      {(props) => <Input {...props} name="reason" autoComplete="off" maxLength={200} />}
    </Field>
  );
}

/** `05` #16: a bonus, deduction or fine on a month, always with its reason. */
export function AdjustmentDialog({
  open,
  userId,
  month,
  monthName,
  onSaved,
  onClose,
}: {
  open: boolean;
  userId: string;
  month: string;
  monthName: string;
  onSaved: (message: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} title={t('salary.adjust.title', { month: monthName })} onClose={onClose}>
      <AdjustmentForm userId={userId} month={month} onSaved={onSaved} onClose={onClose} />
    </Dialog>
  );
}

function AdjustmentForm({
  userId,
  month,
  onSaved,
  onClose,
}: {
  userId: string;
  month: string;
  onSaved: (message: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { busy, failure, send } = useSend();
  const { keyFor } = useRequestKey();
  const [kind, setKind] = useState<AdjustmentKind>('addition');
  const [amount, setAmount] = useState('');
  const [problems, setProblems] = useState<{ amount: AmountError | null; reason: boolean }>({
    amount: null,
    reason: false,
  });

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const reason = formText(new FormData(event.currentTarget), 'reason').trim();
    const amountPaise = parseRupees(amount);
    const found = { amount: amountProblem(amountPaise), reason: reason === '' };
    setProblems(found);
    if (amountPaise === null || found.amount !== null || found.reason) return;
    void send(async () => {
      const details = { month, kind, amountPaise, reason };
      await addAdjustment(userId, { ...details, requestKey: keyFor(details) });
      onSaved(t('salary.adjust.saved'));
    });
  };

  return (
    <form noValidate onSubmit={submit}>
      <div className="flex flex-col gap-4">
        <Field label={t('salary.adjust.kind')}>
          {(props) => (
            <Select
              {...props}
              value={kind}
              onChange={(event) => {
                setKind(event.target.value as AdjustmentKind);
              }}
            >
              {ADJUSTMENT_KINDS.map((one) => (
                <option key={one} value={one}>
                  {t(`salary.adjust.kinds.${one}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {kind === 'fine' && <p className="text-label text-muted">{t('salary.adjust.fineNote')}</p>}
        <AmountField value={amount} problem={problems.amount} onChange={setAmount} />
        <ReasonField
          hint={t('salary.adjust.reasonHint')}
          error={problems.reason ? t('errors.required') : undefined}
        />
        <Failure text={failure} />
      </div>
      <DialogActions onClose={onClose} confirm={t('salary.adjust.save')} busy={busy} />
    </form>
  );
}

/** `05` #19: says what finalizing does before it is done; it can't be undone. */
export function FinalizeDialog({
  open,
  person,
  slip,
  monthName,
  onSaved,
  onClose,
}: {
  open: boolean;
  person: Person;
  slip: SalarySlip;
  monthName: string;
  onSaved: (message: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      title={t('salary.finalize.title', { month: monthName, name: person.name })}
      onClose={onClose}
    >
      <FinalizeForm
        person={person}
        slip={slip}
        monthName={monthName}
        onSaved={onSaved}
        onClose={onClose}
      />
    </Dialog>
  );
}

function FinalizeForm({
  person,
  slip,
  monthName,
  onSaved,
  onClose,
}: {
  person: Person;
  slip: SalarySlip;
  monthName: string;
  onSaved: (message: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { busy, failure, send } = useSend();
  const { keyFor } = useRequestKey();
  // What was on the screen when the owner decided, even if the page behind refreshes.
  const [payablePaise] = useState(slip.payablePaise);
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    void send(async () => {
      const details = { payablePaise };
      await finalizeMonth(person.userId, slip.month, { ...details, requestKey: keyFor(details) });
      onSaved(t('salary.finalize.done', { month: monthName }));
    });
  };
  return (
    <form noValidate onSubmit={submit}>
      <div className="flex flex-col gap-3">
        <p className="text-section font-semibold">
          {t('salary.finalize.pay', { amount: rupeesText(payablePaise), name: person.name })}
        </p>
        {slip.recoveryPaise > 0 && (
          <p>{t('salary.finalize.recovery', { amount: rupeesText(slip.recoveryPaise) })}</p>
        )}
        <p className="text-muted">{t('salary.finalize.lock')}</p>
        <Failure text={failure} />
      </div>
      <DialogActions onClose={onClose} confirm={t('salary.finalize.confirm')} busy={busy} />
    </form>
  );
}

/** `05` #21: the amount a month (empty = all at once, 0 = paused) and the most a month may lose. */
export function RecoveryDialog({
  open,
  userId,
  plan,
  onSaved,
  onClose,
}: {
  open: boolean;
  userId: string;
  plan: RecoveryPlan;
  onSaved: (message: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} title={t('salary.plan.title')} onClose={onClose}>
      <RecoveryForm userId={userId} plan={plan} onSaved={onSaved} onClose={onClose} />
    </Dialog>
  );
}

function RecoveryForm({
  userId,
  plan,
  onSaved,
  onClose,
}: {
  userId: string;
  plan: RecoveryPlan;
  onSaved: (message: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { busy, failure, send } = useSend();
  const [amount, setAmount] = useState(
    plan.perMonthPaise === null ? '' : rupeeBox(plan.perMonthPaise),
  );
  const [cap, setCap] = useState(String(plan.capPercent));
  const [attempted, setAttempted] = useState(false);
  const typed = amount.trim() === '' ? null : parseRupees(amount);
  const amountError: AmountError | null =
    amount.trim() === ''
      ? null
      : typed === null
        ? 'invalid'
        : typed > MAX_SALARY_PAISE
          ? 'too_big'
          : null;
  const capPercent = /^\d{1,3}$/.test(cap.trim()) ? Number(cap) : 0;
  const capWrong = capPercent < 1 || capPercent > 100;

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAttempted(true);
    if (amountError !== null || capWrong) return;
    void send(async () => {
      await setRecovery(userId, { perMonthPaise: typed, capPercent });
      onSaved(t('salary.plan.saved'));
    });
  };

  return (
    <form noValidate onSubmit={submit}>
      <div className="flex flex-col gap-4">
        <p className="text-muted">{t('salary.plan.lead')}</p>
        <Field
          label={t('salary.plan.perMonthLabel')}
          hint={t('salary.plan.perMonthHint')}
          error={
            attempted && amountError !== null ? t(`salary.errors.amount.${amountError}`) : undefined
          }
        >
          {(props) => (
            <Input
              {...props}
              inputMode="decimal"
              autoComplete="off"
              className="tabular-nums"
              value={amount}
              onChange={(event) => {
                setAmount(event.target.value);
              }}
            />
          )}
        </Field>
        <Field
          label={t('salary.plan.cap')}
          hint={t('salary.plan.capHint')}
          error={attempted && capWrong ? t('salary.errors.percent') : undefined}
        >
          {(props) => (
            <Input
              {...props}
              inputMode="numeric"
              autoComplete="off"
              className="w-28 tabular-nums"
              value={cap}
              onChange={(event) => {
                setCap(event.target.value);
              }}
            />
          )}
        </Field>
        <Failure text={failure} />
      </div>
      <DialogActions onClose={onClose} confirm={t('salary.plan.save')} busy={busy} />
    </form>
  );
}

/** What the owner typed, or the fields to put right, before the password is sent anywhere. */
function requireReason(form: FormData): string {
  const reason = formText(form, 'reason').trim();
  if (reason === '') throw new ApiError(400, 'invalid_body', { reason: 'required' });
  return reason;
}

/** `05` #4: an advance that will never come back; the owner's password and a reason. */
export function WriteOffDialog({
  open,
  person,
  onSaved,
  onClose,
}: {
  open: boolean;
  person: Person;
  onSaved: (message: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const errorText = useFieldError();
  const { keyFor, forget } = useRequestKey();
  const submit = async (ownerPassword: string, form: FormData) => {
    const amountPaise = parseRupees(formText(form, 'amount'));
    const problem = amountProblem(amountPaise);
    if (amountPaise === null || problem !== null || amountPaise > person.advancePaise) {
      throw new ApiError(400, 'invalid_body', { amountPaise: problem ?? 'too_big' });
    }
    const details = { amountPaise, reason: requireReason(form) };
    await writeOffAdvance(person.userId, {
      ...details,
      requestKey: keyFor(details),
      ownerPassword,
    });
    forget();
    onSaved(t('salary.writeOff.saved', { amount: rupeesText(amountPaise) }));
  };
  return (
    <OwnerPasswordDialog
      open={open}
      title={t('salary.writeOff.title')}
      confirm={t('salary.writeOff.confirm')}
      failedText={(error) => failureText(t, error)}
      autoFocusOwner={false}
      onSubmit={submit}
      onClose={onClose}
    >
      {(errors) => (
        <>
          <p className="text-muted">{t('salary.writeOff.body')}</p>
          <Field
            label={t('salary.money.amount')}
            error={
              errors.amountPaise === undefined
                ? undefined
                : errors.amountPaise === 'too_big'
                  ? t('salary.errors.more_than_advance', {
                      amount: rupeesText(person.advancePaise),
                    })
                  : t(`salary.errors.amount.${errors.amountPaise as 'invalid' | 'too_small'}`)
            }
          >
            {(props) => (
              <Input
                {...props}
                name="amount"
                inputMode="decimal"
                autoComplete="off"
                className="tabular-nums"
                defaultValue={rupeeBox(person.advancePaise)}
              />
            )}
          </Field>
          <ReasonField
            hint={t('salary.writeOff.reasonHint')}
            error={errorText('reason', errors.reason)}
          />
        </>
      )}
    </OwnerPasswordDialog>
  );
}

/** A payment or an advance typed by mistake: the entry stays and an opposite one is added. */
export function ReverseDialog({
  entry,
  onSaved,
  onClose,
}: {
  /** The entry to take back, in words; open while this is set. */
  entry: { id: string; title: ReactNode } | null;
  onSaved: (message: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const errorText = useFieldError();
  const { keyFor, forget } = useRequestKey();
  const submit = async (ownerPassword: string, form: FormData) => {
    if (entry === null) return;
    const reason = requireReason(form);
    await reverseEntry(entry.id, {
      reason,
      requestKey: keyFor({ entryId: entry.id, reason }),
      ownerPassword,
    });
    forget();
    onSaved(t('salary.reverse.saved'));
  };
  return (
    <OwnerPasswordDialog
      open={entry !== null}
      title={t('salary.reverse.title')}
      confirm={t('salary.reverse.confirm')}
      failedText={(error) => failureText(t, error)}
      autoFocusOwner={false}
      onSubmit={submit}
      onClose={onClose}
    >
      {(errors) => (
        <>
          <p className="font-medium">{entry?.title}</p>
          <p className="text-muted">{t('salary.reverse.body')}</p>
          <ReasonField
            hint={t('salary.reverse.reasonHint')}
            error={errorText('reason', errors.reason)}
          />
        </>
      )}
    </OwnerPasswordDialog>
  );
}
