import type { ItemView } from '@business-software/shared';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Kbd } from '../components/ui/kbd';
import { useModal } from '../components/ui/use-modal';
import { useCategories, useItemsContext, useUnits } from '../items/api';
import { ItemEditor } from '../items/item-editor';
import { QueryGate } from '../items/query-gate';

/** What the search didn't find: a scanned code no item has, or a name. */
export type NotFound = { barcode: string } | { name: string };

const NAME = 'input[name="name"]';

/** For the first time it opens: the form waits for its lists, and comes after the box. */
const startAtName = (form: HTMLElement | null) => {
  form?.querySelector<HTMLInputElement>(NAME)?.focus();
};

/**
 * The item page's own form over a purchase entry, for goods the shop buys for the first time
 * (design §8). A native `<dialog>` (ADR 0026), as wide as the form needs; Esc closes it.
 */
export function ItemDialog({
  adding,
  onCreated,
  onClose,
}: {
  /** Null while it is closed. */
  adding: NotFound | null;
  onCreated: (item: ItemView) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dialog = useModal(adding !== null, NAME);
  const titleId = useId();
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      className="m-auto max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-lg bg-background px-6 pt-6 text-foreground shadow-card"
    >
      {adding !== null && (
        <>
          <header className="mb-4 flex items-center justify-between gap-3">
            <h2 id={titleId} className="text-section font-semibold">
              {t('items.newTitle')}
            </h2>
            <Kbd aria-hidden="true">Esc</Kbd>
          </header>
          <Editor adding={adding} onCreated={onCreated} />
        </>
      )}
    </dialog>
  );
}

function Editor({ adding, onCreated }: { adding: NotFound; onCreated: (item: ItemView) => void }) {
  const context = useItemsContext();
  const categories = useCategories();
  const units = useUnits();
  return (
    <QueryGate queries={[context, categories, units]}>
      {() =>
        context.data && (
          <div ref={startAtName}>
            <ItemEditor
              context={context.data}
              categories={categories.data ?? []}
              units={units.data ?? []}
              {...adding}
              onCreated={onCreated}
            />
          </div>
        )
      }
    </QueryGate>
  );
}
