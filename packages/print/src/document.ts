// The whole page the worker turns into a PDF (P1.15 PR 2, design section 5; ADR 0055): the same
// template and stylesheet as the A4 printout, closed off from everything else.
//
// A new kind of document adds its data to `DocumentData` and its drawing to `DRAW`.
import type {
  BillLanguage,
  BillPaper,
  CreditNoteView,
  DocumentKind,
  SalarySlipPaper,
  UdhaarStatementView,
} from '@business-software/shared';
import { renderBill } from './bill.js';
import { renderCreditNote } from './credit-note.js';
import { printCss } from './css.js';
import { renderSalarySlip } from './salary-slip.js';
import { renderStatement } from './statement.js';

/** What each kind draws, as it is stored with the request. */
export interface DocumentData {
  bill: BillPaper;
  credit_note: CreditNoteView;
  udhaar_statement: UdhaarStatementView;
  salary_slip: SalarySlipPaper;
}

const DRAW: { [Kind in DocumentKind]: (data: DocumentData[Kind]) => string } = {
  bill: (bill) => renderBill(bill, { size: 'a4' }),
  credit_note: (note) => renderCreditNote(note, { size: 'a4' }),
  udhaar_statement: renderStatement,
  salary_slip: renderSalarySlip,
};

/**
 * React already escapes whatever the shop typed. Should anything get past it, this page still runs
 * no script and loads nothing: its fonts and its stylesheet are inside it.
 */
const CSP = "default-src 'none'; style-src 'unsafe-inline'; font-src data:";

/** Page numbers, for a bill or statement longer than a page. */
const PAGE_NUMBERS =
  '@page{@bottom-right{content:counter(page) " / " counter(pages);font:8pt "IBM Plex Sans",sans-serif}}';

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (character) => `&#${String(character.charCodeAt(0))};`);

/**
 * `title` is what a PDF reader shows on its window. `fontUrl` answers a font file (from
 * `FONT_FILES`) as a `data:` URL.
 */
export function documentHtml<Kind extends DocumentKind>(
  kind: Kind,
  data: DocumentData[Kind] & { language: BillLanguage },
  { title, fontUrl }: { title: string; fontUrl: (file: string) => string },
): string {
  return (
    `<!doctype html><html lang="${data.language}"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">` +
    `<title>${escape(title)}</title>` +
    `<style>${printCss('a4', fontUrl)}\n${PAGE_NUMBERS}</style></head>` +
    `<body>${DRAW[kind](data)}</body></html>`
  );
}
