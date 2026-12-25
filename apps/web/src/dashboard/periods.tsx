import type { DashboardRange } from '@business-software/shared';
import { useTranslation } from 'react-i18next';
import { Input } from '../components/ui/input';
import { cn } from '../lib/cn';
import type { Period } from './use-period';

const RANGES: DashboardRange[] = ['today', 'yesterday', 'week', 'month', 'last_month', 'custom'];

/** The period buttons. Udhaar, stock and attendance don't follow them: they are always "now". */
export function Periods({ period }: { period: Period }) {
  const { t } = useTranslation();
  const { range, from, to, invalid } = period;
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div role="group" aria-label={t('dashboard.rangeLabel')} className="flex flex-wrap gap-1.5">
        {RANGES.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={range === option}
            onClick={() => {
              period.setRange(option);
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
                period.setFrom(event.target.value);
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
                period.setTo(event.target.value);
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
