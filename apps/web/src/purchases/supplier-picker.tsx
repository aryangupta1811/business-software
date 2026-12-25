import type { SupplierView } from '@business-software/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { suppliersQuery } from './api';
import { Combobox } from './combobox';
import { useSettled } from './use-settled';

/**
 * Finds a supplier by name, phone or GSTIN. The box shows the picked name; typing in it again
 * lets go of that supplier. With `onAdd`, the last result adds what was typed as a new one.
 */
export function SupplierPicker({
  picked,
  text,
  onText,
  onPick,
  onAdd,
  onDone,
  ...input
}: {
  /** Whether `text` is the picked supplier's name. */
  picked: boolean;
  text: string;
  onText: (text: string) => void;
  onPick: (supplier: SupplierView) => void;
  onAdd?: (name: string) => void;
  /** Enter with a supplier already picked. */
  onDone?: () => void;
} & Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'onFocus' | 'children' | 'onKeyDown'>) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // As a filter it is mostly left alone, so nothing is asked before the cursor is in it.
  const [visited, setVisited] = useState(false);
  const wanted = text.trim();
  const newest = useRef(wanted);
  useEffect(() => {
    newest.current = wanted;
  }, [wanted]);
  const settled = useSettled(text);
  const found = useQuery({ ...suppliersQuery(settled), enabled: visited && !picked });
  // Results for an earlier text must never be picked by a quick Enter.
  const current = !picked && settled === wanted;
  const results = current ? (found.data ?? []) : [];
  const offersAdd = onAdd !== undefined && current && wanted !== '' && found.isSuccess;

  function take(index: number) {
    const supplier = results[index];
    if (supplier !== undefined) onPick(supplier);
    else if (offersAdd) onAdd(wanted);
  }

  /** Enter before the results came: a single match is meant, more than one is for the person. */
  async function settleNow() {
    const list = await queryClient.query(suppliersQuery(wanted)).catch(() => []);
    const [first] = list;
    if (first !== undefined && list.length === 1 && newest.current === wanted) onPick(first);
  }

  return (
    <>
      <Combobox
        {...input}
        onFocus={() => {
          setVisited(true);
        }}
        text={text}
        onText={onText}
        listLabel={t('suppliers.results')}
        options={[
          ...results.map((supplier) => ({
            key: supplier.id,
            content: (
              <>
                <span className="min-w-0 truncate font-medium">{supplier.name}</span>
                <span className="shrink-0 text-label tabular-nums text-muted">
                  {supplier.gstin ?? supplier.phone ?? ''}
                </span>
              </>
            ),
          })),
          ...(offersAdd
            ? [
                {
                  key: 'add',
                  content: (
                    <span className="flex min-w-0 items-center gap-2 font-medium text-accent">
                      <Plus aria-hidden="true" className="size-4 shrink-0" />
                      <span className="truncate">{t('suppliers.addNamed', { name: wanted })}</span>
                    </span>
                  ),
                },
              ]
            : []),
        ]}
        onPick={take}
        onEnter={(_, highlighted) => {
          if (picked) onDone?.();
          else if (highlighted !== null) take(highlighted);
          else if (wanted !== '') void settleNow();
        }}
      />
      {found.isError && !picked && (
        <p role="status" className="text-label text-danger">
          {t('suppliers.searchFailed')}
        </p>
      )}
    </>
  );
}
