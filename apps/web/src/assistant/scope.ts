// What a lookup looked at, in the page's own words (`09` #12): the server sends dates, names and
// codes, never sentences.
import {
  LOOKUP_SPLITS,
  type AssistantLookup,
  type LookupScope,
  type LookupSplit,
} from '@business-software/shared';
import type { TFunction } from 'i18next';
import type { DateWords } from '../lib/dates';

/** "19 Nov 2026", "1 Nov 2026 to 19 Nov 2026", or "November 2026" for a whole month. */
export function periodText(
  t: TFunction,
  words: DateWords,
  from: string | undefined,
  to: string | undefined,
): string | null {
  if (from === undefined) {
    return to === undefined ? null : t('assistant.scope.upTo', { date: words.day(to) });
  }
  if (to === undefined) return t('assistant.scope.since', { date: words.day(from) });
  if (from === to) return words.day(from);
  const [year = 0, month = 1] = from.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  if (from.endsWith('-01') && to === lastDay) return words.month(from.slice(0, 7));
  return t('assistant.scope.range', { from: words.day(from), to: words.day(to) });
}

/** The period, what it was compared with, the split and the filters, in that order. */
export function scopeTexts(t: TFunction, words: DateWords, scope: LookupScope): string[] {
  const compared = periodText(t, words, scope.compareFrom, scope.compareTo);
  return [
    periodText(t, words, scope.from, scope.to),
    compared === null ? null : t('assistant.scope.compared', { period: compared }),
    scope.by === undefined ? null : splitText(t, scope.by),
    scope.days === undefined ? null : t('assistant.scope.days', { count: scope.days }),
    scope.name ?? null,
    scope.branch === undefined ? null : t('assistant.scope.branch', { name: scope.branch }),
  ].filter((text) => text !== null);
}

/** A page opened before an update can meet a code it has no words for: it shows as it was sent. */
const splitText = (t: TFunction, by: LookupSplit): string =>
  LOOKUP_SPLITS.includes(by) ? t(`assistant.scope.by.${by}`) : by.replaceAll('_', ' ');

/** "Sales, Stock": each kind of lookup once, in the order they were made. */
export const lookupNames = (t: TFunction, lookups: readonly AssistantLookup[]): string =>
  [...new Set(lookups.map((lookup) => lookup.tool))]
    .map((tool) => t(`assistant.tools.${tool}.name`))
    .join(', ');
