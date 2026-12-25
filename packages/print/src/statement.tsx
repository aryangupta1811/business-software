// A customer's udhaar statement (`03` #14; P1.15 PR 2), on A4 only: what they owed before the
// period, every bill and payment in it with the balance after, and what is left. The balances come
// ready from `statementFigures`.
import {
  formatPaise,
  type StatementLine,
  type UdhaarStatementView,
} from '@business-software/shared';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { amount, formatDate } from './format.js';
import { LABELS, type Labels } from './labels.js';
import { Header, Meta } from './parts.js';

/** "1,240.00", or "300.00 advance" when the shop owes the customer. */
function balance(paise: number, { statement }: Labels): string {
  return paise < 0 ? `${amount(-paise)} ${statement.advance}` : amount(paise);
}

/** "Bill ST/26-27/101", "Payment, UPI". */
function details(line: StatementLine, labels: Labels): string {
  const kind = labels.statement.kinds[line.kind];
  const number = line.creditNoteNumber ?? line.billNumber;
  if (number !== null) return `${kind} ${number}`;
  return line.mode === null ? kind : `${kind}, ${labels.payment[line.mode] ?? line.mode}`;
}

const closingKind = (paise: number) => (paise > 0 ? 'owes' : paise < 0 ? 'advance' : 'settled');

function Entries({ doc, labels }: { doc: UdhaarStatementView; labels: Labels }): ReactNode {
  const words = labels.statement;
  return (
    <table className="items entries">
      <thead>
        <tr>
          <th className="left">{labels.date}</th>
          <th className="left">{words.details}</th>
          <th>{words.added}</th>
          <th>{words.paid}</th>
          <th>{words.balance}</th>
        </tr>
      </thead>
      <tbody>
        <tr className="carried">
          <td className="left">{formatDate(doc.from)}</td>
          <td className="left">{words.opening}</td>
          <td />
          <td />
          <td>{balance(doc.openingPaise, labels)}</td>
        </tr>
        {doc.lines.map((line, index) => (
          <tr key={index}>
            <td className="left">{formatDate(line.businessDate)}</td>
            <td className="left name">
              {details(line, labels)}
              {line.reference !== null && <small> {line.reference}</small>}
            </td>
            <td>{line.amountPaise > 0 ? amount(line.amountPaise) : ''}</td>
            <td>{line.amountPaise < 0 ? amount(-line.amountPaise) : ''}</td>
            <td>{balance(line.balanceAfterPaise, labels)}</td>
          </tr>
        ))}
        {doc.lines.length === 0 && (
          <tr>
            <td className="left" colSpan={5}>
              {words.none}
            </td>
          </tr>
        )}
      </tbody>
      {doc.lines.length > 0 && (
        // In the body's flow, not repeated on every page as a real <tfoot> would be.
        <tbody className="sums">
          <tr>
            <td />
            <td className="left">{words.totals}</td>
            <td>{amount(doc.addedPaise)}</td>
            <td>{amount(doc.paidPaise)}</td>
            <td>{balance(doc.closingPaise, labels)}</td>
          </tr>
        </tbody>
      )}
    </table>
  );
}

/** The statement as HTML, for a page with the A4 `printCss`. */
export function renderStatement(doc: UdhaarStatementView): string {
  const labels = LABELS[doc.language];
  const words = labels.statement;
  const { customer, closingPaise } = doc;
  return renderToStaticMarkup(
    <article className="bill a4 statement">
      <div className="top">
        <Header ctx={{ doc, labels, showGstin: true }} />
        <div className="doc">
          <h2 className="title">{words.title}</h2>
          <Meta
            rows={[[words.period, `${formatDate(doc.from)} ${words.to} ${formatDate(doc.to)}`]]}
          />
        </div>
      </div>
      <section className="buyer">
        <h3>{words.customer}</h3>
        <p className="buyer-name">{customer.name}</p>
        {customer.phone !== null && (
          <p>
            {labels.phone}: {customer.phone}
          </p>
        )}
      </section>
      <Entries doc={doc} labels={labels} />
      <p className="closing">
        {words.closing[closingKind(closingPaise)]}, {formatDate(doc.to)}
        <strong>{formatPaise(Math.abs(closingPaise))}</strong>
      </p>
    </article>,
  );
}
