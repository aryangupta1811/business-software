import {
  BUILT_IN_UNITS,
  formatPaise,
  type BuiltInUnit,
  type Paise,
  type PurchaseView,
} from '@business-software/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, Ban } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { useSession } from '../api/session';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { itemKeys } from '../items/api';
import { gstRateText, unitName } from '../items/labels';
import { quantityText, stockText } from '../items/stock-form';
import { useDateWords } from '../lib/dates';
import { cn } from '../lib/cn';
import { LoadGate } from '../staff/load-gate';
import { purchaseKeys, usePurchase } from './api';
import { CancelDialog } from './cancel-dialog';
import { useStateName } from './state-name';

const isBuiltIn = (unit: string): unit is BuiltInUnit =>
  (BUILT_IN_UNITS as readonly string[]).includes(unit);

/** One supplier bill as it was entered, and Cancel purchase (`04` #11). */
export function PurchasePage({ id }: { id: string }) {
  const { t } = useTranslation();
  const purchase = usePurchase(id);
  if (purchase.error instanceof ApiError && purchase.error.status === 404) {
    return (
      <Card className="flex max-w-xl flex-col items-start gap-3 p-6">
        <h2 className="text-section font-semibold">{t('purchases.page.notFound.title')}</h2>
        <p className="text-muted">{t('purchases.page.notFound.body')}</p>
        <BackLink />
      </Card>
    );
  }
  return (
    <LoadGate queries={[purchase]}>
      {() => purchase.data && <Purchase purchase={purchase.data} />}
    </LoadGate>
  );
}

function BackLink() {
  const { t } = useTranslation();
  return (
    <Link
      to="/purchases"
      className="inline-flex items-center gap-1.5 self-start text-accent underline-offset-4 hover:underline"
    >
      <ArrowLeft aria-hidden="true" className="size-4" />
      {t('purchases.back')}
    </Link>
  );
}

function Purchase({ purchase }: { purchase: PurchaseView }) {
  const { t } = useTranslation();
  const dates = useDateWords();
  const stateName = useStateName();
  const queryClient = useQueryClient();
  const session = useSession().data;
  const mayCancel = session?.state === 'active' && session.permissions.includes('purchases.cancel');
  const [cancelling, setCancelling] = useState(false);
  const [requestKey] = useState(() => crypto.randomUUID());
  /** Just cancelled here: the result takes the focus the dialog had. */
  const [justCancelled, setJustCancelled] = useState(false);
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (justCancelled) result.current?.focus();
  }, [justCancelled]);
  const { cancellation, cancelBlock } = purchase;

  return (
    <div className="flex max-w-5xl flex-col gap-5">
      <BackLink />
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-3 text-title font-semibold">
            {purchase.supplierName}
            {purchase.cancelled && <Badge tone="danger">{t('purchases.cancelled')}</Badge>}
          </h2>
          <p className="text-muted">
            {t('purchases.list.bill', { number: purchase.billNumber })}
            {` · ${dates.day(purchase.billDate)}`}
          </p>
        </div>
        {mayCancel &&
          !purchase.cancelled &&
          (cancelBlock === 'other_branch' ? (
            <p className="max-w-64 text-right text-label text-muted">
              {t('purchases.cancel.problems.other_branch')}
            </p>
          ) : (
            <Button
              variant="secondary"
              onClick={() => {
                setCancelling(true);
              }}
            >
              <Ban aria-hidden="true" />
              {t('purchases.cancel.button')}
            </Button>
          ))}
      </div>

      <div ref={result} role="status" tabIndex={-1} className="rounded-lg focus:outline-none">
        {cancellation !== null && (
          <div className="flex flex-col gap-3 rounded-lg border border-border bg-surface-muted px-4 py-3">
            <p>
              <span className="font-medium">
                {t(
                  cancellation.cancelledBy === null
                    ? 'purchases.cancel.done'
                    : 'purchases.cancel.doneBy',
                  {
                    date: dates.day(cancellation.businessDate),
                    name: cancellation.cancelledBy,
                  },
                )}
              </span>{' '}
              {t('purchases.cancel.because', { reason: cancellation.reason })}
            </p>
            {cancellation.belowZero.length > 0 && (
              <div className="rounded-lg bg-warning-soft px-3 py-2">
                <p className="font-medium text-warning">{t('purchases.cancel.belowZero')}</p>
                <ul className="mt-1 flex flex-col gap-0.5">
                  {cancellation.belowZero.map((row, index) => (
                    // Two items may share a name, and the list never changes.
                    <li key={index} className="flex justify-between gap-4">
                      <span className="min-w-0 truncate">{row.itemName}</span>
                      <span className="tabular-nums">
                        {stockText(t, row.balanceThousandths, row.unit)}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="mt-1 text-label">{t('purchases.cancel.belowZeroHint')}</p>
              </div>
            )}
          </div>
        )}
      </div>

      <Card className="grid grid-cols-3 gap-x-6 gap-y-4 px-5 py-4">
        <Fact label={t('purchases.fields.gstin')}>
          {purchase.supplierGstin ?? t('suppliers.noGstin')}
          <Small>{stateName(purchase.supplierStateCode)}</Small>
        </Fact>
        <Fact label={t('purchases.page.stockIn')}>
          {dates.day(purchase.businessDate)}
          <Small>
            {purchase.enteredBy === null
              ? purchase.branchCode
              : t('purchases.page.enteredBy', {
                  name: purchase.enteredBy,
                  branch: purchase.branchCode,
                })}
          </Small>
        </Fact>
        <Fact label={t('purchases.fields.prices')}>
          {t(
            purchase.tax === 'none'
              ? 'purchases.prices.none'
              : purchase.pricesIncludeTax
                ? 'purchases.prices.with'
                : 'purchases.prices.before',
          )}
        </Fact>
      </Card>

      <Card className="overflow-x-auto">
        <table className="w-full text-left tabular-nums">
          <caption className="sr-only">{t('purchases.entry.lines')}</caption>
          <thead className="border-b border-border text-label text-muted">
            <tr>
              <Head>{t('purchases.page.item')}</Head>
              <Head right>{t('purchases.entry.columns.quantity')}</Head>
              <Head right>{t('purchases.entry.columns.free')}</Head>
              <Head right>{t('purchases.entry.columns.cost')}</Head>
              <Head right>{t('purchases.entry.columns.discount')}</Head>
              <Head right>{t('purchases.entry.columns.rate')}</Head>
              <Head right>{t('purchases.entry.columns.amount')}</Head>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {purchase.lines.map((line) => (
              <tr key={line.lineNo} className="align-top">
                <td className="px-3 py-2.5 first:pl-5">
                  <span className="font-medium">{line.itemName}</span>
                  <Small>
                    {t('purchases.page.costEach', {
                      amount: formatPaise(line.costPerStockUnitPaise),
                    })}
                  </Small>
                </td>
                <Cell>
                  {quantityText(line.quantityThousandths)}{' '}
                  {isBuiltIn(line.unit) ? unitName(t, line.unit) : line.unit}
                </Cell>
                <Cell>{line.freeThousandths === 0 ? '—' : quantityText(line.freeThousandths)}</Cell>
                <Cell>{formatPaise(line.unitCostPaise)}</Cell>
                <Cell>{line.discountPaise === 0 ? '—' : formatPaise(line.discountPaise)}</Cell>
                <Cell>{purchase.tax === 'none' ? '—' : gstRateText(line.rateBasisPoints)}</Cell>
                <Cell strong>{formatPaise(line.totalPaise)}</Cell>
              </tr>
            ))}
            {purchase.otherCharges !== null && (
              <tr>
                <td colSpan={5} className="py-2.5 pr-3 pl-5">
                  {t('purchases.entry.charges.title')}
                </td>
                <Cell>
                  {purchase.tax === 'none'
                    ? '—'
                    : gstRateText(purchase.otherCharges.rateBasisPoints)}
                </Cell>
                <Cell strong>{formatPaise(purchase.otherCharges.totalPaise)}</Cell>
              </tr>
            )}
          </tbody>
        </table>
      </Card>

      <div className="grid grid-cols-2 items-start gap-5">
        <Card className="px-5 py-4">
          <h3 className="mb-3 font-semibold">{t('purchases.page.payment')}</h3>
          {purchase.payments.length === 0 && (
            <p className="mb-1.5 text-muted">{t('purchases.page.nothingPaid')}</p>
          )}
          <dl className="flex flex-col gap-1.5">
            {purchase.payments.map((payment) => (
              <Amount
                key={payment.mode}
                label={t(`purchases.modes.${payment.mode}`)}
                note={payment.reference}
                paise={payment.amountPaise}
              />
            ))}
            <Amount
              label={t('purchases.entry.credit.title')}
              note={
                purchase.dueDate === null || purchase.cancelled
                  ? null
                  : t('purchases.due', { date: dates.day(purchase.dueDate) })
              }
              paise={purchase.unpaidPaise}
              total
            />
          </dl>
        </Card>
        <Card className="px-5 py-4">
          <h3 className="mb-3 font-semibold">{t('purchases.page.totals')}</h3>
          <dl className="flex flex-col gap-1.5">
            <Amount label={t('purchases.totals.taxable')} paise={purchase.taxablePaise} />
            {purchase.tax === 'cgst-sgst' && (
              <>
                <Amount label="CGST" paise={purchase.cgstPaise} />
                <Amount label="SGST" paise={purchase.sgstPaise} />
              </>
            )}
            {purchase.tax === 'igst' && <Amount label="IGST" paise={purchase.igstPaise} />}
            {purchase.roundOffPaise !== 0 && (
              <Amount label={t('purchases.totals.roundOff')} paise={purchase.roundOffPaise} />
            )}
            <Amount label={t('purchases.fields.billTotal')} paise={purchase.billTotalPaise} total />
          </dl>
        </Card>
      </div>

      <CancelDialog
        open={cancelling}
        purchase={purchase}
        requestKey={requestKey}
        onCancelled={(cancelled) => {
          queryClient.setQueryData(purchaseKeys.one(cancelled.id), cancelled);
          void queryClient.invalidateQueries({ queryKey: [...purchaseKeys.all, 'list'] });
          void queryClient.invalidateQueries({ queryKey: itemKeys.all });
          setCancelling(false);
          setJustCancelled(true);
        }}
        onClose={() => {
          setCancelling(false);
        }}
      />
    </div>
  );
}

const Small = ({ children }: { children: ReactNode }) => (
  <span className="block text-label font-normal text-muted">{children}</span>
);

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-label text-muted">{label}</p>
      <div className="font-medium tabular-nums">{children}</div>
    </div>
  );
}

function Head({ right = false, children }: { right?: boolean; children: ReactNode }) {
  return (
    <th
      scope="col"
      className={cn('px-3 py-3 font-medium first:pl-5 last:pr-5', right && 'text-right')}
    >
      {children}
    </th>
  );
}

function Cell({ strong = false, children }: { strong?: boolean; children: ReactNode }) {
  return (
    <td
      className={cn('px-3 py-2.5 text-right whitespace-nowrap last:pr-5', strong && 'font-medium')}
    >
      {children}
    </td>
  );
}

function Amount({
  label,
  note = null,
  paise,
  total = false,
}: {
  label: string;
  note?: string | null;
  paise: Paise;
  total?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex items-baseline justify-between gap-4',
        total && 'mt-1 border-t border-border pt-2 font-semibold',
      )}
    >
      <dt className="min-w-0">
        {label}
        {note !== null && <Small>{note}</Small>}
      </dt>
      <dd className="tabular-nums">{formatPaise(paise)}</dd>
    </div>
  );
}
