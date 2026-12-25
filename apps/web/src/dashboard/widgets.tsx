// The shop's widgets (P2.9; Module 08 #5-#11, #14, #15). Each is bounded by, and links
// to, the page behind it; a shop with nothing to show sees a sentence and a link, not zeros.
import {
  changeBasisPoints,
  type AttendanceWidget,
  type PaymentsWidget,
  type ProfitWidget,
  type RangeView,
  type SalaryWidget,
  type SalesWidget,
  type StockWidget,
  type TopItemsWidget,
  type UdhaarWidget,
} from '@business-software/shared';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '../components/ui/badge';
import { StockBadge } from '../items/stock';
import { stockText } from '../items/stock-form';
import { cn } from '../lib/cn';
import { useDateWords } from '../lib/dates';
import { rupees, trendOf } from './format';
import { PAGE_LINK, useKeepBranch } from './page-links';
import { Empty, Figure, Row, TrendBadge } from './parts';

/** The bills behind a figure: the Bills page on the same days. */
function BillsLink({ range }: { range: RangeView }) {
  const { t } = useTranslation();
  const keepBranch = useKeepBranch();
  return (
    <Link
      className={PAGE_LINK}
      to="/bills"
      onClick={keepBranch}
      search={{ from: range.from, to: range.to }}
    >
      {t('dashboard.sales.see')}
    </Link>
  );
}

// ---- Net sales (08 #5, #6) ----

export function SalesBody({ data }: { data: SalesWidget }) {
  const { t } = useTranslation();
  const dates = useDateWords();
  const { range } = data;
  const period =
    range.from === range.to
      ? dates.day(range.from)
      : t('dashboard.sales.period', { from: dates.day(range.from), to: dates.day(range.to) });
  // Goods can come back on a day with no bill yet: that figure is below zero, and must show.
  if (data.bills.current === 0 && data.inclusivePaise.current === 0) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-label text-muted">{period}</p>
        <Empty>
          {t(range.untilSameTime ? 'dashboard.sales.emptyToday' : 'dashboard.sales.emptyPeriod')}
        </Empty>
        <Link className={PAGE_LINK} to="/bill">
          {t('dashboard.sales.startBilling')}
        </Link>
      </div>
    );
  }
  const trend = trendOf(
    changeBasisPoints(data.inclusivePaise.current, data.inclusivePaise.previous),
  );
  return (
    <div className="flex flex-col gap-3">
      <p className="text-label text-muted">{period}</p>
      <Figure value={rupees(data.inclusivePaise.current)} caption={t('dashboard.sales.incl')} />
      <p className="text-muted">
        {t('dashboard.sales.exclLine', { amount: rupees(data.exclusivePaise.current) })}
        {' · '}
        {t('dashboard.sales.bills', { count: data.bills.current })}
        {data.returnedPaise > 0 &&
          ` · ${t('dashboard.sales.returned', { amount: rupees(data.returnedPaise) })}`}
      </p>
      <p className="flex flex-wrap items-center gap-2">
        <TrendBadge trend={trend} />
        <span className="text-muted">
          {t(range.untilSameTime ? 'dashboard.sales.beforeSameTime' : 'dashboard.sales.before', {
            amount: rupees(data.inclusivePaise.previous),
          })}
        </span>
      </p>
      <BillsLink range={range} />
    </div>
  );
}

// ---- Gross profit (08 #7, #8) ----

export function ProfitBody({ data }: { data: ProfitWidget }) {
  const { t } = useTranslation();
  const { current, previous } = data.profit;
  if (current.salesPaise === 0 && current.uncostedSalesPaise === 0) {
    return <Empty>{t('dashboard.profit.empty')}</Empty>;
  }
  const trend = trendOf(changeBasisPoints(current.profitPaise, previous.profitPaise));
  return (
    <div className="flex flex-col gap-3">
      <Figure value={rupees(current.profitPaise)} />
      <p className="text-muted">
        {t('dashboard.profit.basis', {
          sales: rupees(current.salesPaise),
          cost: rupees(current.costPaise),
        })}
      </p>
      <p className="flex flex-wrap items-center gap-2">
        <TrendBadge trend={trend} />
        <span className="text-muted">
          {t('dashboard.profit.before', { amount: rupees(previous.profitPaise) })}
        </span>
      </p>
      {current.uncostedSalesPaise > 0 && (
        <p className="rounded-lg bg-warning-soft px-3 py-2 text-warning">
          {t('dashboard.profit.uncosted', { amount: rupees(current.uncostedSalesPaise) })}
        </p>
      )}
      <p className="text-label text-muted">{t('dashboard.profit.note')}</p>
    </div>
  );
}

// ---- Payments by mode (08 #5) ----

export function PaymentsBody({ data }: { data: PaymentsWidget }) {
  const { t } = useTranslation();
  const modeName = (mode: string) => t(`billing.payment.modes.${mode as 'cash'}`);
  const refundName = (mode: string) => t(`dashboard.payments.refundModes.${mode as 'cash'}`);
  const list = (rows: PaymentsWidget['sales'], empty: string, name = modeName) =>
    rows.length === 0 ? (
      <Empty>{empty}</Empty>
    ) : (
      <dl className="divide-y divide-border">
        {rows.map((row) => (
          <Row key={row.mode} label={name(row.mode)} value={rupees(row.amountPaise)} />
        ))}
      </dl>
    );
  return (
    <div className="grid gap-6 sm:grid-cols-2">
      <section aria-label={t('dashboard.payments.sales')} className="flex flex-col gap-1">
        <h3 className="text-label font-medium text-muted">{t('dashboard.payments.sales')}</h3>
        {list(data.sales, t('dashboard.payments.noneSales'))}
      </section>
      {data.collections !== null && (
        <section aria-label={t('dashboard.payments.collections')} className="flex flex-col gap-1">
          <h3 className="text-label font-medium text-muted">
            {t('dashboard.payments.collections')}
          </h3>
          {list(data.collections, t('dashboard.payments.noneCollections'))}
        </section>
      )}
      {data.refunds.length > 0 && (
        <section
          aria-label={t('dashboard.payments.refunds')}
          className="flex flex-col gap-1 border-t border-border pt-4 sm:col-span-2"
        >
          <h3 className="text-label font-medium text-muted">{t('dashboard.payments.refunds')}</h3>
          {list(data.refunds, '', refundName)}
        </section>
      )}
      <div className="flex sm:col-span-2">
        <BillsLink range={data.range} />
      </div>
    </div>
  );
}

// ---- Udhaar (08 #5; `03` #13) ----

export function UdhaarBody({ data }: { data: UdhaarWidget }) {
  const { t } = useTranslation();
  if (data.customersOwing === 0 && data.collectedThisWeekPaise === 0) {
    return <Empty>{t('dashboard.udhaar.empty')}</Empty>;
  }
  return (
    <div className="flex flex-col gap-3">
      <Figure
        value={rupees(data.duePaise)}
        caption={`${t('dashboard.udhaar.owed')} · ${t('dashboard.udhaar.customers', { count: data.customersOwing })}`}
      />
      <p className={data.overduePaise > 0 ? 'font-medium text-danger' : 'text-muted'}>
        {data.overduePaise > 0
          ? t('dashboard.udhaar.overdue', {
              amount: rupees(data.overduePaise),
              count: data.customersOverdue,
            })
          : t('dashboard.udhaar.overdueNone')}
      </p>
      <dl>
        <Row label={t('dashboard.udhaar.collected')} value={rupees(data.collectedThisWeekPaise)} />
      </dl>
      {data.topDebtors.length > 0 && (
        <section aria-label={t('dashboard.udhaar.top')} className="flex flex-col gap-1">
          <h3 className="text-label font-medium text-muted">{t('dashboard.udhaar.top')}</h3>
          <ol className="divide-y divide-border">
            {data.topDebtors.slice(0, 3).map((debtor) => (
              <li
                key={debtor.customerId}
                className="flex items-center justify-between gap-3 py-1.5"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Link
                    to="/customers/$id"
                    params={{ id: debtor.customerId }}
                    title={debtor.name}
                    className="truncate hover:text-accent"
                  >
                    {debtor.name}
                  </Link>
                  {debtor.overduePaise > 0 && (
                    <Badge tone="danger">{t('dashboard.udhaar.overdueBadge')}</Badge>
                  )}
                </span>
                <span className="font-medium tabular-nums">{rupees(debtor.balancePaise)}</span>
              </li>
            ))}
          </ol>
        </section>
      )}
      <Link className={PAGE_LINK} to="/customers">
        {t('dashboard.udhaar.see')}
      </Link>
    </div>
  );
}

// ---- Low stock (08 #5, #11) ----

export function StockBody({ data, branches }: { data: StockWidget; branches: number }) {
  const { t } = useTranslation();
  const keepBranch = useKeepBranch();
  if (data.lowCount === 0) {
    return (
      <div className="flex flex-col items-start gap-3">
        <Empty>{t('dashboard.stock.empty')}</Empty>
        <Link className={PAGE_LINK} to="/items">
          {t('dashboard.stock.all')}
        </Link>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <Figure
        value={String(data.lowCount)}
        caption={
          data.outCount > 0
            ? `${t('dashboard.stock.low', { count: data.lowCount })} · ${t('dashboard.stock.out', { count: data.outCount })}`
            : t('dashboard.stock.low', { count: data.lowCount })
        }
      />
      <ul className="divide-y divide-border">
        {data.rows.map((row) => (
          <li key={`${row.itemId}-${row.branchId}`}>
            <Link
              to="/items/$id"
              onClick={keepBranch}
              params={{ id: row.itemId }}
              className="flex items-center justify-between gap-3 py-2 hover:text-accent"
            >
              <span className="flex min-w-0 flex-col">
                <span title={row.name} className="truncate font-medium">
                  {row.name}
                </span>
                <span className="text-label text-muted">
                  {t('dashboard.stock.left', {
                    quantity: stockText(t, row.quantity, row.stockUnit),
                    level: stockText(t, row.lowStockLevel, row.stockUnit),
                  })}
                  {branches > 1 ? ` · ${row.branchName}` : ''}
                </span>
              </span>
              <StockBadge quantity={row.quantity} low />
            </Link>
          </li>
        ))}
      </ul>
      <Link className={PAGE_LINK} to="/items" onClick={keepBranch} search={{ low: true }}>
        {t('dashboard.stock.see')}
      </Link>
    </div>
  );
}

// ---- Attendance today (08 #5) ----

export function AttendanceBody({ data, canMark }: { data: AttendanceWidget; canMark: boolean }) {
  const { t } = useTranslation();
  if (data.people === 0) {
    return (
      <div className="flex flex-col items-start gap-3">
        <Empty>{t('dashboard.attendance.empty')}</Empty>
        <Link className={PAGE_LINK} to="/staff">
          {t('dashboard.attendance.addStaff')}
        </Link>
      </div>
    );
  }
  const cells: [keyof Pick<AttendanceWidget, 'present' | 'absent' | 'onLeave' | 'off'>, string][] =
    [
      ['present', 'success'],
      ['absent', 'danger'],
      ['onLeave', 'warning'],
      ['off', 'neutral'],
    ];
  return (
    <div className="flex flex-col gap-3">
      <ul className="grid grid-cols-2 gap-2">
        {cells.map(([key]) => (
          <li key={key} className="flex flex-col rounded-lg bg-surface-muted px-3 py-2">
            <span className="text-figure font-semibold tabular-nums">{data[key]}</span>
            <span className="text-label text-muted">{t(`dashboard.attendance.${key}`)}</span>
          </li>
        ))}
      </ul>
      {canMark ? (
        <Link className={PAGE_LINK} to="/attendance">
          {t('dashboard.attendance.register')}
        </Link>
      ) : (
        <Link className={PAGE_LINK} to="/attendance/month">
          {t('dashboard.attendance.months')}
        </Link>
      )}
    </div>
  );
}

// ---- Salaries and advances (08 #9) ----

export function SalaryBody({ data }: { data: SalaryWidget }) {
  const { t } = useTranslation();
  const dates = useDateWords();
  const keepBranch = useKeepBranch();
  const nothing = data.duePaise === 0 && data.advancePaise === 0 && data.toFinalize === 0;
  return (
    <div className="flex flex-col gap-3">
      {nothing ? (
        <Empty>{t('dashboard.salary.empty')}</Empty>
      ) : (
        <>
          <Figure
            value={rupees(data.duePaise)}
            caption={
              data.peopleDue === 0
                ? t('dashboard.salary.owed')
                : `${t('dashboard.salary.owed')} · ${t('dashboard.salary.people', { count: data.peopleDue })}`
            }
          />
          {data.toFinalize > 0 && (
            <p className="font-medium text-warning">
              {t('dashboard.salary.toFinalize', {
                count: data.toFinalize,
                month: dates.month(data.month),
              })}
            </p>
          )}
          <dl>
            <Row label={t('dashboard.salary.advances')} value={rupees(data.advancePaise)} />
          </dl>
          {data.topDue.length > 0 && (
            <section aria-label={t('dashboard.salary.top')} className="flex flex-col gap-1">
              <h3 className="text-label font-medium text-muted">{t('dashboard.salary.top')}</h3>
              <ol className="divide-y divide-border">
                {data.topDue.slice(0, 3).map((person) => (
                  <li
                    key={person.userId}
                    className="flex items-center justify-between gap-3 py-1.5"
                  >
                    <Link
                      to="/salary/$id"
                      params={{ id: person.userId }}
                      title={person.name}
                      className="truncate hover:text-accent"
                    >
                      {person.name}
                    </Link>
                    <span className="font-medium tabular-nums">{rupees(person.duePaise)}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </>
      )}
      <Link className={PAGE_LINK} to="/salary" onClick={keepBranch}>
        {t('dashboard.salary.see')}
      </Link>
    </div>
  );
}

// ---- Top sellers (08 #5) ----

export function TopItemsBody({ data }: { data: TopItemsWidget }) {
  const { t } = useTranslation();
  const [by, setBy] = useState<'money' | 'quantity'>('money');
  const rows = by === 'money' ? data.byMoney : data.byQuantity;
  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-label={t('dashboard.top.by')} className="grid grid-cols-2 gap-2">
        {(['money', 'quantity'] as const).map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={by === option}
            onClick={() => {
              setBy(option);
            }}
            className={cn(
              'h-9 rounded-lg px-3 text-label font-medium',
              by === option
                ? 'bg-primary text-on-primary'
                : 'bg-surface-muted text-foreground hover:bg-border',
            )}
          >
            {t(option === 'money' ? 'dashboard.top.byMoney' : 'dashboard.top.byQuantity')}
          </button>
        ))}
      </div>
      {rows.length === 0 ? (
        <Empty>{t('dashboard.top.empty')}</Empty>
      ) : (
        <ol className="divide-y divide-border">
          {rows.map((row, index) => (
            <li key={row.itemId}>
              <Link
                to="/items/$id"
                params={{ id: row.itemId }}
                className="flex items-center gap-3 py-2 hover:text-accent"
              >
                <span className="w-5 text-label text-muted tabular-nums">{index + 1}</span>
                <span title={row.name} className="min-w-0 flex-1 truncate">
                  {row.name}
                </span>
                <span className="font-medium tabular-nums">
                  {by === 'money'
                    ? rupees(row.salesPaise)
                    : stockText(t, row.quantity, row.stockUnit as Parameters<typeof stockText>[2])}
                </span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
