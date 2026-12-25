// The pieces the dashboard's widgets are built from.
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '../components/ui/badge';
import { trendText, type Trend } from './format';

/** A big number with what it counts, the figure every widget leads with. */
export function Figure({ value, caption }: { value: string; caption?: string }) {
  return (
    <p className="flex flex-wrap items-baseline gap-x-2">
      <span className="text-figure font-semibold tabular-nums">{value}</span>
      {caption !== undefined && <span className="text-label text-muted">{caption}</span>}
    </p>
  );
}

/** Up or down against the earlier period, with words, so colour is never the only sign. */
export function TrendBadge({ trend }: { trend: Trend }) {
  const { t } = useTranslation();
  const tone = trend.kind === 'up' ? 'success' : trend.kind === 'down' ? 'danger' : 'neutral';
  const Icon = trend.kind === 'up' ? ArrowUpRight : trend.kind === 'down' ? ArrowDownRight : Minus;
  return (
    <Badge tone={tone} className="inline-flex items-center gap-1">
      <Icon aria-hidden="true" className="size-3.5" />
      {trendText(t, trend)}
    </Badge>
  );
}

export function Empty({ children }: { children: string }) {
  return <p className="text-muted">{children}</p>;
}

export function Row({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className="text-muted">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );
}
