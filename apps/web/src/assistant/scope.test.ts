import { LOOKUP_SPLITS, type LookupSplit } from '@business-software/shared';
import { expect, test } from 'vitest';
import { changeLanguage, i18n } from '../i18n';
import { dateWords } from '../lib/dates';
import { lookupNames, scopeTexts } from './scope';

const texts = (scope: Parameters<typeof scopeTexts>[2]) =>
  scopeTexts(i18n.t, dateWords(i18n.language), scope);

test('writes the period, the comparison, the split and the filters', () => {
  expect(
    texts({
      from: '2026-12-01',
      to: '2026-12-25',
      compareFrom: '2026-11-01',
      compareTo: '2026-11-30',
      by: 'payment_mode',
      name: 'Rice 5 kg',
      branch: 'Main shop',
    }),
  ).toEqual([
    '1 Dec 2026 to 25 Dec 2026',
    'compared with November 2026',
    'by payment mode',
    'Rice 5 kg',
    'branch: Main shop',
  ]);
  expect(texts({ from: '2026-12-25', to: '2026-12-25' })).toEqual(['25 Dec 2026']);
  expect(texts({ from: '2026-02-01', to: '2026-02-28' })).toEqual(['February 2026']);
  expect(texts({ to: '2026-12-25' })).toEqual(['up to 25 Dec 2026']);
  expect(texts({ from: '2026-12-25' })).toEqual(['from 25 Dec 2026']);
  expect(texts({ by: 'not_sold', days: 90 })).toEqual(['not sold', '90 days']);
  expect(texts({ days: 1 })).toEqual(['1 day']);
  expect(texts({})).toEqual([]);
});

test('in Hindi too, dates included', async () => {
  await changeLanguage('hi');
  expect(texts({ from: '2026-12-01', to: '2026-12-31', by: 'day' })).toEqual([
    'दिसंबर 2026',
    'दिन के हिसाब से',
  ]);
});

test('every split has words, and one from a newer server shows as it was sent', () => {
  for (const by of LOOKUP_SPLITS) expect(texts({ by })[0]).not.toContain('assistant.scope');
  expect(texts({ by: 'something_new' as LookupSplit })).toEqual(['something new']);
});

test('names each kind of lookup once', () => {
  const lookup = (tool: 'sales' | 'stock') => ({ tool, scope: {}, refused: false });
  expect(lookupNames(i18n.t, [lookup('sales'), lookup('stock'), lookup('sales')])).toBe(
    'Sales, Stock',
  );
});
