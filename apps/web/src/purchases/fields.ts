import type { KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useFieldError } from '../lib/field-error';

/** What every box of the entry gets: its name, its error's id, and where its keys go. */
export interface FieldBinding {
  'data-field': string;
  'data-invalid'?: true;
  'aria-invalid'?: true;
  'aria-describedby'?: string;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}
export type Bind = (field: string) => FieldBinding;

export const errorId = (field: string): string => `purchase-error-${field}`;

// Fields the app already has words for (`errors.fields.*`), under the names it has them by.
const SHARED_WORDS: Partial<Record<string, string>> = {
  free: 'quantity',
  cost: 'unitCost',
  chargesAmount: 'unitCost',
  billTotal: 'unitCost',
  amount: 'unitCost',
};

/** The words for a field's error code: this screen's own, or the app's. */
export function useEntryErrorText(): (
  field: string,
  code: string | undefined,
) => string | undefined {
  const { t, i18n } = useTranslation();
  const shared = useFieldError();
  return (field, code) => {
    if (code === undefined) return undefined;
    const name = field.split('.').at(-1) ?? field;
    const own = `purchases.errors.${name}.${code}`;
    return i18n.exists(own) ? t(own as never) : shared(SHARED_WORDS[name] ?? name, code);
  };
}
