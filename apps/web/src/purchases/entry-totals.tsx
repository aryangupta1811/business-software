import {
  formatPaise,
  GST_RATES,
  PURCHASE_PAYMENT_MODES,
  type Paise,
  type PurchasePaymentMode,
} from '@business-software/shared';
import { CircleCheck, Plus, TriangleAlert, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Select } from '../components/ui/select';
import { gstRateText } from '../items/labels';
import { cn } from '../lib/cn';
import { useDateWords } from '../lib/dates';
import {
  settlement,
  withoutGst,
  type EntryErrors,
  type EntryPayment,
  type PricedEntry,
  type PurchaseEntry,
} from './entry';
import { errorId, useEntryErrorText, type Bind } from './fields';

type Change = (field: string, patch: Partial<PurchaseEntry>) => void;

/**
 * Under the lines: other charges, what it all comes to, and the total printed on the bill,
 * which has to agree within ₹1 (`04` #5, #6).
 */
export function EntryTotals({
  entry,
  priced,
  errors,
  bind,
  onChange,
}: {
  entry: PurchaseEntry;
  priced: PricedEntry;
  errors: EntryErrors;
  bind: Bind;
  onChange: Change;
}) {
  const { t } = useTranslation();
  const noGst = withoutGst(entry);
  const { total, check } = priced;
  const row = (label: string, paise: Paise) => (
    <div className="flex justify-between gap-4">
      <dt className="text-muted">{label}</dt>
      <dd className="tabular-nums">{formatPaise(paise)}</dd>
    </div>
  );
  const chargesErrors = ['chargesAmount', 'chargesRate'].filter(
    (field) => errors[field] !== undefined,
  );
  return (
    <div className="grid grid-cols-3 divide-x divide-border">
      <Block title={t('purchases.entry.charges.title')} hint={t('purchases.entry.charges.hint')}>
        <div className="flex gap-2">
          <Input
            {...bind('chargesAmount')}
            aria-label={t('purchases.entry.charges.title')}
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            value={entry.charges.amount}
            onChange={(event) => {
              onChange('chargesAmount', {
                charges: { ...entry.charges, amount: event.target.value },
              });
            }}
            className="min-w-0 flex-1 text-right tabular-nums"
          />
          {!noGst && (
            <Select
              {...bind('chargesRate')}
              aria-label={t('purchases.entry.charges.rate')}
              value={entry.charges.rate}
              onChange={(event) => {
                onChange('chargesRate', {
                  charges: { ...entry.charges, rate: event.target.value },
                });
              }}
              className="w-24 px-2 tabular-nums"
            >
              <option value="">{t('purchases.entry.chooseRate')}</option>
              {GST_RATES.map((rate) => (
                <option key={rate} value={String(rate)}>
                  {gstRateText(rate)}
                </option>
              ))}
            </Select>
          )}
        </div>
        {chargesErrors.map((field) => (
          <FieldProblem key={field} field={field} errors={errors} />
        ))}
      </Block>

      <Block title={t('purchases.entry.calculated')}>
        <output
          aria-label={t('purchases.entry.calculated')}
          className="text-figure font-semibold tabular-nums"
        >
          {formatPaise(total?.calculatedPaise ?? 0)}
        </output>
        {total !== null && (
          <dl className="flex flex-col gap-0.5 text-label">
            {row(t('purchases.totals.taxable'), total.taxablePaise)}
            {priced.tax !== 'none' &&
              (entry.supplier === null ? (
                // Whether it is CGST + SGST or IGST depends on where they are.
                row(t('purchases.totals.gst'), total.calculatedPaise - total.taxablePaise)
              ) : priced.tax === 'igst' ? (
                row('IGST', total.igstPaise)
              ) : (
                <>
                  {row('CGST', total.cgstPaise)}
                  {row('SGST', total.sgstPaise)}
                </>
              ))}
          </dl>
        )}
      </Block>

      <Block title={t('purchases.fields.billTotal')} hint={t('purchases.entry.billTotalHint')}>
        <Input
          {...bind('billTotal')}
          aria-label={t('purchases.fields.billTotal')}
          inputMode="decimal"
          autoComplete="off"
          value={entry.billTotal}
          onChange={(event) => {
            onChange('billTotal', { billTotal: event.target.value });
          }}
          className="h-12 text-right text-section font-semibold tabular-nums"
        />
        <p role="status" className="min-h-6 text-label font-medium">
          {check.kind === 'matches' && (
            <span className="inline-flex items-center gap-1.5 text-success">
              <CircleCheck aria-hidden="true" className="size-4" />
              {check.roundOffPaise === 0
                ? t('purchases.entry.check.matches')
                : t('purchases.entry.check.roundOff', {
                    amount: signed(check.roundOffPaise),
                  })}
            </span>
          )}
          {check.kind === 'off' && (
            <span className="inline-flex items-center gap-1.5 text-warning">
              <TriangleAlert aria-hidden="true" className="size-4" />
              {t(`purchases.entry.check.${check.roundOffPaise > 0 ? 'more' : 'less'}`, {
                amount: formatPaise(Math.abs(check.roundOffPaise)),
              })}
            </span>
          )}
        </p>
        <FieldProblem field="billTotal" errors={errors} />
      </Block>
    </div>
  );
}

const signed = (paise: Paise): string =>
  paise > 0 ? `+${formatPaise(paise)}` : formatPaise(paise);

function Block({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 px-4 py-4">
      <div>
        <h3 className="text-label font-medium">{title}</h3>
        {hint !== undefined && <p className="text-label text-muted">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

function FieldProblem({ field, errors }: { field: string; errors: EntryErrors }) {
  const text = useEntryErrorText()(field, errors[field]);
  return text === undefined ? null : (
    <p id={errorId(field)} className="text-label text-danger">
      {text}
    </p>
  );
}

/** Paid now, by up to four modes, and what stays on credit until when (`04` #8). */
export function EntryPayments({
  entry,
  errors,
  bind,
  onChange,
  onAdd,
  onRemove,
}: {
  entry: PurchaseEntry;
  errors: EntryErrors;
  bind: Bind;
  onChange: Change;
  onAdd: () => void;
  onRemove: (key: string) => void;
}) {
  const { t } = useTranslation();
  const dates = useDateWords();
  const { creditPaise, dueDate } = settlement(entry);
  const over = creditPaise !== null && creditPaise < 0;
  const set = (field: string, key: string, patch: Partial<EntryPayment>) => {
    onChange(field, {
      payments: entry.payments.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    });
  };
  return (
    <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-6 border-t border-border px-4 py-4">
      <div className="flex flex-col gap-2">
        <h3 className="text-label font-medium">{t('purchases.entry.paid.title')}</h3>
        {entry.payments.map((row, index) => {
          const at = (field: string) => `${row.key}.${field}`;
          const free = PURCHASE_PAYMENT_MODES.filter(
            (mode) => mode === row.mode || !entry.payments.some((other) => other.mode === mode),
          );
          const number = index + 1;
          return (
            <div key={row.key} className="flex flex-col gap-1">
              <div className="flex gap-2">
                <Input
                  {...bind(at('amount'))}
                  {...(errors.payments !== undefined && {
                    'data-invalid': true,
                    'aria-invalid': true,
                    'aria-describedby': errorId('payments'),
                  })}
                  aria-label={t('purchases.entry.paid.amount', { number })}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0"
                  value={row.amount}
                  onChange={(event) => {
                    set(at('amount'), row.key, { amount: event.target.value });
                  }}
                  className="w-28 text-right tabular-nums"
                />
                <Select
                  {...bind(at('mode'))}
                  aria-label={t('purchases.entry.paid.mode', { number })}
                  value={row.mode}
                  onChange={(event) => {
                    set(at('mode'), row.key, { mode: event.target.value as PurchasePaymentMode });
                  }}
                  className="w-32 px-2"
                >
                  {free.map((mode) => (
                    <option key={mode} value={mode}>
                      {t(`purchases.modes.${mode}`)}
                    </option>
                  ))}
                </Select>
                {row.mode !== 'cash' && (
                  <Input
                    {...bind(at('reference'))}
                    // A cheque's own barcode is a reference, not an item.
                    data-scan="own"
                    aria-label={t('purchases.entry.paid.reference', { number })}
                    placeholder={t('purchases.entry.paid.referenceHint')}
                    autoComplete="off"
                    maxLength={40}
                    value={row.reference}
                    onChange={(event) => {
                      set(at('reference'), row.key, { reference: event.target.value });
                    }}
                    className="min-w-0 flex-1"
                  />
                )}
                {entry.payments.length > 1 && (
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t('purchases.entry.paid.remove', { number })}
                    onClick={() => {
                      onRemove(row.key);
                    }}
                  >
                    <X aria-hidden="true" />
                  </Button>
                )}
              </div>
              {['amount', 'mode', 'reference'].map((field) => (
                <FieldProblem key={field} field={at(field)} errors={errors} />
              ))}
            </div>
          );
        })}
        <FieldProblem field="payments" errors={errors} />
        {entry.payments.length < PURCHASE_PAYMENT_MODES.length && (
          <Button variant="ghost" size="sm" className="self-start px-2 text-accent" onClick={onAdd}>
            <Plus aria-hidden="true" />
            {t('purchases.entry.paid.add')}
          </Button>
        )}
      </div>

      <div className="flex flex-col text-right">
        <span className="text-label font-medium">
          {t(over ? 'purchases.entry.credit.over' : 'purchases.entry.credit.title')}
        </span>
        <span
          className={cn(
            'text-title font-semibold tabular-nums',
            over && 'text-danger',
            creditPaise === null && 'text-muted',
          )}
        >
          {creditPaise === null ? '—' : formatPaise(Math.abs(creditPaise))}
        </span>
        <span className="min-h-5 text-label text-muted">
          {dueDate !== null
            ? t('purchases.due', { date: dates.day(dueDate) })
            : creditPaise === 0 && t('purchases.entry.credit.none')}
        </span>
      </div>
    </div>
  );
}
