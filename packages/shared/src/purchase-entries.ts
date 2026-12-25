// What the purchase routes take and answer (P2.1, design
// `docs/plans/2026-12-25-p2.1-purchases-design.md`; Module 04 #1-#15). Error messages are codes
// the web app translates (ADR 0036). The numbers are worked out in `purchases.ts`.
import { z } from 'zod';
import { discountSchema, MAX_BILL_PAISE } from './billing.js';
import { branchScope, isValidGstin, optionalPhone, optionalText, text, uuid } from './fields.js';
import type { Bill, TaxAmounts } from './gst.js';
import { MAX_PAISE, packPrice } from './items.js';
import type { Paise } from './money.js';
import { calendarDate } from './printing.js';
import { isStateCode } from './states.js';
import { DEFAULT_DUE_DAYS, MAX_DUE_DAYS } from './udhaar.js';
import type { BuiltInUnit } from './units.js';

const paise = () =>
  z
    .int({ error: 'invalid' })
    .min(0, { error: 'too_small' })
    .max(MAX_BILL_PAISE, { error: 'too_big' });
const itemPrice = () => paise().max(MAX_PAISE, { error: 'too_big' });
const thousandths = (min: number) =>
  z
    .int({ error: 'invalid' })
    .min(min, { error: 'too_small' })
    .max(1_000_000_000_000, { error: 'too_big' });
const rate = () =>
  z.int({ error: 'invalid' }).min(0, { error: 'invalid' }).max(10_000, { error: 'invalid' });
const version = () => z.int({ error: 'invalid' }).min(1, { error: 'invalid' });

// ---- Suppliers (`04` #1) ----

const supplierShape = {
  name: text(100),
  phone: optionalPhone(),
  gstin: optionalText(15)
    .transform((value) => (value === null ? null : value.toUpperCase()))
    .refine((value) => value === null || isValidGstin(value), { error: 'invalid' }),
  /** Must agree with the GSTIN when there is one; it decides CGST + SGST or IGST. */
  stateCode: z
    .string({ error: 'required' })
    .refine((code) => isStateCode(code), { error: 'invalid' }),
  creditDays: z
    .int({ error: 'invalid' })
    .min(0, { error: 'too_small' })
    .max(MAX_DUE_DAYS, { error: 'too_big' })
    .default(DEFAULT_DUE_DAYS),
};

function supplierRules(
  value: { gstin: string | null; stateCode: string },
  context: z.core.$RefinementCtx,
): void {
  if (value.gstin !== null && value.gstin.slice(0, 2) !== value.stateCode) {
    context.addIssue({ code: 'custom', path: ['stateCode'], message: 'gstin_state' });
  }
}

/** `POST /api/suppliers`. */
export const supplierSchema = z.strictObject(supplierShape).superRefine(supplierRules);
export type SupplierInput = z.infer<typeof supplierSchema>;

/** `PUT /api/suppliers/:id`: all of it, with the version it was read at (409 `stale`). */
export const supplierUpdateSchema = z
  .strictObject({ ...supplierShape, version: version() })
  .superRefine(supplierRules);
export type SupplierUpdateInput = z.infer<typeof supplierUpdateSchema>;

/** `GET /api/suppliers?q=&archived=true`: by name, phone or GSTIN; at most 50, by name. */
export const suppliersQuerySchema = z.strictObject({
  q: optionalText(100).optional(),
  archived: z.literal('true').optional(),
});
export type SuppliersQuery = z.infer<typeof suppliersQuerySchema>;

export interface SupplierView {
  id: string;
  name: string;
  phone: string | null;
  gstin: string | null;
  stateCode: string;
  creditDays: number;
  archived: boolean;
  version: number;
}

// ---- One supplier bill (`04` #3-#13) ----

/** `04` #8. */
export const PURCHASE_PAYMENT_MODES = ['cash', 'upi', 'bank', 'cheque'] as const;
export type PurchasePaymentMode = (typeof PURCHASE_PAYMENT_MODES)[number];

/** The first day of GST. A date before it is a typing mistake (a year typed as "26"). */
export const EARLIEST_BILL_DATE = '2017-07-01';

const purchaseLineSchema = z.strictObject({
  itemId: uuid(),
  /** Bought by this pack; null: by the item's stock unit. */
  packId: uuid().nullable(),
  quantityThousandths: thousandths(1),
  freeThousandths: thousandths(0),
  unitCostPaise: paise(),
  discount: discountSchema.optional(),
  rateBasisPoints: rate(),
  /**
   * `04` #10: the item's new prices, per stock unit. Needs `items.manage`; `itemVersion` is the
   * version the prices were read at. Left out: they stay as they are.
   */
  newPrices: z
    .strictObject({
      itemVersion: version(),
      sellingPricePaise: itemPrice(),
      mrpPaise: itemPrice().nullable(),
    })
    .optional(),
});

/** `POST /api/purchases`: one request key per entry, sent again on a retry. */
export const purchaseDraftSchema = z
  .strictObject({
    requestKey: uuid(),
    supplierId: uuid(),
    /** As printed on the supplier's bill. */
    billNumber: text(30),
    billDate: calendarDate().refine((day) => day >= EARLIEST_BILL_DATE, { error: 'too_old' }),
    pricesIncludeTax: z.boolean({ error: 'invalid' }),
    lines: z
      .array(purchaseLineSchema, { error: 'invalid' })
      .min(1, { error: 'required' })
      .max(500, { error: 'too_many' }),
    otherCharges: z.strictObject({ amountPaise: paise(), rateBasisPoints: rate() }).nullable(),
    billTotalPaise: paise(),
    /** What was paid now; the rest is on credit. */
    payments: z
      .array(
        z.strictObject({
          mode: z.enum(PURCHASE_PAYMENT_MODES, { error: 'invalid' }),
          amountPaise: paise().min(1, { error: 'too_small' }),
          reference: optionalText(40),
        }),
        { error: 'invalid' },
      )
      .max(PURCHASE_PAYMENT_MODES.length, { error: 'too_many' }),
  })
  .superRefine((draft, context) => {
    const issue = (path: (string | number)[], message: string) => {
      context.addIssue({ code: 'custom', path, message });
    };
    const modes = new Set<PurchasePaymentMode>();
    draft.payments.forEach((payment, index) => {
      if (modes.has(payment.mode)) issue(['payments', index, 'mode'], 'duplicate');
      modes.add(payment.mode);
    });
    const paid = draft.payments.reduce((sum, payment) => sum + payment.amountPaise, 0);
    if (paid > draft.billTotalPaise) issue(['payments'], 'too_big');
    // One item's prices can change once per entry, whichever of its lines says so.
    const priced = new Set<string>();
    draft.lines.forEach((line, index) => {
      if (line.newPrices === undefined) return;
      if (priced.has(line.itemId)) issue(['lines', index, 'newPrices'], 'duplicate');
      priced.add(line.itemId);
    });
  });
export type PurchaseDraft = z.infer<typeof purchaseDraftSchema>;

/**
 * Why an item can't take the new prices of a purchase line, by field (`01` #3, #16); empty when it
 * can. Its wholesale price and its packs' own prices stay, so they must still fit under the MRP.
 */
export function newPriceProblems(
  item: {
    priceIncludesTax: boolean;
    wholesalePrice: Paise | null;
    packs: readonly { size: number; sellingPrice: Paise | null; mrp: Paise | null }[];
  },
  { sellingPricePaise, mrpPaise }: { sellingPricePaise: Paise; mrpPaise: Paise | null },
): { sellingPricePaise?: string; mrpPaise?: string } {
  if (mrpPaise === 0) return { mrpPaise: 'too_small' };
  if (mrpPaise !== null) {
    if (!item.priceIncludesTax) return { mrpPaise: 'mrp_needs_inclusive_price' };
    if (sellingPricePaise > mrpPaise) return { sellingPricePaise: 'above_mrp' };
    if ((item.wholesalePrice ?? 0) > mrpPaise) return { mrpPaise: 'below_wholesale' };
  }
  for (const { size, sellingPrice, mrp } of item.packs) {
    if (sellingPrice !== null && mrp === null && mrpPaise !== null) {
      if (sellingPrice > packPrice(size, mrpPaise)) return { mrpPaise: 'below_pack_price' };
    }
    if (sellingPrice === null && mrp !== null && packPrice(size, sellingPricePaise) > mrp) {
      return { sellingPricePaise: 'above_pack_mrp' };
    }
  }
  return {};
}

/** `GET /api/purchases?q=&supplier=&from=&to=&branch=&after=`: dates are the supplier's bill dates. */
export const purchaseListQuerySchema = z
  .strictObject({
    /** Part of the bill number or the supplier's name. */
    q: optionalText(100).optional(),
    supplier: uuid().optional(),
    from: calendarDate().optional(),
    to: calendarDate().optional(),
    branch: branchScope().optional(),
    after: uuid().optional(),
  })
  .superRefine((query, context) => {
    if (query.from !== undefined && query.to !== undefined && query.from > query.to) {
      context.addIssue({ code: 'custom', path: ['to'], message: 'before_from' });
    }
  });
export type PurchaseListQuery = z.infer<typeof purchaseListQuerySchema>;

export interface PurchaseListItem {
  id: string;
  supplierName: string;
  billNumber: string;
  billDate: string;
  /** The day the stock came in. */
  businessDate: string;
  branchId: string;
  branchCode: string;
  billTotalPaise: Paise;
  /** On credit when it was saved; later payments come with P2.2. */
  unpaidPaise: Paise;
  dueDate: string | null;
  cancelled: boolean;
}

/** Newest entry first; `next` is the `after` of the following page. */
export interface PurchaseListPage {
  purchases: PurchaseListItem[];
  next: string | null;
}

export interface PurchaseLineView extends TaxAmounts {
  lineNo: number;
  itemId: string;
  itemName: string;
  itemHindiName: string | null;
  unit: string;
  hsn: string;
  quantityThousandths: number;
  freeThousandths: number;
  unitCostPaise: Paise;
  discountPaise: Paise;
  rateBasisPoints: number;
  costPerStockUnitPaise: Paise;
}

/** Why an entry can't be cancelled; there is no last day (`04` #11). */
export type PurchaseCancelBlock = 'already_cancelled' | 'other_branch';

export function purchaseCancelBlock(purchase: {
  cancelled: boolean;
  sameBranch: boolean;
}): PurchaseCancelBlock | null {
  if (purchase.cancelled) return 'already_cancelled';
  return purchase.sameBranch ? null : 'other_branch';
}

/** `POST /api/purchases/:id/cancel`. */
export const cancelPurchaseSchema = z.strictObject({ requestKey: uuid(), reason: text(200) });
export type CancelPurchaseInput = z.infer<typeof cancelPurchaseSchema>;

export interface PurchaseCancellationView {
  businessDate: string;
  /** ISO 8601. */
  cancelledAt: string;
  /** The name or username of the login; null if it has neither (never an email). */
  cancelledBy: string | null;
  reason: string;
  /** Items the cancellation left below zero, under the "warn" setting (`01` #12). */
  belowZero: { itemName: string; unit: BuiltInUnit; balanceThousandths: number }[];
}

/** `POST /api/purchases` and `GET /api/purchases/:id`. */
export interface PurchaseView extends PurchaseListItem, Omit<TaxAmounts, 'totalPaise'> {
  supplierId: string;
  supplierGstin: string | null;
  supplierStateCode: string;
  tax: Bill['tax'];
  pricesIncludeTax: boolean;
  /** ISO 8601. */
  createdAt: string;
  enteredBy: string | null;
  lines: PurchaseLineView[];
  otherCharges: (TaxAmounts & { rateBasisPoints: number }) | null;
  roundOffPaise: Paise;
  payments: { mode: PurchasePaymentMode; amountPaise: Paise; reference: string | null }[];
  cancellation: PurchaseCancellationView | null;
  /** Why it can't be cancelled; null when it can, for a caller with `purchases.cancel`. */
  cancelBlock: PurchaseCancelBlock | null;
}
