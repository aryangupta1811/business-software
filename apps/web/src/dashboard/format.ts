// What the dashboard says about its numbers. No arithmetic on money here: the server adds up,
// the page only words it (ADR 0008).
import { formatPaise } from '@business-software/shared';
import type { TFunction } from 'i18next';

/** Basis points as a percentage with at most one decimal: 2,500 is "25", 3,333 is "33.3". */
export function percentText(basisPoints: number): string {
  const magnitude = Math.abs(basisPoints);
  const tenths = Math.round(magnitude / 10);
  const whole = Math.floor(tenths / 10);
  const fraction = tenths % 10;
  return fraction === 0 ? String(whole) : `${String(whole)}.${String(fraction)}`;
}

export type Trend = { kind: 'up' | 'down'; percent: string } | { kind: 'same' } | { kind: 'none' };

/** How a figure moved: up, down, level, or nothing to compare with. */
export function trendOf(change: number | null): Trend {
  if (change === null) return { kind: 'none' };
  if (change === 0) return { kind: 'same' };
  return { kind: change > 0 ? 'up' : 'down', percent: percentText(change) };
}

/** "Up 25%", "Down 12.5%", "Same as before" or "Nothing to compare with". */
export function trendText(t: TFunction, trend: Trend): string {
  switch (trend.kind) {
    case 'up':
      return t('dashboard.trend.up', { percent: trend.percent });
    case 'down':
      return t('dashboard.trend.down', { percent: trend.percent });
    case 'same':
      return t('dashboard.trend.same');
    case 'none':
      return t('dashboard.trend.none');
  }
}

/** Whole rupees when there are no paise left over, as on a price tag: "₹1,200", not "₹1,200.00". */
export function rupees(paise: number): string {
  return formatPaise(paise).replace(/\.00$/, '');
}
