// The owner's home page (P2.9; Module 08). A period, a branch switcher in the top bar, and the
// widgets in a fixed order; each worked out when the page opens and refreshed every minute.
import {
  businessDate,
  DASHBOARD_WIDGETS,
  type ActiveSession,
  type AttendanceWidget,
  type DashboardRange,
  type DashboardWidget,
  type PaymentsWidget,
  type ProfitWidget,
  type SalesWidget,
  type StockWidget,
  type TopItemsWidget,
  type UdhaarWidget,
} from '@business-software/shared';
import { useQueryClient } from '@tanstack/react-query';
import { SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useBranchScope } from '../branches/branch-scope-context';
import { Input } from '../components/ui/input';
import { cn } from '../lib/cn';
import { useDateWords } from '../lib/dates';
import { saveLayout, useLayout, useWidget, type DashboardParams } from './api';
import { WidgetFrame } from './widget-frame';
import {
  AttendanceBody,
  PaymentsBody,
  ProfitBody,
  SalesBody,
  StockBody,
  TopItemsBody,
  UdhaarBody,
} from './widgets';

const RANGES: DashboardRange[] = ['today', 'yesterday', 'week', 'month', 'last_month', 'custom'];

/** The widgets that follow the period. The others (udhaar, stock, attendance) are always "now". */
function Periods({
  range,
  onRange,
  from,
  to,
  onFrom,
  onTo,
  invalid,
}: {
  range: DashboardRange;
  onRange: (range: DashboardRange) => void;
  from: string;
  to: string;
  onFrom: (date: string) => void;
  onTo: (date: string) => void;
  invalid: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div role="group" aria-label={t('dashboard.rangeLabel')} className="flex flex-wrap gap-1.5">
        {RANGES.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={range === option}
            onClick={() => {
              onRange(option);
            }}
            className={cn(
              'h-9 rounded-lg px-3 text-label font-medium',
              range === option
                ? 'bg-primary text-on-primary'
                : 'bg-surface text-foreground shadow-card hover:bg-surface-muted',
            )}
          >
            {t(`dashboard.range.${option}`)}
          </button>
        ))}
      </div>
      {range === 'custom' && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-label text-muted">
            {t('dashboard.from')}
            <Input
              type="date"
              value={from}
              max={to === '' ? undefined : to}
              onChange={(event) => {
                onFrom(event.target.value);
              }}
              className="h-9 w-40"
            />
          </label>
          <label className="flex flex-col gap-1 text-label text-muted">
            {t('dashboard.to')}
            <Input
              type="date"
              value={to}
              min={from === '' ? undefined : from}
              onChange={(event) => {
                onTo(event.target.value);
              }}
              className="h-9 w-40"
            />
          </label>
          {invalid && (
            <p role="alert" className="pb-2 text-label text-danger">
              {t('dashboard.customInvalid')}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** "Widgets": which ones show. Saved per person on the server (08 #12). */
function WidgetsMenu({
  hidden,
  onToggle,
}: {
  hidden: DashboardWidget[];
  onToggle: (widget: DashboardWidget) => void;
}) {
  const { t } = useTranslation();
  return (
    <details className="relative">
      <summary className="inline-flex h-9 cursor-pointer list-none items-center gap-2 rounded-lg bg-surface px-3 text-label font-medium shadow-card hover:bg-surface-muted">
        <SlidersHorizontal aria-hidden="true" className="size-4" />
        {t('dashboard.widgetsMenu')}
      </summary>
      <div className="absolute right-0 z-10 mt-2 w-64 rounded-lg border border-border bg-surface p-3 shadow-card">
        <p className="mb-2 text-label text-muted">{t('dashboard.widgetsHint')}</p>
        <ul className="flex flex-col">
          {DASHBOARD_WIDGETS.map((widget) => (
            <li key={widget}>
              <label className="flex min-h-9 items-center gap-2.5">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={!hidden.includes(widget)}
                  onChange={() => {
                    onToggle(widget);
                  }}
                />
                {t(`dashboard.widgets.${widget}`)}
              </label>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}

export function OwnerDashboard({ session }: { session: ActiveSession }) {
  const { t } = useTranslation();
  const dates = useDateWords();
  const queryClient = useQueryClient();
  const scope = useBranchScope();
  const layout = useLayout();
  const [range, setRange] = useState<DashboardRange>('today');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [saveFailed, setSaveFailed] = useState(false);

  const hidden = layout.data?.hidden ?? [];
  // Nothing is asked for until the owner's own choice is known, so a hidden widget never loads.
  const layoutKnown = !layout.isPending;
  const shown = (widget: DashboardWidget) => layoutKnown && !hidden.includes(widget);
  // A custom period is asked for only once it is two dates in order (the server refuses others).
  const customInvalid = range === 'custom' && from !== '' && to !== '' && to < from;
  const customReady = range !== 'custom' || (from !== '' && to !== '' && !customInvalid);
  const params: DashboardParams = {
    range,
    ...(range === 'custom' && { from, to }),
    branch: scope.param,
  };
  const on = (widget: DashboardWidget) => shown(widget) && customReady;
  // Udhaar, stock and attendance are always "now": the period doesn't change them.
  const nowParams: DashboardParams = { range: 'today', branch: scope.param };

  const sales = useWidget<SalesWidget>('sales', params, on('sales'));
  const profit = useWidget<ProfitWidget>('profit', params, on('profit'));
  const payments = useWidget<PaymentsWidget>('payments', params, on('payments'));
  const udhaar = useWidget<UdhaarWidget>('udhaar', nowParams, shown('udhaar'));
  const stock = useWidget<StockWidget>('stock', nowParams, shown('stock'));
  const attendance = useWidget<AttendanceWidget>('attendance', nowParams, shown('attendance'));
  const top = useWidget<TopItemsWidget>('top-items', params, on('top_items'));

  const toggle = (widget: DashboardWidget) => {
    setSaveFailed(false);
    const next = hidden.includes(widget)
      ? hidden.filter((name) => name !== widget)
      : [...hidden, widget];
    saveLayout(queryClient, next).catch(() => {
      setSaveFailed(true);
    });
  };

  const today = businessDate(new Date());
  const branches = session.branchCount ?? 1;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-title font-semibold">{t('home.title')}</h2>
          <p className="text-muted">{`${session.business.name} · ${dates.fullDay(today)}`}</p>
        </div>
        <WidgetsMenu hidden={hidden} onToggle={toggle} />
      </div>
      <Periods
        range={range}
        onRange={setRange}
        from={from}
        to={to}
        onFrom={setFrom}
        onTo={setTo}
        invalid={customInvalid}
      />
      {saveFailed && (
        <p role="alert" className="text-danger">
          {t('dashboard.saveFailed')}
        </p>
      )}
      {DASHBOARD_WIDGETS.every((widget) => !shown(widget)) && layout.data !== undefined && (
        <p className="text-muted">{t('dashboard.allHidden')}</p>
      )}
      {/* Two columns on a 1024 px counter screen, three from 1280 px; dense fills the gap a wide widget leaves. */}
      <div className="grid grid-flow-row-dense gap-4 lg:grid-cols-2 xl:grid-cols-3">
        {shown('sales') && (
          <WidgetFrame title={t('dashboard.widgets.sales')} query={sales} className="lg:col-span-2">
            {(data) => <SalesBody data={data} />}
          </WidgetFrame>
        )}
        {shown('profit') && (
          <WidgetFrame title={t('dashboard.widgets.profit')} query={profit}>
            {(data) => <ProfitBody data={data} />}
          </WidgetFrame>
        )}
        {shown('payments') && (
          <WidgetFrame
            title={t('dashboard.widgets.payments')}
            query={payments}
            className="lg:col-span-2"
          >
            {(data) => <PaymentsBody data={data} />}
          </WidgetFrame>
        )}
        {shown('udhaar') && (
          <WidgetFrame title={t('dashboard.widgets.udhaar')} query={udhaar}>
            {(data) => <UdhaarBody data={data} />}
          </WidgetFrame>
        )}
        {shown('stock') && (
          <WidgetFrame title={t('dashboard.widgets.stock')} query={stock}>
            {(data) => <StockBody data={data} branches={branches} />}
          </WidgetFrame>
        )}
        {shown('attendance') && (
          <WidgetFrame title={t('dashboard.widgets.attendance')} query={attendance}>
            {(data) => <AttendanceBody data={data} />}
          </WidgetFrame>
        )}
        {shown('top_items') && (
          <WidgetFrame title={t('dashboard.widgets.top_items')} query={top}>
            {(data) => <TopItemsBody data={data} />}
          </WidgetFrame>
        )}
      </div>
    </div>
  );
}
