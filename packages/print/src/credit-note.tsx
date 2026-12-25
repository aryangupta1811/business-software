// The credit note template (P1.16; `02` #15; ADR 0051): the goods that came back from one bill, on
// the same papers and from the same parts as the bill. CGST Rule 53 asks for its own number and
// date, the bill's, both parties, and the value and tax credited. It draws only the numbers saved
// with the credit note.
import type { CreditNoteLineView, CreditNoteView } from '@business-software/shared';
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

type NoteContext = Context<CreditNoteView>;

/** What it is, its own number and date, and the bill it belongs to. */
function Heading({ ctx }: { ctx: NoteContext }): ReactNode {
  const { labels, doc: note } = ctx;
  return (
    <>
      <h2 className="title">{labels.creditNote}</h2>
      <Reprint ctx={ctx} />
      <Meta
        rows={[
          [labels.creditNoteNo, note.number],
          [labels.date, formatDate(note.businessDate)],
          [labels.time, formatDateTime(note.createdAt).time],
          [labels.againstBill, note.billNumber],
          [labels.billDate, formatDate(note.billDate)],
          ...(note.cashierName === null ? [] : [[labels.cashier, note.cashierName] as const]),
        ]}
      />
      <PlaceOfSupply ctx={ctx} />
    </>
  );
}

const quantity = (line: CreditNoteLineView, { labels }: NoteContext) =>
  `${formatQuantity(line.quantityThousandths)} ${unitName(line.unit, labels)}`;

/** Why, and how the money went back. The bills' footer note stays off: see `renderCreditNote`. */
function Settlement({ ctx: { labels, doc: note } }: { ctx: NoteContext }): ReactNode {
  const reason = labels.returnReasons[note.reason];
  return (
    <>
      {note.refunds.length > 0 && (
        <ModeRows title={labels.refundGiven} names={labels.refundModes} rows={note.refunds} />
      )}
      <p className="reason">
        <strong>{labels.reason}:</strong> {note.reason === 'other' ? (note.note ?? reason) : reason}
      </p>
    </>
  );
}

function Receipt({ ctx }: { ctx: NoteContext }): ReactNode {
  const { doc: note, labels } = ctx;
  return (
    <>
      <Header ctx={ctx} />
      <Heading ctx={ctx} />
      {note.buyer !== null && <Buyer ctx={ctx} buyer={note.buyer} />}
      <section className="lines">
        {note.lines.map((line) => (
          <div className="line" key={line.lineNo}>
            <div className="name">{itemName(line, ctx)}</div>
            <div className="calc">
              <span>{quantity(line, ctx)}</span>
              <span className="amt">{amount(line.totalPaise)}</span>
            </div>
            <HsnLine ctx={ctx} line={line} />
          </div>
        ))}
      </section>
      <section className="totals">
        <GrandTotal ctx={ctx} label={labels.refund} paise={note.refundPaise} />
      </section>
      {ctx.showTax && <ReceiptTaxRows ctx={ctx} />}
      <Settlement ctx={ctx} />
    </>
  );
}

function A4({ ctx }: { ctx: NoteContext }): ReactNode {
  const { doc: note, labels } = ctx;
  return (
    <>
      <div className="top">
        <Header ctx={ctx} />
        <div className="doc">
          <Heading ctx={ctx} />
        </div>
      </div>
      {note.buyer !== null && <Buyer ctx={ctx} buyer={note.buyer} />}
      <table className="items">
        <thead>
          <tr>
            <th>#</th>
            <th className="left">{labels.item}</th>
            {ctx.showHsn && <th>HSN</th>}
            <th>{labels.qty}</th>
            <th>{ctx.showTax ? labels.taxable : labels.amount}</th>
            <A4TaxHeads ctx={ctx} />
          </tr>
        </thead>
        <tbody>
          {note.lines.map((line, index) => (
            <tr key={line.lineNo}>
              <td>{index + 1}</td>
              <td className="left name">{itemName(line, ctx)}</td>
              {ctx.showHsn && <td>{line.hsn}</td>}
              <td>{quantity(line, ctx)}</td>
              <td>{amount(line.taxablePaise)}</td>
              <A4TaxCells ctx={ctx} line={line} />
            </tr>
          ))}
        </tbody>
      </table>
      <div className="bottom">
        <div className="left-column">
          <A4TaxSummary ctx={ctx} />
          <AmountInWords ctx={ctx} paise={note.refundPaise} />
          <Settlement ctx={ctx} />
        </div>
        <section className="totals">
          <A4TaxTotals ctx={ctx} />
          <GrandTotal ctx={ctx} label={labels.refund} paise={note.refundPaise} />
        </section>
      </div>
      <Signature ctx={ctx} />
    </>
  );
}

/**
 * The credit note as HTML, for a page with the same `printCss` as a bill. The shop's note for
 * bills isn't printed: "Goods once sold will not be taken back" would contradict the paper.
 */
export function renderCreditNote(note: CreditNoteView, options: RenderOptions): string {
  const ctx = contextOf(note, options);
  return renderToStaticMarkup(
    <article className={`bill credit ${sizeClass(options.size)} d-${note.document}`}>
      {options.size === 'a4' ? <A4 ctx={ctx} /> : <Receipt ctx={ctx} />}
    </article>,
  );
}
