import type { Paise, PurchaseDraft, PurchaseView } from '@business-software/shared';
import { ApiError, apiRequest } from '../api/client';
import { sendStockChange } from '../items/stock-form';
import { fieldOf, type EntryErrors, type PurchaseEntry } from './entry';

/** A lost answer is asked again twice more, after a short pause, as a sale's is. */
const ATTEMPTS = 3;
const RETRY_DELAY_MS = 800;

/**
 * `POST /api/purchases`. A lost answer is sent again with the same request key, so the server
 * answers the entry it already saved. An answer, even a refusal, is final; `busy` (another
 * counter holds an item) waits as asked and tries once more.
 */
export async function savePurchase(
  body: PurchaseDraft,
  retryDelayMs = RETRY_DELAY_MS,
): Promise<PurchaseView> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await sendStockChange(() => apiRequest<PurchaseView>('POST', '/api/purchases', body));
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'network') || attempt >= ATTEMPTS) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }
}

/** Why a save didn't happen, and the fields it is about. */
export type Refusal = { errors: EntryErrors } & (
  | { kind: 'total_mismatch'; calculatedPaise: Paise | null }
  | { kind: 'item_changed'; itemId: string }
  | {
      kind:
        | 'fields'
        | 'duplicate_bill'
        | 'prices_forbidden'
        | 'forbidden'
        | 'not_found'
        | 'item_archived'
        | 'supplier_archived'
        | 'key_reused'
        | 'busy'
        | 'network'
        | 'failed';
    }
);

export function refusalOf(error: unknown, entry: PurchaseEntry): Refusal {
  if (!(error instanceof ApiError)) return { kind: 'failed', errors: {} };
  const { code, detail, fields } = error;
  const itemId = typeof detail.itemId === 'string' ? detail.itemId : null;
  const onSupplier = typeof detail.supplierId === 'string';
  const linesOf = (field: string, value: string, wanted: (index: number) => boolean) =>
    Object.fromEntries(
      entry.lines
        .filter((_, index) => wanted(index))
        .map((line) => [`${line.key}.${field}`, value]),
    );
  const itemLines = (value: string) =>
    itemId === null
      ? {}
      : linesOf('item', value, (index) => entry.lines[index]?.item.id === itemId);
  const pricedLines = (value: string) =>
    linesOf('sellingPrice', value, (index) => {
      const line = entry.lines[index];
      return (
        line !== undefined && line.prices !== null && (itemId === null || line.item.id === itemId)
      );
    });

  const found: EntryErrors = {};
  for (const [path, value] of Object.entries(fields)) {
    const field = fieldOf(entry, path);
    if (field !== null) found[field] ??= value;
  }
  if (Object.keys(found).length > 0) return { kind: 'fields', errors: found };

  switch (code) {
    case 'duplicate_bill':
      return { kind: code, errors: { billNumber: code } };
    case 'future_date':
      return { kind: 'fields', errors: { billDate: code } };
    case 'total_mismatch':
      return {
        kind: code,
        calculatedPaise: typeof detail.calculatedPaise === 'number' ? detail.calculatedPaise : null,
        errors: { billTotal: code },
      };
    case 'item_changed':
      return itemId === null
        ? { kind: 'failed', errors: {} }
        : { kind: code, itemId, errors: pricedLines(code) };
    case 'forbidden': {
      const errors = pricedLines(code);
      return { kind: Object.keys(errors).length > 0 ? 'prices_forbidden' : code, errors };
    }
    case 'not_found':
      return { kind: code, errors: onSupplier ? { supplier: 'gone' } : itemLines('gone') };
    case 'archived':
      return onSupplier
        ? { kind: 'supplier_archived', errors: { supplier: code } }
        : { kind: 'item_archived', errors: itemLines(code) };
    case 'key_reused':
    case 'busy':
    case 'network':
      return { kind: code, errors: {} };
    default:
      return { kind: 'failed', errors: {} };
  }
}
