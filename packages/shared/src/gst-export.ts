// The GST summary for the shop's accountant (P1.17, design
// `docs/plans/2026-12-25-p1.17-gst-export-design.md`; `02` #18). It only adds up paise saved with
// bills and credit notes: nothing here multiplies a value by a rate, so no figure can differ from
// a printed one.
import { z } from 'zod';
import { daysInMonth, isoMonth } from './attendance.js';
import type { GstStatus } from './business.js';
import { isValidGstin } from './fields.js';
import type { TaxAmounts } from './gst.js';
import type { BillDocument } from './invoice.js';
import type { Paise } from './money.js';
import { isBuiltInUnit, type BuiltInUnit } from './units.js';

// ---- The period and the request ----

/** Shops with a turnover up to ₹5 crore may file every quarter (the QRMP scheme). */
export const GST_SPANS = ['month', 'quarter'] as const;
export type GstSpan = (typeof GST_SPANS)[number];

/** `?gstin=none`: bills made without a GSTIN. */
export const NO_GSTIN = 'none';

/** `GET /api/gst/summary` and `POST /api/gst/export`. */
export const gstExportQuerySchema = z.strictObject({
  month: isoMonth(),
  span: z.enum(GST_SPANS, { error: 'invalid' }).default('month'),
  /** A return is filed per GSTIN; left out: the one of the computer's own branch. */
  gstin: z
    .string({ error: 'invalid' })
    .refine((value) => value === NO_GSTIN || isValidGstin(value), { error: 'invalid' })
    .optional(),
});
export type GstExportQuery = z.infer<typeof gstExportQuerySchema>;

/** The first and last day of the month, or of the quarter it is in. */
export function gstPeriod(month: string, span: GstSpan): { from: string; to: string } {
  if (span === 'month')
    return { from: `${month}-01`, to: `${month}-${String(daysInMonth(month))}` };
  const year = month.slice(0, 4);
  // Quarters of the financial year (April to March) are calendar quarters too.
  const first = Math.floor((Number(month.slice(5)) - 1) / 3) * 3 + 1;
  const at = (number: number) => `${year}-${String(number).padStart(2, '0')}`;
  const last = at(first + 2);
  return { from: `${at(first)}-01`, to: `${last}-${String(daysInMonth(last))}` };
}

// ---- Which table of GSTR-1 a line goes in (design section 4) ----

/**
 * Rule 59(4)(a)(ii): a bill to another state is listed on its own when it is over ₹1 lakh
 * (₹2.5 lakh until July 2024, before this app).
 */
export const B2CL_OVER_PAISE = 10_000_000;

/** Tables 4, 5, 7, 8 and twice 9B, by the names the GST portal's tools use. */
export type GstSection = 'b2b' | 'b2cl' | 'b2cs' | 'nil' | 'cdnr' | 'cdnur';

/** What decides the table, all of it saved with the bill. A credit note goes by its bill's. */
export interface GstSectionInput {
  source: 'bill' | 'credit_note';
  /** The buyer's GSTIN is on the bill. */
  registered: boolean;
  /** The bill carries IGST. */
  interState: boolean;
  /** The bill's printed total is over `B2CL_OVER_PAISE`. */
  large: boolean;
  rateBasisPoints: number;
}

export function gstSection(line: GstSectionInput): GstSection {
  if (line.rateBasisPoints === 0) return 'nil';
  if (line.registered) return line.source === 'bill' ? 'b2b' : 'cdnr';
  if (line.interState && line.large) return line.source === 'bill' ? 'b2cl' : 'cdnur';
  // Table 7 is "net of debit notes and credit notes".
  return 'b2cs';
}

/** The GST portal's unit codes. It has none for a foot; the owner's own units are "others" too. */
const UNIT_CODES: Partial<Record<BuiltInUnit, string>> = {
  kg: 'KGS',
  g: 'GMS',
  litre: 'LTR',
  ml: 'MLT',
  piece: 'PCS',
  box: 'BOX',
  dozen: 'DOZ',
  pack: 'PAC',
  bag: 'BAG',
  metre: 'MTR',
  pair: 'PRS',
};

/** Services, HSN 99…, have no unit and no quantity in Table 12. */
export const NO_UNIT = 'NA';

export function gstUnitCode(unit: string, hsn: string): string {
  if (hsn.startsWith('99')) return NO_UNIT;
  return (isBuiltInUnit(unit) ? UNIT_CODES[unit] : undefined) ?? 'OTH';
}

// ---- Adding up ----

/** Bill lines, or credit note lines, of tax invoices that agree in everything but the amounts. */
export interface GstLineGroup extends GstSectionInput, TaxAmounts {
  placeOfSupplyStateCode: string;
  hsn: string;
  /** As printed on the line. */
  unit: string;
  quantityThousandths: number;
}

/** The period's bills, or credit notes, of one kind of bill, added up from the documents. */
export interface GstDocumentTotals extends TaxAmounts {
  source: 'bill' | 'credit_note';
  /** The bill's kind; a credit note's is its bill's. */
  document: BillDocument;
  count: number;
  roundOffPaise: Paise;
  /** What customers paid, or were refunded: total + round-off. */
  grandTotalPaise: Paise;
}

/** Table 7. Below zero when more came back than was sold. */
export interface GstSmallRow extends TaxAmounts {
  placeOfSupplyStateCode: string;
  rateBasisPoints: number;
}

/** Table 8, one row for each kind of buyer. */
export interface GstNilRow {
  interState: boolean;
  registered: boolean;
  amountPaise: Paise;
}

/** Table 12. */
export interface GstHsnRow extends TaxAmounts {
  hsn: string;
  unitCode: string;
  rateBasisPoints: number;
  quantityThousandths: number;
}

export interface GstReport {
  /**
   * `b2cs` and `nil` have their credit notes taken off already; `cdnr` and `cdnur` are the credit
   * notes of `b2b` and `b2cl`, above zero.
   */
  sections: Record<GstSection, TaxAmounts>;
  b2cs: GstSmallRow[];
  nil: GstNilRow[];
  hsnB2b: GstHsnRow[];
  hsnB2c: GstHsnRow[];
  /** Tax invoices less their credit notes. */
  taxInvoices: GstNet;
  /** Bills of supply and plain bills, which carry no GST, less their credit notes. */
  otherBills: GstNet;
}

export interface GstNet extends TaxAmounts {
  bills: number;
  creditNotes: number;
  roundOffPaise: Paise;
  grandTotalPaise: Paise;
}

const AMOUNTS = ['taxablePaise', 'cgstPaise', 'sgstPaise', 'igstPaise', 'totalPaise'] as const;

export const noAmounts = (): TaxAmounts => ({
  taxablePaise: 0,
  cgstPaise: 0,
  sgstPaise: 0,
  igstPaise: 0,
  totalPaise: 0,
});

type Writable<T> = { -readonly [Key in keyof T]: T[Key] };

/** Adds `amounts` to `totals`, or takes them off (`sign` −1). */
export function addAmounts(totals: Writable<TaxAmounts>, amounts: TaxAmounts, sign: 1 | -1 = 1) {
  for (const key of AMOUNTS) totals[key] += sign * amounts[key];
}

export function sameAmounts(a: TaxAmounts, b: TaxAmounts): boolean {
  return AMOUNTS.every((key) => a[key] === b[key]);
}

/** The row for `key`, made by `create` the first time. */
function rowFor<Row>(rows: Map<string, Row>, key: string, create: () => Row): Row {
  const row = rows.get(key) ?? create();
  rows.set(key, row);
  return row;
}

/** Rows in the order of their keys, whose numbers are written to equal lengths. */
function inKeyOrder<Row>(rows: Map<string, Row>): Row[] {
  return [...rows].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row);
}

const rateKey = (basisPoints: number) => String(basisPoints).padStart(5, '0');

function netOf(documents: readonly GstDocumentTotals[]): GstNet {
  const net = { ...noAmounts(), bills: 0, creditNotes: 0, roundOffPaise: 0, grandTotalPaise: 0 };
  for (const total of documents) {
    const sign = total.source === 'bill' ? 1 : -1;
    addAmounts(net, total, sign);
    net.roundOffPaise += sign * total.roundOffPaise;
    net.grandTotalPaise += sign * total.grandTotalPaise;
    net[total.source === 'bill' ? 'bills' : 'creditNotes'] += total.count;
  }
  return net;
}

/**
 * Every table of the summary. `lines` are added up from bill and credit note lines, `documents`
 * from the bills and credit notes themselves, cancelled bills in neither. The two must agree to
 * the paisa: if they don't, something is wrong with the data and this throws, because no file is
 * better than a wrong return.
 */
export function gstReport(
  lines: readonly GstLineGroup[],
  documents: readonly GstDocumentTotals[],
): GstReport {
  const sections: GstReport['sections'] = {
    b2b: noAmounts(),
    b2cl: noAmounts(),
    b2cs: noAmounts(),
    nil: noAmounts(),
    cdnr: noAmounts(),
    cdnur: noAmounts(),
  };
  const small = new Map<string, GstSmallRow>();
  const nil = [false, true].flatMap((interState) =>
    [true, false].map((registered) => ({ interState, registered, amountPaise: 0 })),
  );
  const hsn = { b2b: new Map<string, GstHsnRow>(), b2c: new Map<string, GstHsnRow>() };
  const added = noAmounts();

  for (const line of lines) {
    const section = gstSection(line);
    const sign = line.source === 'bill' ? 1 : -1;
    addAmounts(added, line, sign);
    // The credit notes' own tables show them above zero.
    addAmounts(sections[section], line, section === 'cdnr' || section === 'cdnur' ? 1 : sign);

    const { placeOfSupplyStateCode, rateBasisPoints, registered, interState } = line;
    if (section === 'b2cs') {
      const key = `${placeOfSupplyStateCode}|${rateKey(rateBasisPoints)}`;
      const create = () => ({ placeOfSupplyStateCode, rateBasisPoints, ...noAmounts() });
      addAmounts(rowFor(small, key, create), line, sign);
    }
    if (section === 'nil') {
      for (const row of nil) {
        if (row.interState === interState && row.registered === registered) {
          row.amountPaise += sign * line.totalPaise;
        }
      }
    }

    const unitCode = gstUnitCode(line.unit, line.hsn);
    const row = rowFor(
      registered ? hsn.b2b : hsn.b2c,
      `${line.hsn}|${unitCode}|${rateKey(rateBasisPoints)}`,
      () => ({
        hsn: line.hsn,
        unitCode,
        rateBasisPoints,
        quantityThousandths: 0,
        ...noAmounts(),
      }),
    );
    addAmounts(row, line, sign);
    if (unitCode !== NO_UNIT) row.quantityThousandths += sign * line.quantityThousandths;
  }

  const taxInvoices = netOf(documents.filter((total) => total.document === 'tax_invoice'));
  if (!sameAmounts(added, taxInvoices)) {
    throw new Error('The GST summary does not add up: the lines differ from their bills');
  }
  return {
    sections,
    b2cs: inKeyOrder(small),
    nil,
    hsnB2b: inKeyOrder(hsn.b2b),
    hsnB2c: inKeyOrder(hsn.b2c),
    taxInvoices,
    otherBills: netOf(documents.filter((total) => total.document !== 'tax_invoice')),
  };
}

// ---- What the page gets ----

/** Table 13: an unbroken run of numbers, so `total` is always last − first + 1. */
export interface GstDocumentRun {
  source: 'bill' | 'credit_note';
  from: string;
  to: string;
  total: number;
  cancelled: number;
}

export interface GstRegistration {
  /** Null: branches and bills without one. */
  gstin: string | null;
  branchNames: string[];
}

export interface GstPurchaseTotals {
  /** Supplier bills entered in the period and not cancelled in it. */
  bills: number;
  /** Bills of an earlier period cancelled in this one: they are taken off the amounts. */
  cancelled: number;
  /** Entered while the shop was a regular GST business, which may claim the GST back (`04` #13). */
  claimable: TaxAmounts;
  notClaimable: TaxAmounts;
}

/** `GET /api/gst/summary`. */
export interface GstSummaryView {
  from: string;
  to: string;
  /** False while the period's last day isn't over: more bills can come. */
  finished: boolean;
  /** The GSTIN these figures are for. */
  gstin: string | null;
  /** Every GSTIN of the shop's branches and of the period's bills. */
  registrations: GstRegistration[];
  gstStatus: GstStatus;
  /** Whether GSTR-1's tables apply: a regular business now, or any tax invoice in the period. */
  filesReturn: boolean;
  report: GstReport;
  documents: GstDocumentRun[];
  purchases: GstPurchaseTotals;
}
