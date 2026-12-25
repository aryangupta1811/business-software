import type { ItemRow, ItemView } from '@business-software/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { parseEntry } from '../billing/open-bill';
import { itemByBarcode, itemSearchQuery, readItem } from './api';
import { useScanDone } from './use-entry-scan';

/** What a scanner reads (the API's own rule for a barcode). */
export const BARCODE = /^[!-~]{4,48}$/;

type Notice =
  | { kind: 'unknown'; text: string }
  | { kind: 'several'; text: string }
  | { kind: 'archived' | 'service'; name: string }
  | { kind: 'failed'; text: string };

export interface FoundItem {
  item: ItemView;
  packId: string | null;
  /** From a `3*` in front of the code or the name. */
  quantityThousandths: number | null;
  /** A code says which pack it is; a name doesn't. */
  scanned: boolean;
}

/**
 * Finds the items a scan or a search means, one after the other, so quick scans land in the
 * order they were made. What can't go on a purchase (a service, an archived item) is said
 * instead.
 */
export function useItemFinder(onFound: (found: FoundItem) => void) {
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const queue = useRef(Promise.resolve());
  const scanDone = useScanDone();

  const take = (found: FoundItem) => {
    const { item } = found;
    if (item.kind === 'service') setNotice({ kind: 'service', name: item.name });
    else if (item.archived) setNotice({ kind: 'archived', name: item.name });
    else {
      setNotice(null);
      onFound(found);
    }
  };

  /** Back into the box, unless the person has typed on. */
  const putBack = (typed: string) => {
    setText((current) => (current === '' ? typed : current));
  };

  async function look(typed: string, picked: ItemRow | null, clicked: boolean): Promise<void> {
    const { quantityThousandths, query } = parseEntry(typed.trim());
    if (query === '') return;
    try {
      // An exact code wins over whatever the list highlights, but not over a click.
      const match = !clicked && BARCODE.test(query) ? await itemByBarcode(query) : null;
      if (match !== null) {
        await scanDone();
        take({ ...match, quantityThousandths, scanned: true });
        return;
      }
      let row = picked;
      if (row === null) {
        // Nobody has seen these results, so only a single one can be meant.
        const rows = await queryClient.query(itemSearchQuery(query));
        if (rows.length > 1) {
          setNotice({ kind: 'several', text: query });
          putBack(typed);
          return;
        }
        row = rows[0] ?? null;
      }
      if (row === null) {
        setNotice({ kind: 'unknown', text: query });
        return;
      }
      const item = await readItem(row.id);
      await scanDone();
      take({ item, packId: null, quantityThousandths, scanned: false });
    } catch {
      setNotice({ kind: 'failed', text: query });
      putBack(typed);
    }
  }

  return {
    take,
    text,
    setText,
    notice,
    clearNotice: () => {
      setNotice(null);
    },
    find: (typed: string, picked: ItemRow | null = null, clicked = false) => {
      queue.current = queue.current.then(() => look(typed, picked, clicked));
    },
  };
}
