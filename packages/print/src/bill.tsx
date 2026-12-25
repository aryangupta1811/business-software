// The bill template (P1.15, design section 3): one set of React components for the receipt
// printer (80 and 58 mm) and A4, used by the browser (printing) and the worker (PDFs). It draws
// only the numbers saved with the bill (ADR 0047) and never works out GST again. It uses class
// names only, never `style=`, because the page's CSP refuses inline styles; the stylesheet for
// each size is `printCss`. React escapes everything the shop typed. What a credit note also has
// is in `parts.tsx`.
import type { BillDetailView, BillLineView } from '@business-software/shared';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { amount, formatDate, formatDateTime, formatQuantity } from './format.js';
import {
  A4TaxCells,
  A4TaxHeads,
  A4TaxSummary,
  A4TaxTotals,
  AmountInWords,
  Buyer,
  contextOf,
  GrandTotal,
  Header,
  HsnLine,
  itemName,
  Meta,
  ModeRows,
  PlaceOfSupply,
  ReceiptTaxRows,
  Reprint,
  Signature,
  sizeClass,
  unitName,
  type Context,
  type RenderOptions,
} from './parts.js';

type BillContext = Context<BillDetailView>;

type Total = 'taxableBeforeDiscountsPaise' | 'discountOffTaxablePaise' | 'grossPaise';
const sumOf = (lines: readonly BillLineView[], key: Total) =>
  lines.reduce((total, line) => total + line[key], 0);

/**
 * CGST Rule 5(1)(f): a composition business (the only one that makes a bill of supply, `00` #6)
 * says this at the top of it, in these words, whatever the bill language.
 */
const COMPOSITION_DECLARATION =
  'Composition taxable person, not eligible to collect tax on supplies';

function Title({ ctx }: { ctx: BillContext }): ReactNode {
  const { labels, doc: bill } = ctx;
  return (
    <>
      {bill.document === 'bill_of_supply' && (
        <p className="declaration">{COMPOSITION_DECLARATION}</p>
      )}
      <h2 className="title">{labels.documents[bill.document]}</h2>
      {bill.cancellation !== null && (
        <p className="cancelled">
          <strong>{labels.cancelled}</strong>{' '}
          <span>{formatDate(bill.cancellation.businessDate)}</span>
        </p>
      )}
      <Reprint ctx={ctx} />
    </>
  );
}

function BillMeta({ ctx: { labels, doc: bill } }: { ctx: BillContext }): ReactNode {
  return (
    <Meta
      rows={[
        [labels.billNo, bill.number],
        [labels.date, formatDate(bill.businessDate)],
        [labels.time, formatDateTime(bill.createdAt).time],
        ...(bill.cashierName === null ? [] : [[labels.cashier, bill.cashierName] as const]),
      ]}
    />
  );
}

/** The ways the bill was paid, and the change handed back from the cash. */
function Payments({ ctx: { doc: bill, labels } }: { ctx: BillContext }): ReactNode {
  const tendered = bill.payments.find((payment) => payment.mode === 'cash')?.tenderedPaise ?? null;
  return (
    <ModeRows title={labels.paidBy} names={labels.payment} rows={bill.payments}>
      {tendered !== null && bill.changePaise > 0 && (
        <>
          <div className="row">
            <span>{labels.cashGiven}</span>
            <span>{amount(tendered)}</span>
          </div>
          <div className="row">
            <span>{labels.change}</span>
            <span>{amount(bill.changePaise)}</span>
          </div>
        </>
      )}
    </ModeRows>
  );
}

function Footer({ ctx }: { ctx: BillContext }): ReactNode {
  const note = ctx.doc.footerNote;
  return note === null || note === '' ? null : <p className="note">{note}</p>;
}

// ---- Receipt (80 and 58 mm) ----

/**
 * A receipt shows what the customer pays for each line, tax included (owner, 2026-11-24):
 * gross less the discounts is the line's total. The taxable values are in the tax rows below.
 */
function ReceiptLine({ ctx, line }: { ctx: BillContext; line: BillLineView }): ReactNode {
  const { labels } = ctx;
  const discount = line.grossPaise - line.totalPaise;
  return (
    <div className="line">
      <div className="name">{itemName(line, ctx)}</div>
      <div className="calc">
        <span>
          {formatQuantity(line.quantityThousandths)} {unitName(line.unit, labels)} ×{' '}
          {amount(line.unitPricePaise)}
          {ctx.showTax && (
            <small> {line.priceIncludesTax ? labels.inclusive : labels.exclusive}</small>
          )}
        </span>
        <span className="amt">{amount(line.grossPaise)}</span>
      </div>
      <HsnLine ctx={ctx} line={line} />
      {discount > 0 && (
        <div className="fine">
          <span>{labels.discount}</span>
          <span>-{amount(discount)}</span>
        </div>
      )}
    </div>
  );
}

function Receipt({ ctx }: { ctx: BillContext }): ReactNode {
  const { doc: bill, labels } = ctx;
  const gross = sumOf(bill.lines, 'grossPaise');
  const discount = gross - bill.totalPaise;
  return (
    <>
      <Header ctx={ctx} />
      <Title ctx={ctx} />
      <BillMeta ctx={ctx} />
      <PlaceOfSupply ctx={ctx} />
      {bill.buyer !== null && <Buyer ctx={ctx} buyer={bill.buyer} />}
      <section className="lines">
        {bill.lines.map((line) => (
          <ReceiptLine ctx={ctx} line={line} key={line.lineNo} />
        ))}
      </section>
      <section className="totals">
        {discount > 0 && (
          <>
            <div className="row">
              <span>{labels.subtotal}</span>
              <span>{amount(gross)}</span>
            </div>
            <div className="row">
              <span>{labels.discount}</span>
              <span>-{amount(discount)}</span>
            </div>
          </>
        )}
        <GrandTotal ctx={ctx} label={labels.grandTotal} paise={bill.grandTotalPaise} />
      </section>
      {ctx.showTax && <ReceiptTaxRows ctx={ctx} />}
      <Payments ctx={ctx} />
      <Footer ctx={ctx} />
    </>
  );
}

// ---- A4 ----

function A4Table({ ctx }: { ctx: BillContext }): ReactNode {
  const { doc: bill, labels } = ctx;
  const discounted = sumOf(bill.lines, 'discountOffTaxablePaise') > 0;
  return (
    <table className="items">
      <thead>
        <tr>
          <th>#</th>
          <th className="left">{labels.item}</th>
          {ctx.showHsn && <th>HSN</th>}
          <th>{labels.qty}</th>
          <th>{labels.rate}</th>
          {discounted && <th>{labels.discount}</th>}
          <th>{ctx.showTax ? labels.taxable : labels.amount}</th>
          <A4TaxHeads ctx={ctx} />
        </tr>
      </thead>
      <tbody>
        {bill.lines.map((line) => (
          <tr key={line.lineNo}>
            <td>{line.lineNo}</td>
            <td className="left name">{itemName(line, ctx)}</td>
            {ctx.showHsn && <td>{line.hsn}</td>}
            <td>
              {formatQuantity(line.quantityThousandths)} {unitName(line.unit, labels)}
            </td>
            <td>
              {amount(line.unitPricePaise)}
              {ctx.showTax && line.priceIncludesTax && <small> {labels.inclusive}</small>}
            </td>
            {discounted && <td>{amount(line.discountOffTaxablePaise)}</td>}
            <td>{amount(line.taxablePaise)}</td>
            <A4TaxCells ctx={ctx} line={line} />
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function A4Totals({ ctx }: { ctx: BillContext }): ReactNode {
  const { doc: bill, labels } = ctx;
  const discount = sumOf(bill.lines, 'discountOffTaxablePaise');
  return (
    <section className="totals">
      {discount > 0 && (
        <>
          <div className="row">
            <span>{labels.subtotal}</span>
            <span>{amount(sumOf(bill.lines, 'taxableBeforeDiscountsPaise'))}</span>
          </div>
          <div className="row">
            <span>{labels.discount}</span>
            <span>-{amount(discount)}</span>
          </div>
        </>
      )}
      <A4TaxTotals ctx={ctx} />
      <GrandTotal ctx={ctx} label={labels.grandTotal} paise={bill.grandTotalPaise} />
    </section>
  );
}

function A4({ ctx }: { ctx: BillContext }): ReactNode {
  const { doc: bill } = ctx;
  return (
    <>
      <div className="top">
        <Header ctx={ctx} />
        <div className="doc">
          <Title ctx={ctx} />
          <BillMeta ctx={ctx} />
          <PlaceOfSupply ctx={ctx} />
        </div>
      </div>
      {bill.buyer !== null && <Buyer ctx={ctx} buyer={bill.buyer} />}
      <A4Table ctx={ctx} />
      <div className="bottom">
        <div className="left-column">
          <A4TaxSummary ctx={ctx} />
          <AmountInWords ctx={ctx} paise={bill.grandTotalPaise} />
          <Payments ctx={ctx} />
        </div>
        <A4Totals ctx={ctx} />
      </div>
      <Footer ctx={ctx} />
      <Signature ctx={ctx} />
    </>
  );
}

/**
 * The bill as HTML, ready to go in a page that carries `printCss` for the same size. The page
 * sets the language (`lang`) and loads the fonts.
 */
export function renderBill(bill: BillDetailView, options: RenderOptions): string {
  const ctx = contextOf(bill, options);
  return renderToStaticMarkup(
    <article className={`bill ${sizeClass(options.size)} d-${bill.document}`}>
      {options.size === 'a4' ? <A4 ctx={ctx} /> : <Receipt ctx={ctx} />}
    </article>,
  );
}
