import {
  formatPaise,
  GST_RATES,
  type Paise,
  type PricedPurchaseLine,
} from '@business-software/shared';
import type { TFunction } from 'i18next';
import { Tag, TriangleAlert, X } from 'lucide-react';
import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Select } from '../components/ui/select';
import { gstRateText, unitName } from '../items/labels';
import { stockText } from '../items/stock-form';
import { cn } from '../lib/cn';
import type { EntryErrors, EntryItem, EntryLine } from './entry';
import { errorId, useEntryErrorText, type Bind } from './fields';

/** The columns, shared by the headings and every line: they fit beside the sidebar at 1024 px. */
export const LINE_GRID =
  'grid grid-cols-[minmax(0,1fr)_3.75rem_3.25rem_5.25rem_7rem_4.75rem_6.25rem] gap-2';

const COLUMNS = ['pack', 'quantity', 'free', 'cost', 'discount', 'rate', 'amount'] as const;
/** The fields of a line that can be wrong, in the order the errors are listed. */
const LINE_FIELDS = [
  'item',
  'pack',
  'quantity',
  'free',
  'cost',
  'discount',
  'rate',
  'mrp',
  'sellingPrice',
] as const;

export function LineHeadings() {
  const { t } = useTranslation();
  return (
    // Every box says its own name to a screen reader, so these are for the eyes only.
    <div aria-hidden="true" className={cn(LINE_GRID, 'px-4 py-2 text-label text-muted')}>
      {COLUMNS.map((column, index) => (
        <span key={column} className={index === 0 ? undefined : 'text-right'}>
          {t(`purchases.entry.columns.${column}`)}
        </span>
      ))}
    </div>
  );
}

/** "piece", or "box (24 piece)": what one of it is. */
function packText(t: TFunction, item: EntryItem, packId: string | null): string {
  const pack = item.packs.find((row) => row.id === packId);
  if (pack === undefined) return unitName(t, item.stockUnit);
  const name = pack.unitCode === null ? (pack.unitName ?? '') : unitName(t, pack.unitCode);
  return `${name} (${stockText(t, pack.size, item.stockUnit)})`;
}

const figure = 'h-9 px-2 text-right tabular-nums';

/** One line of the supplier's bill: the item, then its boxes, then what they mean. */
export function EntryLineRow({
  line,
  index,
  priced,
  stock,
  sellsFor,
  beforeGst,
  noGst,
  canChangePrices,
  errors,
  bind,
  onChange,
  onOpenPrices,
  onRemove,
}: {
  line: EntryLine;
  index: number;
  priced: PricedPurchaseLine | null;
  /** What the line adds to stock; null while it isn't finished. */
  stock: number | null;
  /** The price the cost is above, before GST for a regular shop; null when it is fine. */
  sellsFor: Paise | null;
  beforeGst: boolean;
  noGst: boolean;
  /** `items.manage`, and no other line of this item already changes them. */
  canChangePrices: boolean;
  errors: EntryErrors;
  bind: Bind;
  onChange: (field: string, patch: Partial<EntryLine>) => void;
  onOpenPrices: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const errorText = useEntryErrorText();
  const { item, key } = line;
  const at = (field: string) => `${key}.${field}`;
  const label = (field: Exclude<(typeof LINE_FIELDS)[number], 'item'>) =>
    `${t(`purchases.entry.fields.${field}`)}, ${item.name}`;
  const box = (field: 'quantity' | 'free' | 'cost'): ComponentProps<'input'> => ({
    ...bind(at(field)),
    'aria-label': label(field),
    inputMode: 'decimal',
    autoComplete: 'off',
    value: line[field],
    onChange: (event) => {
      onChange(at(field), { [field]: event.target.value });
    },
    className: figure,
  });
  const price = (field: 'mrp' | 'sellingPrice'): ComponentProps<'input'> => ({
    ...bind(at(field)),
    'aria-label': label(field),
    inputMode: 'decimal',
    autoComplete: 'off',
    value: line.prices?.[field] ?? '',
    onChange: (event) => {
      if (line.prices !== null) {
        onChange(at(field), { prices: { ...line.prices, [field]: event.target.value } });
      }
    },
    className: cn(figure, 'w-28'),
  });
  // A rate that isn't one of today's (an item saved long ago) still shows as what it is.
  const rates = [...new Set([...GST_RATES, ...(line.rate === '' ? [] : [Number(line.rate)])])].sort(
    (a, b) => a - b,
  );
  const wrong = LINE_FIELDS.filter((field) => errors[at(field)] !== undefined);
  const unit = unitName(t, item.stockUnit);

  return (
    <li
      aria-label={t('purchases.entry.lineLabel', { number: index + 1, name: item.name })}
      className={cn(
        'flex flex-col gap-2 border-t border-border px-4 py-3 focus-within:bg-surface-muted/50',
        wrong.length > 0 && 'bg-danger-soft/40',
      )}
    >
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="w-5 shrink-0 text-label tabular-nums text-muted">
          {index + 1}
        </span>
        <span title={item.name} className="min-w-0 flex-1 truncate font-medium">
          {item.name}
        </span>
        <span className="shrink-0 text-label tabular-nums text-muted">
          {item.mrp === null
            ? t('purchases.entry.priceNow', { price: formatPaise(item.sellingPrice) })
            : t('purchases.entry.pricesNow', {
                mrp: formatPaise(item.mrp),
                price: formatPaise(item.sellingPrice),
              })}
        </span>
        {canChangePrices && line.prices === null && (
          <Button
            size="sm"
            variant="ghost"
            className="px-2 text-accent"
            aria-label={t('purchases.entry.updatePricesOf', { name: item.name })}
            onClick={onOpenPrices}
          >
            <Tag aria-hidden="true" />
            {t('purchases.entry.updatePrices')}
          </Button>
        )}
        <button
          type="button"
          data-field={at('item')}
          data-invalid={errors[at('item')] !== undefined || undefined}
          aria-describedby={errors[at('item')] === undefined ? undefined : errorId(at('item'))}
          aria-label={t('purchases.entry.removeLine', { name: item.name })}
          title={t('purchases.entry.removeHint')}
          onClick={onRemove}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-muted hover:text-danger"
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      </div>

      <div className={LINE_GRID}>
        {item.packs.length === 0 ? (
          <span className="flex h-9 items-center truncate px-2 text-muted">{unit}</span>
        ) : (
          <Select
            {...bind(at('pack'))}
            aria-label={label('pack')}
            className="h-9 px-1.5"
            value={line.packId ?? ''}
            onChange={(event) => {
              onChange(at('pack'), {
                packId: event.target.value === '' ? null : event.target.value,
              });
            }}
          >
            {[null, ...item.packs.map((pack) => pack.id)].map((id) => (
              <option key={id ?? 'unit'} value={id ?? ''}>
                {packText(t, item, id)}
              </option>
            ))}
          </Select>
        )}
        <Input {...box('quantity')} />
        <Input {...box('free')} />
        <Input {...box('cost')} />
        <span className="flex">
          <Input
            {...bind(at('discount'))}
            aria-label={label('discount')}
            inputMode="decimal"
            autoComplete="off"
            value={line.discount}
            onChange={(event) => {
              const typed = event.target.value;
              // "5%" and "₹20" say which one they are, so the hand can stay on the keys.
              onChange(at('discount'), {
                discount: typed.replace(/[%₹]/g, ''),
                ...(typed.includes('%') && { discountKind: 'percent' }),
                ...(typed.includes('₹') && { discountKind: 'amount' }),
              });
            }}
            className={cn(figure, 'min-w-0 flex-1 rounded-r-none')}
          />
          <Select
            aria-label={t('purchases.entry.discountKindOf', { name: item.name })}
            value={line.discountKind}
            onChange={(event) => {
              onChange(at('discount'), {
                discountKind: event.target.value === 'amount' ? 'amount' : 'percent',
              });
            }}
            className="h-9 w-12 rounded-l-none border-l-0 px-1"
          >
            <option value="percent">%</option>
            <option value="amount">₹</option>
          </Select>
        </span>
        {noGst ? (
          <span className="flex h-9 items-center justify-end px-1 text-label text-muted">
            {t('purchases.entry.noGst')}
          </span>
        ) : (
          <Select
            {...bind(at('rate'))}
            aria-label={label('rate')}
            className="h-9 px-1.5 tabular-nums"
            value={line.rate}
            onChange={(event) => {
              onChange(at('rate'), { rate: event.target.value });
            }}
          >
            {line.rate === '' && <option value="">{t('purchases.entry.chooseRate')}</option>}
            {rates.map((rate) => (
              <option key={rate} value={String(rate)}>
                {gstRateText(rate)}
              </option>
            ))}
          </Select>
        )}
        <span className="flex h-9 items-center justify-end truncate font-medium tabular-nums">
          {priced === null ? '—' : formatPaise(priced.totalPaise)}
        </span>
      </div>

      {priced !== null && stock !== null && (
        <p className="flex flex-wrap items-center gap-x-3 text-label tabular-nums text-muted">
          <span>
            {t('purchases.entry.adds', { quantity: stockText(t, stock, item.stockUnit) })}
          </span>
          <span>
            {t('purchases.entry.costEach', {
              amount: formatPaise(priced.costPerStockUnitPaise),
              unit,
            })}
          </span>
          {sellsFor !== null && (
            <span className="inline-flex items-center gap-1 rounded-md bg-warning-soft px-2 py-0.5 font-medium text-warning">
              <TriangleAlert aria-hidden="true" className="size-3.5" />
              {t(beforeGst ? 'purchases.entry.aboveSelling' : 'purchases.entry.aboveSellingPlain', {
                price: formatPaise(sellsFor),
              })}
            </span>
          )}
        </p>
      )}

      {line.prices !== null && (
        <div
          role="group"
          aria-label={t('purchases.entry.newPricesOf', { name: item.name })}
          className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg bg-surface-muted px-3 py-2"
        >
          <span className="mr-auto text-label font-medium">
            {t('purchases.entry.newPrices', { unit })}
          </span>
          <span className="flex items-center gap-2">
            <span aria-hidden="true" className="text-label text-muted">
              {t('purchases.entry.fields.mrp')}
            </span>
            <Input {...price('mrp')} />
          </span>
          <span className="flex items-center gap-2">
            <span aria-hidden="true" className="text-label text-muted">
              {t('purchases.entry.fields.sellingPrice')}
            </span>
            <Input {...price('sellingPrice')} />
          </span>
          <Button
            size="sm"
            variant="ghost"
            aria-label={t('purchases.entry.keepPricesOf', { name: item.name })}
            onClick={() => {
              onChange(at('sellingPrice'), { prices: null });
            }}
          >
            {t('purchases.entry.keepPrices')}
          </Button>
        </div>
      )}

      {wrong.map((field) => (
        <p key={field} id={errorId(at(field))} className="text-label text-danger">
          {field !== 'item' && (
            <span className="font-medium">{t(`purchases.entry.fields.${field}`)}: </span>
          )}
          {errorText(at(field), errors[at(field)])}
        </p>
      ))}
    </li>
  );
}
