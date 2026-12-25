// The shop's numbers (08 #5) in their fixed order: the owner's home page, and on a staff login's
// page those the owner switched on for them. Each card loads, fails and refreshes by itself.
import type {
  ActiveSession,
  AttendanceWidget,
  BranchesWidget,
  DashboardWidget,
  PaymentsWidget,
  ProfitWidget,
  SalaryWidget,
  SalesWidget,
  StockWidget,
  TopItemsWidget,
  UdhaarWidget,
} from '@business-software/shared';
import { useTranslation } from 'react-i18next';
import { useBranchScope } from '../branches/branch-scope-context';
import { useWidget, type DashboardParams } from './api';
import { BranchesBody } from './branches-body';
import type { Period } from './use-period';
import { WidgetFrame } from './widget-frame';
import {
  AttendanceBody,
  PaymentsBody,
  ProfitBody,
  SalaryBody,
  SalesBody,
  StockBody,
  TopItemsBody,
  UdhaarBody,
} from './widgets';

export function ShopWidgets({
  session,
  period,
  shown,
}: {
  session: ActiveSession;
  period: Period;
  /** A widget that isn't here is neither drawn nor asked for. */
  shown: readonly DashboardWidget[];
}) {
  const { t } = useTranslation();
  const scope = useBranchScope();
  const { range, from, to } = period;
  const params: DashboardParams = {
    range,
    ...(range === 'custom' && { from, to }),
    branch: scope.param,
  };
  const has = (widget: DashboardWidget) => shown.includes(widget);
  const inPeriod = (widget: DashboardWidget) => has(widget) && period.ready;
  // Udhaar, stock, attendance and salaries are always "now": the period doesn't change them.
  const nowParams: DashboardParams = { range: 'today', branch: scope.param };

  const sales = useWidget<SalesWidget>('sales', params, inPeriod('sales'));
  const profit = useWidget<ProfitWidget>('profit', params, inPeriod('profit'));
  const branches = useWidget<BranchesWidget>('branches', params, inPeriod('branches'));
  const payments = useWidget<PaymentsWidget>('payments', params, inPeriod('payments'));
  const udhaar = useWidget<UdhaarWidget>('udhaar', nowParams, has('udhaar'));
  const stock = useWidget<StockWidget>('stock', nowParams, has('stock'));
  const attendance = useWidget<AttendanceWidget>('attendance', nowParams, has('attendance'));
  const salary = useWidget<SalaryWidget>('salary', nowParams, has('salary'));
  const top = useWidget<TopItemsWidget>('top-items', params, inPeriod('top_items'));

  return (
    // Two columns on a 1024 px counter screen, three from 1280 px; dense fills the gap a wide widget leaves.
    <div className="grid grid-flow-row-dense gap-4 lg:grid-cols-2 xl:grid-cols-3">
      {has('sales') && (
        <WidgetFrame title={t('dashboard.widgets.sales')} query={sales} className="lg:col-span-2">
          {(data) => <SalesBody data={data} />}
        </WidgetFrame>
      )}
      {has('profit') && (
        <WidgetFrame title={t('dashboard.widgets.profit')} query={profit}>
          {(data) => <ProfitBody data={data} />}
        </WidgetFrame>
      )}
      {has('branches') && (
        <WidgetFrame
          title={t('dashboard.widgets.branches')}
          query={branches}
          className="lg:col-span-2 xl:col-span-3"
        >
          {(data) => (
            <BranchesBody data={data} showProfit={has('profit')} onChoose={scope.choose} />
          )}
        </WidgetFrame>
      )}
      {has('payments') && (
        <WidgetFrame
          title={t('dashboard.widgets.payments')}
          query={payments}
          className="lg:col-span-2"
        >
          {(data) => <PaymentsBody data={data} />}
        </WidgetFrame>
      )}
      {has('udhaar') && (
        <WidgetFrame title={t('dashboard.widgets.udhaar')} query={udhaar}>
          {(data) => <UdhaarBody data={data} />}
        </WidgetFrame>
      )}
      {has('stock') && (
        <WidgetFrame title={t('dashboard.widgets.stock')} query={stock}>
          {(data) => <StockBody data={data} branches={session.branchCount ?? 1} />}
        </WidgetFrame>
      )}
      {has('attendance') && (
        <WidgetFrame title={t('dashboard.widgets.attendance')} query={attendance}>
          {(data) => (
            <AttendanceBody data={data} canMark={session.permissions.includes('attendance.mark')} />
          )}
        </WidgetFrame>
      )}
      {has('salary') && (
        <WidgetFrame title={t('dashboard.widgets.salary')} query={salary}>
          {(data) => <SalaryBody data={data} />}
        </WidgetFrame>
      )}
      {has('top_items') && (
        <WidgetFrame title={t('dashboard.widgets.top_items')} query={top}>
          {(data) => <TopItemsBody data={data} />}
        </WidgetFrame>
      )}
    </div>
  );
}
