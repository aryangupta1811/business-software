// Purchase entries (P2.1, design `docs/plans/2026-12-25-p2.1-purchases-design.md`; Module 04).
// The numbers of one supplier's bill: what it adds up to, its GST, and what each item cost.
import {
  discountOff,
  divideHalfUp,
  taxOn,
  type Bill,
  type Discount,
  type TaxAmounts,
  type TaxScheme,
} from './gst.js';
import type { Paise } from './money.js';

/** `04` #6: how far the supplier's printed total may be from the calculated one. */
export const MAX_PURCHASE_ROUND_OFF_PAISE = 100;

export interface PurchaseLineInput {
  /** What was paid for, in the pack or unit it was bought in; free goods aren't counted here. */
  quantityThousandths: number;
  /** For one of that pack or unit. */
  unitCostPaise: Paise;
  discount?: Discount | undefined;
  rateBasisPoints: number;
  /** Everything that arrived, free goods too, in thousandths of the item's stock unit. */
  stockQuantity: number;
}

export interface PurchaseInput {
  /** The buying business's: only a regular one claims GST back, so only its costs leave GST out. */
  scheme: TaxScheme;
  tax: Bill['tax'];
  /** Whether the bill's prices, other charges too, already have GST in them. */
  pricesIncludeTax: boolean;
  lines: readonly PurchaseLineInput[];
  /** Freight and similar (`04` #5). */
  otherCharges: { amountPaise: Paise; rateBasisPoints: number } | null;
  /** As printed on the supplier's bill. */
  billTotalPaise: Paise;
}

export interface PricedPurchaseLine extends TaxAmounts {
  discountPaise: Paise;
  /** What the average cost takes in, spread over free goods too (`04` #4, #13). */
  costPerStockUnitPaise: Paise;
}

/** The totals include the other charges; `totalPaise` is the lines' and charges' sum. */
export interface PricedPurchase extends Omit<TaxAmounts, 'totalPaise'> {
  lines: PricedPurchaseLine[];
  otherCharges: TaxAmounts | null;
  calculatedPaise: Paise;
  /** Printed total minus calculated. */
  roundOffPaise: Paise;
  /** False: the entry can't be saved until a line or the total is corrected. */
  matches: boolean;
}

/** Which GST a supplier's bill carries; without a GSTIN they can't charge any. */
export function purchaseTaxKind(input: {
  supplierGstin: string | null;
  supplierStateCode: string;
  branchStateCode: string;
}): Bill['tax'] {
  if (input.supplierGstin === null) return 'none';
  return input.supplierStateCode === input.branchStateCode ? 'cgst-sgst' : 'igst';
}

function whole(value: number, min: number, what: string): bigint {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new RangeError(`${what} must be a whole number from ${String(min)}: ${String(value)}`);
  }
  return BigInt(value);
}

function paise(value: bigint, what: string): Paise {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new RangeError(`${what} is too large to count in paise`);
  return number;
}

/**
 * Prices a supplier's bill. The screen shows it while typing and the server works it out again
 * at saving, so both always agree. Each line's GST is rounded once, as on a sale.
 */
export function pricePurchase(input: PurchaseInput): PricedPurchase {
  if (input.lines.length === 0) throw new RangeError('A purchase needs at least one line');

  const amounts = (net: bigint, rateBasisPoints: number, what: string): TaxAmounts => {
    const rate = whole(rateBasisPoints, 0, `${what} GST rate`);
    const { taxable, cgst, sgst, igst } = taxOn(net, rate, input.pricesIncludeTax, input.tax);
    return {
      taxablePaise: paise(taxable, what),
      cgstPaise: paise(cgst, what),
      sgstPaise: paise(sgst, what),
      igstPaise: paise(igst, what),
      totalPaise: paise(taxable + cgst + sgst + igst, what),
    };
  };

  const lines = input.lines.map((line, index): PricedPurchaseLine => {
    const what = `Line ${String(index + 1)}`;
    const quantity = whole(line.quantityThousandths, 1, `${what} quantity`);
    const stock = whole(line.stockQuantity, 1, `${what} stock quantity`);
    const gross = divideHalfUp(quantity * whole(line.unitCostPaise, 0, `${what} cost`), 1_000n);
    const discount = discountOff(line.discount, gross, `${what} discount`, index + 1);
    const priced = amounts(gross - discount, line.rateBasisPoints, what);
    const value = input.scheme === 'regular' ? priced.taxablePaise : priced.totalPaise;
    return {
      ...priced,
      discountPaise: paise(discount, what),
      costPerStockUnitPaise: paise(divideHalfUp(BigInt(value) * 1_000n, stock), `${what} cost`),
    };
  });
  const otherCharges =
    input.otherCharges === null
      ? null
      : amounts(
          whole(input.otherCharges.amountPaise, 0, 'Other charges'),
          input.otherCharges.rateBasisPoints,
          'Other charges',
        );

  const parts: TaxAmounts[] = otherCharges === null ? lines : [...lines, otherCharges];
  const sum = (key: keyof TaxAmounts) =>
    paise(
      parts.reduce((total, part) => total + BigInt(part[key]), 0n),
      'The total',
    );
  const calculatedPaise = sum('totalPaise');
  const roundOffPaise = input.billTotalPaise - calculatedPaise;
  return {
    lines,
    otherCharges,
    taxablePaise: sum('taxablePaise'),
    cgstPaise: sum('cgstPaise'),
    sgstPaise: sum('sgstPaise'),
    igstPaise: sum('igstPaise'),
    calculatedPaise,
    roundOffPaise,
    matches: Math.abs(roundOffPaise) <= MAX_PURCHASE_ROUND_OFF_PAISE,
  };
}
