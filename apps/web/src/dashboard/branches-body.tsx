import { changeBasisPoints, type BranchesWidget } from '@business-software/shared';
import { useTranslation } from 'react-i18next';
import { Badge } from '../components/ui/badge';
import { rupees, trendOf } from './format';
import { TrendBadge } from './parts';

/**
 * The branches next to each other (08 #4), best seller first. Each amount is written out; the bar
 * under it only makes the difference quick to see. A branch's name shows that branch alone.
 */
export function BranchesBody({
  data,
  showProfit,
  onChoose,
}: {
  data: BranchesWidget;
  /** Off when the owner hid gross profit: they don't want it on this screen. */
  showProfit: boolean;
  onChoose: (branchId: string) => void;
}) {
  const { t } = useTranslation();
  const most = Math.max(...data.rows.map((row) => row.inclusivePaise.current), 0);
  const heading = 'py-2 pr-4 font-medium last:pr-0';
  const cell = 'py-3 pr-4 align-top last:pr-0';
  return (
    <div className="flex flex-col gap-3">
      <table className="w-full text-left tabular-nums">
        <caption className="sr-only">{t('dashboard.widgets.branches')}</caption>
        <thead className="border-b border-border text-label text-muted">
          <tr>
            <th scope="col" className={heading}>
              {t('dashboard.branches.branch')}
            </th>
            <th scope="col" className={`${heading} w-2/5`}>
              {t('dashboard.branches.sales')}
            </th>
            <th scope="col" className={heading}>
              {t('dashboard.branches.change')}
            </th>
            <th scope="col" className={`${heading} text-right`}>
              {t('dashboard.branches.bills')}
            </th>
            {showProfit && (
              <th scope="col" className={`${heading} text-right`}>
                {t('dashboard.widgets.profit')}
              </th>
            )}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {data.rows.map((row) => {
            const { current, previous } = row.inclusivePaise;
            const share = most > 0 ? Math.max(current / most, 0) : 0;
            return (
              <tr key={row.branchId}>
                <th scope="row" className={`${cell} font-medium`}>
                  {row.archived ? (
                    <span className="flex flex-wrap items-center gap-2">
                      {row.name}
                      <Badge>{t('dashboard.branches.archived')}</Badge>
                    </span>
                  ) : (
                    <button
                      type="button"
                      title={t('dashboard.branches.choose', { name: row.name })}
                      className="text-left text-accent hover:underline"
                      onClick={() => {
                        onChoose(row.branchId);
                      }}
                    >
                      {row.name}
                    </button>
                  )}
                </th>
                <td className={cell}>
                  <span className="font-medium">{rupees(current)}</span>
                  <span
                    aria-hidden="true"
                    className="mt-1.5 block h-2 rounded-r bg-primary"
                    style={{ width: `${String(share * 100)}%` }}
                  />
                </td>
                <td className={cell}>
                  <TrendBadge trend={trendOf(changeBasisPoints(current, previous))} />
                </td>
                <td className={`${cell} text-right`}>{row.bills}</td>
                {showProfit && <td className={`${cell} text-right`}>{rupees(row.profitPaise)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
      {showProfit && <p className="text-label text-muted">{t('dashboard.branches.note')}</p>}
    </div>
  );
}
