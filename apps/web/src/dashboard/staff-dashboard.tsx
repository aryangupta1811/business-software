// A staff login's home page (P2.10; 08 #10, #11): their own day first, then whatever shop numbers
// the owner switched on for them. The server checks the same permissions on every request, so a
// number they may not see never reaches this computer.
import {
  businessDate,
  DASHBOARD_WIDGETS,
  maySeeWidget,
  type ActiveSession,
  type DashboardWidget,
  type StockWidget,
} from '@business-software/shared';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useMonth } from '../api/attendance';
import { useHeldBills } from '../billing/use-held-bills';
import { useDateWords } from '../lib/dates';
import { DASHBOARD_REFRESH_MS, useMySales, useWidget } from './api';
import { Periods } from './periods';
import { ShopWidgets } from './shop-widgets';
import { HeldBody, MyMonthBody, MySalesBody } from './staff-widgets';
import { usePeriod } from './use-period';
import { WidgetFrame } from './widget-frame';
import { StockBody } from './widgets';

/** The shop numbers that change with the period; the others are always "now" (08 #1). */
const FOLLOW_PERIOD: readonly DashboardWidget[] = ['sales', 'profit', 'payments', 'top_items'];

export function StaffDashboard({ session }: { session: ActiveSession }) {
  const { t } = useTranslation();
  const dates = useDateWords();
  const period = usePeriod();
  const shopId = useId();
  const today = businessDate(new Date());
  const sells = session.permissions.includes('billing.sell');
  const seesStock = maySeeWidget('stock', session.permissions);
  const switchedOn = DASHBOARD_WIDGETS.filter(
    (widget) => widget !== 'stock' && maySeeWidget(widget, session.permissions),
  );

  const mine = useMySales(sells);
  const held = useHeldBills(sells);
  const stock = useWidget<StockWidget>('stock', { range: 'today' }, seesStock);
  const month = useMonth(session.user.id, today.slice(0, 7), DASHBOARD_REFRESH_MS);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-title font-semibold">{t('home.title')}</h2>
        <p className="text-muted">
          {`${session.user.name} · ${session.business.name} · ${dates.fullDay(today)}`}
        </p>
      </div>
      <div className="grid grid-flow-row-dense items-start gap-4 lg:grid-cols-2 xl:grid-cols-3">
        {sells && (
          <WidgetFrame title={t('dashboard.mine.title')} query={mine} className="lg:col-span-2">
            {(data) => <MySalesBody data={data} />}
          </WidgetFrame>
        )}
        {sells && (
          <WidgetFrame title={t('billing.held.listTitle')} query={held}>
            {(data) => <HeldBody data={data} />}
          </WidgetFrame>
        )}
        {seesStock && (
          <WidgetFrame title={t('dashboard.widgets.stock')} query={stock}>
            {(data) => <StockBody data={data} branches={1} />}
          </WidgetFrame>
        )}
        <WidgetFrame title={t('dashboard.myMonth.title')} query={month} className="lg:col-span-2">
          {(data) => <MyMonthBody data={data} today={today} />}
        </WidgetFrame>
      </div>
      {switchedOn.length > 0 && (
        <section
          aria-labelledby={shopId}
          className="flex flex-col gap-4 border-t border-border pt-5"
        >
          <div className="flex flex-col gap-0.5">
            <h2 id={shopId} className="text-title font-semibold">
              {t('dashboard.shop.title')}
            </h2>
            <p className="text-muted">{t('dashboard.shop.lead')}</p>
          </div>
          {switchedOn.some((widget) => FOLLOW_PERIOD.includes(widget)) && (
            <Periods period={period} />
          )}
          <ShopWidgets session={session} period={period} shown={switchedOn} />
        </section>
      )}
    </div>
  );
}
