// The owner's home page (P2.9; Module 08). A period, a branch switcher in the top bar, and the
// widgets in a fixed order; each worked out when the page opens and refreshed every minute.
import {
  businessDate,
  DASHBOARD_WIDGETS,
  type ActiveSession,
  type DashboardWidget,
} from '@business-software/shared';
import { useQueryClient } from '@tanstack/react-query';
import { SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { hasPicker, useBranchScope } from '../branches/branch-scope-context';
import { useDateWords } from '../lib/dates';
import { saveLayout, useLayout } from './api';
import { Periods } from './periods';
import { ShopWidgets } from './shop-widgets';
import { usePeriod } from './use-period';

/** "Widgets": which ones show. Saved per person on the server (08 #12). */
function WidgetsMenu({
  widgets,
  hidden,
  onToggle,
}: {
  widgets: readonly DashboardWidget[];
  hidden: readonly DashboardWidget[];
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
          {widgets.map((widget) => (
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
  const period = usePeriod();
  const [saveFailed, setSaveFailed] = useState(false);

  const hidden = layout.data?.hidden ?? [];
  // A shop with one branch hears nothing about branches (`00` #60).
  const offered = DASHBOARD_WIDGETS.filter((widget) => widget !== 'branches' || hasPicker(session));
  // Nothing is asked for until the owner's own choice is known, so a hidden widget never loads.
  const shown = layout.isPending
    ? []
    : offered.filter(
        (widget) =>
          !hidden.includes(widget) &&
          // One branch on its own has nothing to stand next to.
          (widget !== 'branches' || scope.param === 'all'),
      );

  const toggle = (widget: DashboardWidget) => {
    setSaveFailed(false);
    const next = hidden.includes(widget)
      ? hidden.filter((name) => name !== widget)
      : [...hidden, widget];
    saveLayout(queryClient, next).catch(() => {
      setSaveFailed(true);
    });
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-title font-semibold">{t('home.title')}</h2>
          <p className="text-muted">
            {`${session.business.name} · ${dates.fullDay(businessDate(new Date()))}`}
          </p>
        </div>
        <WidgetsMenu widgets={offered} hidden={hidden} onToggle={toggle} />
      </div>
      <Periods period={period} />
      {saveFailed && (
        <p role="alert" className="text-danger">
          {t('dashboard.saveFailed')}
        </p>
      )}
      {shown.length === 0 && layout.data !== undefined && (
        <p className="text-muted">{t('dashboard.allHidden')}</p>
      )}
      <ShopWidgets session={session} period={period} shown={shown} />
    </div>
  );
}
