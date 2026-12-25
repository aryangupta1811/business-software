// Taking goods back from a bill (P1.16; `02` #15, #37-#42; ADR 0051): the requests, and what the
// Return items box works out while the cashier types. All money comes from the shared
// `priceCreditNote` and `refundSplit`, which the server checks the refund with.
import {
  creditNoteDraftSchema,
  fieldErrors,
  isBuiltInUnit,
  priceCreditNote,
  refundSplit,
  stockQuantityProblem,
  type CreditNoteDraft,
  type CreditNoteView,
  type FieldErrors,
  type RestMode,
  type ReturnableLine,
  type ReturnOptionsView,
  type ReturnReason,
} from '@business-software/shared';
import { apiRequest } from '../api/client';
import { formatQuantity, parseQuantity } from '../items/item-form';

const path = (billId: string, end: string) => `/api/bills/${encodeURIComponent(billId)}/${end}`;

export const getReturnOptions = (billId: string) =>
  apiRequest<ReturnOptionsView>('GET', path(billId, 'return-options'));

export const saveReturn = (billId: string, draft: CreditNoteDraft) =>
  apiRequest<CreditNoteView>('POST', path(billId, 'credit-notes'), draft);

/** The quantities as typed, by the bill's line number; a line that isn't here is blank. */
export type Quantities = Readonly<Partial<Record<number, string>>>;

export interface ReturnForm {
  quantities: Quantities;
  /** The lines whose "back on the shelf" tick was taken off. */
  damaged: readonly number[];
  reason: ReturnReason | '';
  note: string;
  mode: RestMode;
  reference: string;
}

export const leftOf = (line: ReturnableLine): number =>
  line.quantityThousandths - line.returnedThousandths;

export type QuantityProblem = 'invalid' | 'whole_units_only' | 'too_many';

/** A typed quantity in thousandths (blank is 0), or why it can't come back. */
export function readQuantity(line: ReturnableLine, typed: string): number | QuantityProblem {
  if (typed.trim() === '') return 0;
  const quantity = parseQuantity(typed);
  if (quantity === null) return 'invalid';
  if (quantity === 0) return 0;
  // An owner's own unit is a pack, so whole: the rule the bill was sold by (`lineQuantityProblem`).
  const problem = stockQuantityProblem(isBuiltInUnit(line.unit) ? line.unit : 'pack', quantity);
  if (problem !== null) return problem;
  return quantity > leftOf(line) ? 'too_many' : quantity;
}

const asTyped = (quantity: number) => (quantity === 0 ? '' : formatQuantity(quantity));

/** One more or one less, never below nothing or above what is left. */
export function stepQuantity(line: ReturnableLine, typed: string, by: 1 | -1): string {
  const now = readQuantity(line, typed);
  const from = typeof now === 'number' ? now : now === 'too_many' ? leftOf(line) : 0;
  return asTyped(Math.min(Math.max(from + by * 1_000, 0), leftOf(line)));
}

export function everythingLeft(lines: readonly ReturnableLine[]): Quantities {
  return Object.fromEntries(
    lines.filter((line) => leftOf(line) > 0).map((line) => [line.lineNo, asTyped(leftOf(line))]),
  );
}

/** What is coming back, by line number; null while a quantity can't be read. */
function returning(
  lines: readonly ReturnableLine[],
  quantities: Quantities,
): Map<number, number> | null {
  const back = new Map<number, number>();
  for (const line of lines) {
    const quantity = readQuantity(line, quantities[line.lineNo] ?? '');
    if (typeof quantity !== 'number') return null;
    if (quantity > 0) back.set(line.lineNo, quantity);
  }
  return back;
}

export interface MoneyBack {
  refundPaise: number;
  udhaarPaise: number;
  /** Left for the cashier to give, or to keep as an advance. */
  restPaise: number;
  /** What each returned line is worth, by line number. */
  lines: ReadonlyMap<number, number>;
}

/** The refund for what is typed; null while a quantity can't be read. */
export function moneyBack(options: ReturnOptionsView, quantities: Quantities): MoneyBack | null {
  const back = returning(options.lines, quantities);
  if (back === null) return null;
  if (back.size === 0) return { refundPaise: 0, udhaarPaise: 0, restPaise: 0, lines: new Map() };
  const { refundPaise, lines } = priceCreditNote(options.lines, back);
  return {
    refundPaise,
    ...refundSplit({ ...options, refundPaise }),
    lines: new Map(lines.map((line) => [line.lineNo, line.totalPaise])),
  };
}

/** The request, or the fields to correct (`lines`, `reason`, `note`, `reference`). */
export function returnDraft(
  options: ReturnOptionsView,
  form: ReturnForm,
  requestKey: string,
): { draft: CreditNoteDraft } | { errors: FieldErrors } {
  const back = returning(options.lines, form.quantities);
  const money = moneyBack(options, form.quantities);
  if (back === null || money === null) return { errors: { lines: 'invalid' } };
  if (back.size === 0) return { errors: { lines: 'required' } };
  if (form.reason === '') return { errors: { reason: 'choose' } };
  const restMode = money.restPaise > 0 ? form.mode : null;
  const checked = creditNoteDraftSchema.safeParse({
    requestKey,
    lines: [...back].map(([lineNo, quantityThousandths]) => ({
      lineNo,
      quantityThousandths,
      toShelf: !form.damaged.includes(lineNo),
    })),
    reason: form.reason,
    note: form.reason === 'other' ? form.note : null,
    restMode,
    reference: restMode === 'upi' || restMode === 'card' ? form.reference : null,
    shownRefundPaise: money.refundPaise,
  });
  return checked.success ? { draft: checked.data } : { errors: fieldErrors(checked.error) };
}

// ---- After the numbers were loaded again ----

/** The typed quantities, brought down to what is left now. */
export function keepWithinLeft(
  lines: readonly ReturnableLine[],
  quantities: Quantities,
): Quantities {
  return Object.fromEntries(
    lines
      .filter((line) => quantities[line.lineNo] !== undefined)
      .map((line) => {
        const typed = quantities[line.lineNo] ?? '';
        const tooMany = readQuantity(line, typed) === 'too_many';
        return [line.lineNo, tooMany ? asTyped(leftOf(line)) : typed];
      }),
  );
}

/** The lines, as they are now, that have something else left than before. */
export function changedLines(
  before: readonly ReturnableLine[],
  after: readonly ReturnableLine[],
): ReturnableLine[] {
  const left = new Map(before.map((line) => [line.lineNo, leftOf(line)]));
  return after.filter((line) => leftOf(line) !== left.get(line.lineNo));
}
