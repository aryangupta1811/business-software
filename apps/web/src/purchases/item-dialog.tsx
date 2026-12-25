import type { ItemView } from '@business-software/shared';
import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Kbd } from '../components/ui/kbd';
import { useCategories, useItemsContext, useUnits } from '../items/api';
import { ItemEditor } from '../items/item-editor';
import { QueryGate } from '../items/query-gate';

/**
 * The item page's own form over a purchase entry, for goods the shop buys for the first time
 * (design §8). A native `<dialog>` (ADR 0026), as wide as the form needs; Esc closes it.
 */
export function ItemDialog({
  open,
  barcode,
  onCreated,
  onClose,
}: {
  open: boolean;
  /** The scanned code no item had. */
  barcode: string | undefined;
  onCreated: (item: ItemView) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      className="m-auto max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-lg bg-background px-6 pt-6 text-foreground shadow-card"
    >
      {open && (
        <>
          <header className="mb-4 flex items-center justify-between gap-3">
            <h2 id={titleId} className="text-section font-semibold">
              {t('items.newTitle')}
            </h2>
            <Kbd aria-hidden="true">Esc</Kbd>
          </header>
          <Editor barcode={barcode} onCreated={onCreated} />
        </>
      )}
    </dialog>
  );
}

function Editor({
  barcode,
  onCreated,
}: {
  barcode: string | undefined;
  onCreated: (item: ItemView) => void;
}) {
  const context = useItemsContext();
  const categories = useCategories();
  const units = useUnits();
  return (
    <QueryGate queries={[context, categories, units]}>
      {() =>
        context.data && (
          <ItemEditor
            context={context.data}
            categories={categories.data ?? []}
            units={units.data ?? []}
            barcode={barcode}
            onCreated={onCreated}
          />
        )
      }
    </QueryGate>
  );
}
