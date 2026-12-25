// Returns and credit notes (P1.16 PR 2, design
// `docs/plans/2026-12-25-p1.16-cancel-and-returns-design.md`; `02` #15, #37-#42; ADR 0051).
// A credit note never re-prices anything: it is a share of the amounts saved with the bill.
import { z } from 'zod';
import { optionalText, uuid } from './fields.js';
import { divideHalfUp } from './gst.js';
import { financialYear, invoiceNumber, type BillDocument } from './invoice.js';
import type { Paise } from './money.js';
import type { BillBuyerView, BillDetailView, BillLanguage, BillSellerView } from './printing.js';
import { stockQuantityProblem } from './stock.js';
import { isBuiltInUnit } from './units.js';

/** `02` #42. */
export const RETURN_REASONS = ['changed_mind', 'faulty', 'wrong_item', 'other'] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];

/** How a refund is given: `udhaar` comes off the balance, `advance` is kept for the next bill. */
export const REFUND_MODES = ['cash', 'upi', 'card', 'udhaar', 'advance'] as const;
export type RefundMode = (typeof REFUND_MODES)[number];

/** The cashier's choice for what is left after the bill's udhaar (`02` #38). */
export const REST_MODES = ['cash', 'upi', 'card', 'advance'] as const;
export type RestMode = (typeof REST_MODES)[number];

// ---- The amounts (design section 4) ----

/** A saved bill line, and how much of it has come back so far. */
export interface CreditableLine {
  lineNo: number;
  quantityThousandths: number;
  returnedThousandths: number;
  /** What the line took out of stock; null for a service. */
  stockQuantity: number | null;
  taxablePaise: Paise;
  cgstPaise: Paise;
  sgstPaise: Paise;
  igstPaise: Paise;
}

export interface CreditAmounts {
  taxablePaise: Paise;
  cgstPaise: Paise;
  sgstPaise: Paise;
  igstPaise: Paise;
  totalPaise: Paise;
}

export interface CreditedLine extends CreditAmounts {
  lineNo: number;
  quantityThousandths: number;
  stockQuantity: number | null;
}

export interface PricedCreditNote extends CreditAmounts {
  lines: CreditedLine[];
  /** Up to 99 paise either way: the difference of two roundings, not one. */
  roundOffPaise: Paise;
  /** Whole rupees: total + round-off. */
  refundPaise: Paise;
}

const AMOUNTS = ['taxablePaise', 'cgstPaise', 'sgstPaise', 'igstPaise'] as const;

/** The part of `amount` that has come back once `returned` of `quantity` has. */
function share(amount: number, returned: number, quantity: number): number {
  return Number(divideHalfUp(BigInt(amount) * BigInt(returned), BigInt(quantity)));
}

function toRupee(paise: number): number {
  return Number(divideHalfUp(BigInt(paise), 100n)) * 100;
}

/**
 * What a credit note is worth. `lines` are all of the bill's lines, because the refund's rounding
 * follows the whole bill; `returning` is the quantity coming back now, by line number. Every
 * amount is the running share after this return minus the running share before it, so however the
 * goods come back, the credit notes of a fully returned bill add up to the bill exactly. Throws a
 * RangeError for a quantity the bill doesn't have left: the caller checks first.
 */
export function priceCreditNote(
  lines: readonly CreditableLine[],
  returning: ReadonlyMap<number, number>,
): PricedCreditNote {
  const known = new Set(lines.map((line) => line.lineNo));
  if (returning.size === 0 || [...returning.keys()].some((lineNo) => !known.has(lineNo))) {
    throw new RangeError('A credit note needs lines of its bill');
  }
  const note = { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 0 };
  const credited: CreditedLine[] = [];
  let before = 0;
  for (const line of lines) {
    const { quantityThousandths: sold, returnedThousandths: earlier } = line;
    before += AMOUNTS.reduce((sum, key) => sum + share(line[key], earlier, sold), 0);
    const back = returning.get(line.lineNo);
    if (back === undefined) continue;
    if (!Number.isSafeInteger(back) || back <= 0 || back > sold - earlier) {
      throw new RangeError(`Line ${String(line.lineNo)} can't return ${String(back)}`);
    }
    const part = (amount: number) =>
      share(amount, earlier + back, sold) - share(amount, earlier, sold);
    const amounts = {
      taxablePaise: part(line.taxablePaise),
      cgstPaise: part(line.cgstPaise),
      sgstPaise: part(line.sgstPaise),
      igstPaise: part(line.igstPaise),
    };
    const totalPaise = AMOUNTS.reduce((sum, key) => sum + amounts[key], 0);
    credited.push({
      lineNo: line.lineNo,
      quantityThousandths: back,
      stockQuantity: line.stockQuantity === null ? null : part(line.stockQuantity),
      ...amounts,
      totalPaise,
    });
    for (const key of AMOUNTS) note[key] += amounts[key];
    note.totalPaise += totalPaise;
  }
  const refundPaise = toRupee(before + note.totalPaise) - toRupee(before);
  return { ...note, lines: credited, roundOffPaise: refundPaise - note.totalPaise, refundPaise };
}

/**
 * Where a refund goes (`02` #38): first off what this bill still has on udhaar, never more than
 * the customer owes now; the rest is the cashier's choice.
 */
export function refundSplit(input: {
  refundPaise: Paise;
  /** What the bill put on udhaar, and what its earlier credit notes took off again. */
  billUdhaarPaise: Paise;
  creditedUdhaarPaise: Paise;
  /** The customer's balance now: above 0 they owe. 0 for a bill without a customer. */
  balancePaise: Paise;
}): { udhaarPaise: Paise; restPaise: Paise } {
  const open = Math.min(input.billUdhaarPaise - input.creditedUdhaarPaise, input.balancePaise);
  const udhaarPaise = Math.min(input.refundPaise, Math.max(0, open));
  return { udhaarPaise, restPaise: input.refundPaise - udhaarPaise };
}

// ---- When and where (`02` #39-#41) ----

/** CGST Act section 34(2): 30 November after the end of the bill's financial year. */
export function creditNoteDeadline(billDate: string): string {
  return `${String(Number(financialYear(billDate).slice(0, 4)) + 1)}-11-30`;
}

export type CreditNoteBlock = 'cancelled' | 'other_branch' | 'all_returned' | 'too_late';

/** Why goods of a bill can't be returned now, or null. */
export function creditNoteBlock(bill: {
  cancelled: boolean;
  sameBranch: boolean;
  allReturned: boolean;
  /** `bill` is a shop without GST: it has no last date. */
  document: BillDocument;
  billDate: string;
  today: string;
}): CreditNoteBlock | null {
  if (bill.cancelled) return 'cancelled';
  if (!bill.sameBranch) return 'other_branch';
  if (bill.allReturned) return 'all_returned';
  if (bill.document !== 'bill' && bill.today > creditNoteDeadline(bill.billDate)) return 'too_late';
  return null;
}

/**
 * Why a quantity of a bill line can't come back, or null: whole ones where only whole ones are
 * sold. A unit that isn't built in is the owner's own pack, so whole (as in `lineQuantityProblem`).
 */
export function returnQuantityProblem(
  unit: string,
  quantityThousandths: number,
): 'invalid' | 'whole_units_only' | null {
  return stockQuantityProblem(isBuiltInUnit(unit) ? unit : 'pack', quantityThousandths);
}

/** `ABC/26-27/C42`: a series of its own per branch and year, as GST asks. */
export function creditNoteNumber(input: {
  label: string | null;
  financialYear: string;
  sequence: number;
}): string {
  return invoiceNumber({ ...input, series: 'C' });
}

// ---- The request ----

const paise = () => z.int({ error: 'invalid' }).min(0, { error: 'invalid' });

/** `POST /api/bills/:id/credit-notes`: one key per attempt, sent again on a retry. */
export const creditNoteDraftSchema = z
  .strictObject({
    requestKey: uuid(),
    lines: z
      .array(
        z.strictObject({
          lineNo: z.int({ error: 'invalid' }).min(1, { error: 'invalid' }),
          /** In the bill line's own unit. */
          quantityThousandths: z.int({ error: 'invalid' }).min(1, { error: 'too_small' }),
          /** False: damaged, so it is written off as soon as it is back. Ignored for a service. */
          toShelf: z.boolean({ error: 'invalid' }),
        }),
      )
      .min(1, { error: 'required' })
      .max(500, { error: 'too_many' }),
    reason: z.enum(RETURN_REASONS, { error: 'invalid' }),
    note: optionalText(200),
    /** Null when the whole refund comes off the bill's udhaar. */
    restMode: z.enum(REST_MODES, { error: 'invalid' }).nullable(),
    /** The UPI or card refund's own number. */
    reference: optionalText(40),
    /** What the screen said would be refunded: a different answer is refused, not saved. */
    shownRefundPaise: paise(),
  })
  .superRefine((draft, context) => {
    const issue = (path: (string | number)[], message: string) => {
      context.addIssue({ code: 'custom', path, message });
    };
    const seen = new Set<number>();
    draft.lines.forEach((line, index) => {
      if (seen.has(line.lineNo)) issue(['lines', index, 'lineNo'], 'duplicate');
      seen.add(line.lineNo);
    });
    if (draft.reason === 'other' && draft.note === null) issue(['note'], 'required');
    if (draft.reference !== null && draft.restMode !== 'upi' && draft.restMode !== 'card') {
      issue(['reference'], 'invalid');
    }
  });
export type CreditNoteDraft = z.infer<typeof creditNoteDraftSchema>;

// ---- What the routes answer ----

/** One bill line in the Return items box: enough for `priceCreditNote` to show the refund live. */
export interface ReturnableLine extends CreditableLine {
  itemName: string;
  itemHindiName: string | null;
  /** The bill line's unit: only whole ones come back where only whole ones are sold. */
  unit: string;
}

/** `GET /api/bills/:id/return-options` (`billing.return`): what the Return items box opens with. */
export interface ReturnOptionsView {
  billId: string;
  billNumber: string;
  /** Why nothing can be returned now; null when it can. */
  block: CreditNoteBlock | null;
  lines: ReturnableLine[];
  /** For `refundSplit`; all 0 for a bill without a customer. */
  billUdhaarPaise: Paise;
  creditedUdhaarPaise: Paise;
  balancePaise: Paise;
  /** Only a bill with a customer can keep the rest as an advance. */
  hasCustomer: boolean;
}

export interface CreditNoteLineView extends CreditAmounts {
  /** The line's number on the bill. */
  lineNo: number;
  itemName: string;
  itemHindiName: string | null;
  unit: string;
  hsn: string;
  rateBasisPoints: number;
  quantityThousandths: number;
}

/**
 * What `POST /api/bills/:id/credit-notes` and `GET /api/credit-notes/:id` answer, and what the
 * print template draws. The seller, buyer and tax kind are the bill's own copies.
 */
export interface CreditNoteView extends CreditAmounts {
  id: string;
  number: string;
  billId: string;
  billNumber: string;
  billDate: string;
  document: BillDocument;
  businessDate: string;
  /** ISO 8601. */
  createdAt: string;
  /** The name or username of the login; null if it has neither (never an email). */
  cashierName: string | null;
  seller: BillSellerView;
  buyer: BillBuyerView | null;
  tax: BillDetailView['tax'];
  placeOfSupplyStateCode: string;
  reason: ReturnReason;
  note: string | null;
  lines: CreditNoteLineView[];
  roundOffPaise: Paise;
  refundPaise: Paise;
  refunds: { mode: RefundMode; amountPaise: Paise; reference: string | null }[];
  language: BillLanguage;
  footerNote: string | null;
}

/** A bill's credit notes, oldest first, in `GET /api/bills/:id`. */
export interface CreditNoteSummary {
  id: string;
  number: string;
  businessDate: string;
  refundPaise: Paise;
}
