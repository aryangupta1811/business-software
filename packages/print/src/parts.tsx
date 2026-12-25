// The parts a bill and a credit note have in common (P1.15, P1.16): the shop, the buyer, the tax
// tables, the round-off and the big total. They read only what both documents save, so neither
// can drift from the other. Class names only, never `style=`: the page's CSP refuses it.
import {
  formatPaise,
  stateByCode,
  type BillBuyerView,
  type BillDetailView,
  type BillLineView,
  type PrintSize,
} from '@business-software/shared';
import type { ReactNode } from 'react';
import { amount, formatDateTime, formatRate } from './format.js';
import { LABELS, type Labels } from './labels.js';
import { amountInWords } from './words.js';

export interface RenderOptions {
  size: PrintSize;
  /** An ISO moment: when this copy was printed again. Absent on the first print (`02` #33). */
  reprintedAt?: string | null;
}

/** What the shared parts need of a line: a bill's and a credit note's both have it. */
export type PaperLine = Pick<
  BillLineView,
  | 'itemName'
  | 'itemHindiName'
  | 'unit'
  | 'hsn'
  | 'rateBasisPoints'
  | 'taxablePaise'
  | 'cgstPaise'
  | 'sgstPaise'
  | 'igstPaise'
  | 'totalPaise'
>;

/** What the shared parts need of the document itself. */
export type Paper = Pick<
  BillDetailView,
  | 'document'
  | 'seller'
  | 'tax'
  | 'placeOfSupplyStateCode'
  | 'taxablePaise'
  | 'cgstPaise'
  | 'sgstPaise'
  | 'igstPaise'
  | 'roundOffPaise'
  | 'language'
> & { lines: PaperLine[] };

export interface Context<Doc extends Paper = Paper> {
  doc: Doc;
  labels: Labels;
  /** A tax invoice: tax is shown line by line and in the summary. */
  showTax: boolean;
  /**
   * `02` #24 asks for the HSN on every line of a regular business's bill. A bill of supply
   * prints the HSN its items carry (the requirements are silent); a plain bill never does.
   */
  showHsn: boolean;
  /** The seller's and the buyer's GSTIN: not on a plain bill. */
  showGstin: boolean;
  reprintedAt: string | null;
}

export function contextOf<Doc extends Paper>(doc: Doc, options: RenderOptions): Context<Doc> {
  return {
    doc,
    labels: LABELS[doc.language],
    showTax: doc.document === 'tax_invoice',
    showHsn: doc.document !== 'bill',
    showGstin: doc.document !== 'bill',
    reprintedAt: options.reprintedAt ?? null,
  };
}

/** The class that picks the stylesheet's rules for a paper size. */
export const sizeClass = (size: PrintSize): string => (size === 'a4' ? 'a4' : `s${size}`);

// ---- Tax, added up ----

interface Sum {
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
}
type TaxedLine = Sum & Pick<PaperLine, 'rateBasisPoints' | 'hsn'>;
export type RateRow = Sum & { rateBasisPoints: number };
export type HsnRow = RateRow & { hsn: string };

const ZERO: Sum = { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 0 };

function add(sum: Sum, line: Sum): Sum {
  return {
    taxablePaise: sum.taxablePaise + line.taxablePaise,
    cgstPaise: sum.cgstPaise + line.cgstPaise,
    sgstPaise: sum.sgstPaise + line.sgstPaise,
    igstPaise: sum.igstPaise + line.igstPaise,
    totalPaise: sum.totalPaise + line.totalPaise,
  };
}

/** The saved lines added up per rate, lowest first: the tax table of a receipt. */
export function taxByRate(lines: readonly TaxedLine[]): RateRow[] {
  const rows = new Map<number, Sum>();
  for (const line of lines) {
    rows.set(line.rateBasisPoints, add(rows.get(line.rateBasisPoints) ?? ZERO, line));
  }
  return [...rows]
    .map(([rateBasisPoints, sum]) => ({ rateBasisPoints, ...sum }))
    .sort((a, b) => a.rateBasisPoints - b.rateBasisPoints);
}

/** The same per HSN code and rate (the GSTR-1 HSN table's shape): A4's tax summary. */
export function taxByHsn(lines: readonly TaxedLine[]): HsnRow[] {
  const rows = new Map<string, HsnRow>();
  for (const line of lines) {
    const key = `${String(line.rateBasisPoints)}/${line.hsn}`;
    const row = rows.get(key) ?? { ...ZERO, rateBasisPoints: line.rateBasisPoints, hsn: line.hsn };
    rows.set(key, { ...row, ...add(row, line) });
  }
  return [...rows.values()].sort(
    (a, b) => a.rateBasisPoints - b.rateBasisPoints || a.hsn.localeCompare(b.hsn),
  );
}

// ---- Words ----

export function itemName(line: PaperLine, ctx: Context): string {
  return ctx.doc.language === 'hi' && line.itemHindiName !== null
    ? line.itemHindiName
    : line.itemName;
}

export const unitName = (unit: string, labels: Labels): string => labels.units[unit] ?? unit;

function stateName(code: string): string {
  const state = stateByCode(code);
  return state === undefined ? code : `${state.name} (${code})`;
}

/** The state half of GST is called UTGST in a Union Territory without a legislature. */
export function stateTax(doc: Paper): 'SGST' | 'UTGST' {
  return stateByCode(doc.placeOfSupplyStateCode)?.utgst === true ? 'UTGST' : 'SGST';
}

function signed(paise: number): string {
  return `${paise > 0 ? '+' : ''}${amount(paise)}`;
}

function address(parts: readonly (string | null)[]): string {
  return parts.filter((part) => part !== null && part !== '').join(' ');
}

// ---- Who sold, and to whom ----

/** What the header reads, so that a statement, which has no lines or tax, can have one too. */
type HeaderContext = Pick<Context, 'labels' | 'showGstin'> & { doc: Pick<Paper, 'seller'> };

export function Header({ ctx }: { ctx: HeaderContext }): ReactNode {
  const { seller } = ctx.doc;
  const { labels } = ctx;
  return (
    <header className="shop">
      <h1 className="shop-name">{seller.businessName}</h1>
      {address([seller.address, seller.pinCode]) !== '' && (
        <p>{address([seller.address, seller.pinCode])}</p>
      )}
      {ctx.showGstin && seller.gstin !== null && <p>GSTIN: {seller.gstin}</p>}
      {(seller.phone ?? '') !== '' && (
        <p>
          {labels.phone}: {seller.phone}
        </p>
      )}
      {seller.drugLicence !== null && (
        <p>
          {labels.drugLicence}: {seller.drugLicence}
        </p>
      )}
      {seller.fssai !== null && <p>FSSAI: {seller.fssai}</p>}
    </header>
  );
}

export function Reprint({ ctx }: { ctx: Context }): ReactNode {
  if (ctx.reprintedAt === null) return null;
  return (
    <p className="reprint">
      <strong>{ctx.labels.reprint}</strong> <span>{formatDateTime(ctx.reprintedAt).date}</span>
    </p>
  );
}

/** The document's number, date and so on, one name and value a row. */
export function Meta({ rows }: { rows: readonly (readonly [string, string])[] }): ReactNode {
  return (
    <dl className="meta">
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Buyer({ ctx, buyer }: { ctx: Context; buyer: BillBuyerView }): ReactNode {
  const place = address([buyer.address, buyer.pinCode]);
  return (
    <section className="buyer">
      <h3>{ctx.labels.billedTo}</h3>
      <p className="buyer-name">{buyer.name}</p>
      {buyer.legalName !== null && buyer.legalName !== buyer.name && <p>{buyer.legalName}</p>}
      {place !== '' && <p>{place}</p>}
      {buyer.stateCode !== null && <p>{stateName(buyer.stateCode)}</p>}
      {ctx.showGstin && buyer.gstin !== null && <p>GSTIN: {buyer.gstin}</p>}
    </section>
  );
}

export function PlaceOfSupply({ ctx }: { ctx: Context }): ReactNode {
  if (!ctx.showTax || ctx.doc.tax !== 'igst') return null;
  return (
    <p className="supply">
      {ctx.labels.placeOfSupply}: {stateName(ctx.doc.placeOfSupplyStateCode)}
    </p>
  );
}

// ---- Tax tables and totals ----

/** The HSN and GST rate under a receipt line. */
export function HsnLine({ ctx, line }: { ctx: Context; line: PaperLine }): ReactNode {
  if (!ctx.showHsn || line.hsn === '') return null;
  return (
    <div className="fine">
      <span>HSN {line.hsn}</span>
      {ctx.showTax && <span>GST {formatRate(line.rateBasisPoints)}</span>}
    </div>
  );
}

export function ReceiptTaxRows({ ctx }: { ctx: Context }): ReactNode {
  const { doc, labels } = ctx;
  return (
    <section className="taxes">
      <div className="row">
        <span>{labels.taxableValue}</span>
        <span>{amount(doc.taxablePaise)}</span>
      </div>
      {taxByRate(doc.lines).map((row) => (
        <div className="trow" key={row.rateBasisPoints}>
          <span className="tbase">
            {formatRate(row.rateBasisPoints)}: {amount(row.taxablePaise)}
          </span>
          {doc.tax === 'igst' ? (
            <span>
              IGST {formatRate(row.rateBasisPoints)} {amount(row.igstPaise)}
            </span>
          ) : (
            <>
              <span>
                CGST {formatRate(row.rateBasisPoints / 2)} {amount(row.cgstPaise)}
              </span>
              <span>
                {stateTax(doc)} {formatRate(row.rateBasisPoints / 2)} {amount(row.sgstPaise)}
              </span>
            </>
          )}
        </div>
      ))}
      <div className="row strong">
        <span>{labels.totalTax}</span>
        <span>{amount(doc.cgstPaise + doc.sgstPaise + doc.igstPaise)}</span>
      </div>
    </section>
  );
}

/** A4's tax columns: their headings, and one line's amounts under them. */
export function A4TaxHeads({ ctx }: { ctx: Context }): ReactNode {
  if (!ctx.showTax) return null;
  const igst = ctx.doc.tax === 'igst';
  return (
    <>
      <th>{igst ? 'IGST' : 'CGST'}</th>
      {!igst && <th>{stateTax(ctx.doc)}</th>}
      <th>{ctx.labels.total}</th>
    </>
  );
}

export function A4TaxCells({ ctx, line }: { ctx: Context; line: PaperLine }): ReactNode {
  if (!ctx.showTax) return null;
  const igst = ctx.doc.tax === 'igst';
  return (
    <>
      <td>
        {amount(igst ? line.igstPaise : line.cgstPaise)}
        <small> {formatRate(igst ? line.rateBasisPoints : line.rateBasisPoints / 2)}</small>
      </td>
      {!igst && (
        <td>
          {amount(line.sgstPaise)}
          <small> {formatRate(line.rateBasisPoints / 2)}</small>
        </td>
      )}
      <td>{amount(line.totalPaise)}</td>
    </>
  );
}

export function A4TaxSummary({ ctx }: { ctx: Context }): ReactNode {
  const { doc, labels } = ctx;
  if (!ctx.showTax) return null;
  const igst = doc.tax === 'igst';
  return (
    <section className="summary">
      <h3>{labels.taxSummary}</h3>
      <table>
        <thead>
          <tr>
            <th className="left">HSN</th>
            <th>{labels.rate}</th>
            <th>{labels.taxable}</th>
            <th>{igst ? 'IGST' : 'CGST'}</th>
            {!igst && <th>{stateTax(doc)}</th>}
          </tr>
        </thead>
        <tbody>
          {taxByHsn(doc.lines).map((row) => (
            <tr key={`${String(row.rateBasisPoints)}/${row.hsn}`}>
              <td className="left">{row.hsn}</td>
              <td>{formatRate(row.rateBasisPoints)}</td>
              <td>{amount(row.taxablePaise)}</td>
              <td>{amount(igst ? row.igstPaise : row.cgstPaise)}</td>
              {!igst && <td>{amount(row.sgstPaise)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** A4's taxable value and tax rows in the totals box. */
export function A4TaxTotals({ ctx }: { ctx: Context }): ReactNode {
  const { doc, labels } = ctx;
  if (!ctx.showTax) return null;
  return (
    <>
      <div className="row">
        <span>{labels.taxableValue}</span>
        <span>{amount(doc.taxablePaise)}</span>
      </div>
      {doc.tax === 'igst' ? (
        <div className="row">
          <span>IGST</span>
          <span>{amount(doc.igstPaise)}</span>
        </div>
      ) : (
        <>
          <div className="row">
            <span>CGST</span>
            <span>{amount(doc.cgstPaise)}</span>
          </div>
          <div className="row">
            <span>{stateTax(doc)}</span>
            <span>{amount(doc.sgstPaise)}</span>
          </div>
        </>
      )}
    </>
  );
}

/** The round-off, when there is one, and the amount the paper is about. */
export function GrandTotal({
  ctx,
  label,
  paise,
}: {
  ctx: Context;
  label: string;
  paise: number;
}): ReactNode {
  return (
    <>
      {ctx.doc.roundOffPaise !== 0 && (
        <div className="row">
          <span>{ctx.labels.roundOff}</span>
          <span>{signed(ctx.doc.roundOffPaise)}</span>
        </div>
      )}
      <div className="row grand">
        <span>{label}</span>
        <span>{formatPaise(paise)}</span>
      </div>
    </>
  );
}

/** How the money moved, one mode a row; `children` are the bill's change rows. */
export function ModeRows({
  title,
  names,
  rows,
  children,
}: {
  title: string;
  names: Record<string, string>;
  rows: readonly { mode: string; amountPaise: number; reference: string | null }[];
  children?: ReactNode;
}): ReactNode {
  return (
    <section className="payments">
      <h3>{title}</h3>
      {rows.map((row, index) => (
        <div className="row" key={index}>
          <span>
            {names[row.mode] ?? row.mode}
            {row.reference !== null && <small> {row.reference}</small>}
          </span>
          <span>{amount(row.amountPaise)}</span>
        </div>
      ))}
      {children}
    </section>
  );
}

export function AmountInWords({ ctx, paise }: { ctx: Context; paise: number }): ReactNode {
  return (
    <p className="words">
      <strong>{ctx.labels.amountInWords}:</strong> {amountInWords(paise, ctx.doc.language)}
    </p>
  );
}

export function Signature({ ctx }: { ctx: Context }): ReactNode {
  return (
    <div className="signature">
      <p>
        {ctx.labels.forBusiness} {ctx.doc.seller.businessName}
      </p>
      <p className="sign-line">{ctx.labels.signatory}</p>
    </div>
  );
}
