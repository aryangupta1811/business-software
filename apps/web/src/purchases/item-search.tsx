import { formatPaise, type ItemRow } from '@business-software/shared';
import { useQuery } from '@tanstack/react-query';
import { Plus, Search } from 'lucide-react';
import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { parseEntry } from '../billing/open-bill';
import { Button } from '../components/ui/button';
import { Kbd } from '../components/ui/kbd';
import { itemSearchQuery } from './api';
import { Combobox } from './combobox';
import type { NotFound } from './item-dialog';
import { OWN_SCAN } from './use-entry-scan';
import { BARCODE, type useItemFinder } from './use-item-finder';
import { useSettled } from './use-settled';

const MIN_SEARCH = 2;

/** "Scan or search to add" under the lines. */
export function ItemSearch({
  finder,
  canAddItem,
  onAddItem,
  onEmptyEnter,
  error,
  ...input
}: {
  finder: ReturnType<typeof useItemFinder>;
  /** `items.manage`: an unknown code offers a new item. */
  canAddItem: boolean;
  onAddItem: (notFound: NotFound) => void;
  /** Enter with nothing typed: the lines are done. */
  onEmptyEnter: () => void;
  error: string | undefined;
} & Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'children' | 'onKeyDown'>) {
  const { t } = useTranslation();
  const { text, setText, notice, find } = finder;
  const { query } = parseEntry(text.trim());
  const settled = useSettled(query);
  const found = useQuery({
    ...itemSearchQuery(settled),
    enabled: settled.length >= MIN_SEARCH,
  });
  const rows = settled === query && settled.length >= MIN_SEARCH ? (found.data ?? []) : [];

  function submit(typed: string, picked: ItemRow | null, clicked = false) {
    if (typed.trim() === '') {
      onEmptyEnter();
      return;
    }
    // The box is ready for the next scan at once; a refused code must not run into it.
    setText('');
    find(typed, picked, clicked);
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="relative">
        <Combobox
          {...input}
          {...OWN_SCAN}
          aria-label={t('purchases.entry.search')}
          aria-keyshortcuts="F2"
          placeholder={t('purchases.entry.searchHint')}
          className="h-11 px-10"
          text={text}
          onText={setText}
          listLabel={t('purchases.entry.results')}
          options={rows.map((row) => ({
            key: row.id,
            content: (
              <>
                <span className="min-w-0 truncate">
                  {row.name}
                  {row.hindiName !== null && (
                    <span className="ml-2 text-muted">{row.hindiName}</span>
                  )}
                </span>
                <span className="shrink-0 tabular-nums text-muted">
                  {row.code !== null && <span className="mr-3">{row.code}</span>}
                  {formatPaise(row.sellingPrice)}
                </span>
              </>
            ),
          }))}
          onPick={(index) => {
            submit(text, rows[index] ?? null, true);
          }}
          onEnter={(typed, highlighted) => {
            submit(typed, highlighted === null ? null : (rows[highlighted] ?? null));
          }}
        >
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted"
          />
          <Kbd aria-hidden="true" className="absolute top-1/2 right-3 -translate-y-1/2">
            F2
          </Kbd>
        </Combobox>
      </div>
      {error !== undefined && (
        <p id={input['aria-describedby']} className="text-label text-danger">
          {error}
        </p>
      )}
      <div role="status" className="flex min-h-6 flex-wrap items-center gap-3 text-label">
        {notice !== null && (
          <span className={notice.kind === 'several' ? 'text-muted' : 'text-danger'}>
            {t(`purchases.entry.notices.${notice.kind}`, notice)}
          </span>
        )}
        {notice?.kind === 'unknown' && canAddItem && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              // "Maggi" could be a code too, but a word without a digit is a name.
              const isCode = BARCODE.test(notice.text) && /\d/.test(notice.text);
              onAddItem(isCode ? { barcode: notice.text } : { name: notice.text });
            }}
          >
            <Plus aria-hidden="true" />
            {t('purchases.entry.addItem')}
          </Button>
        )}
      </div>
    </div>
  );
}
